// vendored from obsidian-kit@0.171.1, src/apps/mailstone/obsidian/import-eml.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { normalizePath, TFile, type App } from "obsidian";
import { isInFolder } from "../../../code-kit/folder-scope";
import type { BusyGuard } from "../../../code-kit/busy-guard";
import { parseEml } from "../core/mime/parse";
import type { ParsedMail } from "../../../code-kit/eml-parse";
import { assignRunPaths, planMailNote, type ExistingNote, type NotePlan } from "../core/mirror/plan";
import type { MailProfile } from "../core/mirror/profile";
import { threadNotes } from "./thread-index";
import { threadExtrasForRun } from "../core/thread/for-run";
import type { OriginalFacts } from "../core/transform/original-facts";
import { transformMail, type TransformPort } from "../core/transform/transform-mail";
import { notePathFor, usesNoteFolder, type AttachmentResolver, type AttachmentTargets } from "../core/mirror/attachments";
import { effectiveSaveAttachments } from "../core/mirror/profile";
import { findMailNotes, noteText, vaultPlanExecutor, type ZoneHashStore } from "./vault-notes";
import { flushNote } from "../../../kit-obsidian/note-flush";
import { sameNoteText } from "../../../kit/note-edit";
import { openImportRun } from "./import-runs";
import { sha256Hex } from "../../../code-kit/sha256";
import { errorMessage } from "../../../code-kit/error-message";

export interface ImportDeps {
  app: App; profile: MailProfile; hashes: ZoneHashStore; now: () => Date;
  /** Mail-ID -> Werte aus der Original-Mail (A5, Schritt 1); noch ohne Erzeuger, der Transformer liefert sie spaeter. */
  facts?: ReadonlyMap<string, OriginalFacts>;
  /** Pseudonymisieren (A5): der Port zum Plugin pseudonymizer. Gerufen wird er nur bei `profile.pseudonymize !== "off"`, mit `interactive: true`
   *  (der Import ist ein Befehl eines Menschen). Fehlt er bei eingeschaltetem Schalter, wartet jede Mail: es entsteht nie Klartext. */
  pseudonymize?: TransformPort;
  /** Der Busy-Guard des Plugins (derselbe wie im Sync): der Import laeuft nur, wenn er ihn bekommt. Sonst legte er neben einem Sync-Lauf
   *  mit offenem Pruefenster (Index vor dem Fenster gelesen) eine zweite Notiz derselben Mail an. Ohne die Dep gibt es keinen Riegel. */
  busy?: BusyGuard;
  /** Anhaenge in den Anhangordner (A6): legt je Import einen Resolver an. Gerufen nur bei `effectiveSaveAttachments`; ohne die Dep bleibt die Einstellung wirkungslos. */
  attachments?: () => AttachmentResolver;
}

/** Eine Mail, die der Import nicht geschrieben hat, weil der Pseudonymizer sie zurueckstellt (Quelldatei bleibt unberuehrt). */
export interface HeldMail { path: string; kind: "wait"; reason: string; message: string }

export interface ImportError { path: string; message: string }

/** Ein geplanter Schreibvorgang (oder Uebersprung) samt der Quelldatei, aus der er stammt. */
export interface ImportPlanItem { source: string; plan: NotePlan }

/** Was ein Import tun wuerde. Planen schreibt nichts; ausgefuehrt wird genau dieser Plan (`executeEmlImport`). */
export interface ImportPlan {
  folder: string;
  items: ImportPlanItem[];
  errors: ImportError[];
  held: HeldMail[];
  /** Pruefsumme je `.eml` des Ordners beim Planen (auch der zurueckgestellten und unlesbaren, deren Summe leer sein kann). */
  sources: ReadonlyMap<string, string>;
}

export interface ImportResult {
  created: number; updated: number; skipped: NotePlan[]; errors: ImportError[]; held: HeldMail[]; busy: boolean;
  /** Der Mensch hat die Rueckfrage nicht bestaetigt. */
  cancelled: boolean;
  /** Der Schnappschuss dieses Laufs (`null`: nichts zu schreiben). */
  runId: string | null;
  /** `.eml`-Dateien, die erst nach der Vorschau im Ordner lagen: sie gehoeren nicht zum bestaetigten Plan. */
  added: string[];
  /** Der Schnappschuss liess sich nicht schreiben; dann wurde nichts importiert. */
  snapshotError?: string;
}

/** Die Rueckfrage und der Ablageort des Schnappschusses. */
export interface ImportGate { pluginId: string; confirm: (plan: ImportPlan) => Promise<boolean> }

const writes = (plan: NotePlan): boolean => plan.kind === "create" || plan.kind === "update";

/** Wie viele Notizen der Plan anlegt oder aendert. */
export const writeCount = (plan: ImportPlan): number => plan.items.filter((i) => writes(i.plan)).length;

const empty = (over: Partial<ImportResult> = {}): ImportResult => ({ created: 0, updated: 0, skipped: [], errors: [], held: [], busy: false, cancelled: false, runId: null, added: [], ...over });

/** Planen, fragen, ausfuehren. Die Sperre ist ueber die ganze Zeit gehalten, auch waehrend der Rueckfrage: sonst schriebe ein Sync dazwischen,
 *  dessen Notizen der Plan nicht kennt. */
export async function runEmlImport(deps: ImportDeps, folder: string, gate: ImportGate): Promise<ImportResult> {
  if (deps.busy && !deps.busy.tryAcquire()) return empty({ busy: true });
  try {
    const plan = await planEmlImport(deps, folder);
    if (!(await gate.confirm(plan))) return empty({ cancelled: true });
    return await executeEmlImport(deps, plan, gate.pluginId);
  } finally {
    deps.busy?.release();
  }
}

const emlFiles = (app: App, root: string): TFile[] => app.vault.getFiles().filter((f) => f.extension === "eml" && isInFolder(f.path, root, { self: true }));

const digestOf = async (app: App, file: TFile): Promise<string> => sha256Hex(new Uint8Array(await app.vault.readBinary(file)));

/** Liest die `.eml` eines Ordners und berechnet, was geschrieben wuerde. Schreibt nichts in den Vault; ist die Pseudonymisierung eingeschaltet,
 *  fragt der Port den Pseudonymizer, der dabei seine eigene Platzhalter-Tabelle fortschreibt. */
export async function planEmlImport(deps: ImportDeps, folder: string): Promise<ImportPlan> {
  const { app, profile } = deps;
  const root = normalizePath(folder);
  const files = emlFiles(app, root);
  const index = findMailNotes(app, profile.idField);
  const taken = new Set(app.vault.getFiles().map((f) => f.path));
  const errors: ImportError[] = [];
  const held: HeldMail[] = [];
  const sources = new Map<string, string>();
  const facts = new Map(deps.facts ?? []);
  const syncedAt = deps.now();
  // Erster Durchgang: alle Dateien lesen und parsen, damit die Pfade der neuen Notizen VOR dem
  // Rendern feststehen (Verweise auf Mails desselben Imports, B1 Welle 36).
  const items: { source: string; mail: ParsedMail; eml: Uint8Array; existing: ExistingNote | null }[] = [];
  for (const f of files) {
    sources.set(f.path, "");
    try {
      let eml = new Uint8Array(await app.vault.readBinary(f));
      sources.set(f.path, sha256Hex(eml));
      const parsed = await parseEml(eml);
      let mail = parsed;
      if (profile.pseudonymize !== "off") {
        // Eine Mail, die wartet oder scheitert, wird gar nicht erst geplant: keine halbe Notiz.
        const port: TransformPort = deps.pseudonymize ?? (() => Promise.resolve({ kind: "wait", reason: "not-ready", message: "no pseudonymizer port bound" }));
        const r = await transformMail(parsed, profile, port, { interactive: true });
        if (r.kind === "wait") { held.push({ path: f.path, kind: "wait", reason: r.reason, message: r.message }); continue; }
        if (r.kind === "error") { errors.push({ path: f.path, message: `pseudonymize: ${r.reason}: ${r.message}` }); continue; }
        mail = r.mail;
        facts.set(mail.id, r.facts);
        // Die Quell-Bytes sind Klartext; bei eingeschaltetem Schalter schreibt kein Plan eine .eml, also reisen sie nicht mit.
        eml = new Uint8Array(0);
      }
      const ex = index.get(mail.id);
      // Verglichen wird, was in der Datei steht: ungesicherter Text im offenen Editor koennte den Stand dieser Mail schon zeigen.
      if (ex instanceof TFile) await flushNote(app, ex.path);
      const existing = ex instanceof TFile ? { path: ex.path, content: await noteText(app, ex), zoneHash: deps.hashes.get(mail.id) } : null;
      items.push({ source: f.path, mail, eml, existing });
    } catch (e) { errors.push({ path: f.path, message: errorMessage(e) }); }
  }
  // Zwei Dateien derselben neuen Mail ergeben EINE Notiz: die erste zaehlt, jede weitere wird mit Grund uebersprungen.
  const firstOf = new Map<string, (typeof items)[number]>();
  for (const i of items) if (!i.existing && !firstOf.has(i.mail.id)) firstOf.set(i.mail.id, i);
  const fresh = [...firstOf.values()];
  const run = assignRunPaths(profile, fresh.map((i) => i.mail), taken);
  const pathsOf = new Map(fresh.map((item, i) => [item, run.paths[i]!]));
  const linkFor = (id: string): string | null => run.targets.get(id) ?? index.get(id)?.path.replace(/\.md$/, "") ?? null;
  const extras = threadExtrasForRun(profile, fresh.map((i) => i.mail), run.targets, () => threadNotes(app, profile), facts);
  // Anhaenge (A6): nur fuer neue Notizen; eine bestehende wird nicht neu gerendert, ihre Anhaenge bleiben, wie sie sind.
  const attachmentTargets = new Map<string, AttachmentTargets>();
  if (effectiveSaveAttachments(profile) && deps.attachments) {
    const resolve = deps.attachments();
    for (const item of fresh) {
      // Mit Ordner je Notiz stehen die Ziele erst mit dem Notizpfad fest (`planMailNote`).
      if (!item.mail.attachments.some((a) => !a.inline) || usesNoteFolder(profile, item.mail)) continue;
      try { attachmentTargets.set(item.mail.id, await resolve(item.mail, notePathFor(profile, item.mail))); }
      catch (e) { errors.push({ path: item.mail.id, message: `attachments: ${errorMessage(e)}` }); }
    }
  }
  const planned: ImportPlanItem[] = [];
  /** Zwei Dateien derselben Mail aktualisieren dieselbe Notiz: die zweite setzt auf dem Ergebnis der ersten auf. */
  const afterUpdate = new Map<string, string>();
  for (const item of items) {
    const { mail, eml, existing } = item;
    const first = existing ? undefined : firstOf.get(mail.id)!;
    if (first && first !== item) {
      planned.push({ source: item.source, plan: { kind: "skip", path: pathsOf.get(first)!.path, mailId: mail.id, reason: "duplicate-in-folder" } });
      continue;
    }
    // Der Import ist der ausdrueckliche Wunsch des Nutzers — hier darf eine bestehende
    // Notiz aktualisiert werden (der Sync in M3 uebergibt allowUpdate: false).
    const paths = pathsOf.get(item);
    let plan = planMailNote({ mail, eml, profile, source: `import/${root}`, syncedAt, existing, takenPaths: taken, allowUpdate: true, linkFor, ...(facts.has(mail.id) ? { facts: facts.get(mail.id)! } : {}), ...(paths ? { paths } : {}), ...(extras.has(mail.id) ? { createExtra: extras.get(mail.id)! } : {}), ...(attachmentTargets.has(mail.id) ? { attachmentTargets: attachmentTargets.get(mail.id)! } : {}) });
    if (plan.kind === "update" && existing) {
      // Zwischen Vorschau und Bestaetigung liegt Nutzerzeit: geschrieben wird nur, wenn die Notiz noch so aussieht (M3b-Nachlese, Fund 2).
      plan = { ...plan, expectedContent: afterUpdate.get(plan.path) ?? existing.content };
      afterUpdate.set(plan.path, plan.content);
    }
    planned.push({ source: item.source, plan });
  }
  return { folder: root, items: planned, errors, held, sources };
}

/** Prueft jeden geplanten Schreibvorgang gegen den Vault von jetzt. Was sich seit dem Planen geaendert hat, wird uebersprungen, nie ueberschrieben. */
async function recheck(deps: ImportDeps, plan: ImportPlan): Promise<{ ready: NotePlan[]; skipped: NotePlan[] }> {
  const { app, profile } = deps;
  const ready: NotePlan[] = [];
  const skipped: NotePlan[] = [];
  const known = findMailNotes(app, profile.idField);
  const current = new Map<string, string>();
  const checked = new Map<string, boolean>();
  const skip = (p: NotePlan, reason: Extract<NotePlan, { kind: "skip" }>["reason"]): void => { skipped.push({ kind: "skip", path: p.path, mailId: p.mailId, reason }); };
  const sameSource = async (path: string): Promise<boolean> => {
    let ok = checked.get(path);
    if (ok === undefined) {
      const file = app.vault.getFileByPath(path);
      ok = file !== null && (await digestOf(app, file)) === plan.sources.get(path);
      checked.set(path, ok);
    }
    return ok;
  };
  // Bewusst `getAbstractFileByPath`: auch ein Ordner belegt den Namen.
  const exists = (path: string): boolean => app.vault.getAbstractFileByPath(normalizePath(path)) !== null;
  for (const { source, plan: p } of plan.items) {
    if (p.kind !== "create" && p.kind !== "update") { skipped.push(p); continue; }
    if (!(await sameSource(source))) { skip(p, "source-changed"); continue; }
    if (p.kind === "create") {
      const targets = [p.path, ...(p.emlPath === null ? [] : [p.emlPath]), ...(p.attachments ?? []).map((a) => a.path)];
      if (known.has(p.mailId) || targets.some(exists)) { skip(p, "target-exists"); continue; }
    } else {
      const file = app.vault.getFileByPath(normalizePath(p.path));
      if (!file) { skip(p, "missing-target"); continue; }
      const now = current.get(p.path) ?? await noteText(app, file);
      if (p.expectedContent !== undefined && !sameNoteText(now, p.expectedContent)) { skip(p, "content-changed"); continue; }
      current.set(p.path, p.content);
    }
    ready.push(p);
  }
  return { ready, skipped };
}

/** Fuehrt den bestaetigten Plan aus. Vorher haelt ein Lauf-Schnappschuss (Kit `run-snapshot`) fest, was der Lauf anlegt oder aendert;
 *  gelingt das nicht, wird nichts geschrieben. Zurueck geht es mit dem Befehl „Letzten .eml-Import zuruecknehmen“ (`import-runs.ts`). */
export async function executeEmlImport(deps: ImportDeps, plan: ImportPlan, pluginId: string): Promise<ImportResult> {
  const { app } = deps;
  const { ready, skipped } = await recheck(deps, plan);
  const added = emlFiles(app, plan.folder).map((f) => f.path).filter((p) => !plan.sources.has(p));
  const base = { skipped, errors: plan.errors, held: plan.held, added };
  if (ready.length === 0) return empty(base);
  let run: Awaited<ReturnType<typeof openImportRun>>;
  try {
    run = await openImportRun(app, pluginId, plan.folder, ready, deps.hashes);
  } catch (e) {
    return empty({ ...base, snapshotError: errorMessage(e) });
  }
  let r: Awaited<ReturnType<ReturnType<typeof vaultPlanExecutor>["execute"]>>;
  // Was der Lauf hinterlassen hat, sagt er selbst (`finish(left)`): nur gelungene Schreibvorgaenge. Ohne das laese `finish` die Platte, und eine
  // fremde Datei, die der Sync nach `capture` auf einen geplanten Pfad legte, gaelte als Ergebnis des Imports: die Ruecknahme loeschte sie.
  const left = new Map<string, string | ArrayBuffer>();
  try {
    r = await vaultPlanExecutor(app, deps.hashes, (path, data) => { left.set(path, data); }).execute(ready);
  } finally {
    // Auch nach einem Abbruch: das Manifest nennt, was der Lauf hinterlassen hat. Ein Fehler hier darf den eigentlichen nicht verdecken.
    await run.finish(left).catch((e: unknown) => console.warn("[mailstone] the safety copy of the import could not be finalised", errorMessage(e)));
  }
  return empty({ ...base, created: r.created, updated: r.updated, skipped: [...skipped, ...r.skipped], errors: [...plan.errors, ...r.errors.map((x) => ({ path: x.plan.path, message: x.message }))], runId: run.id });
}

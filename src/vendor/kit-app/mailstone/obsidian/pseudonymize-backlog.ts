// vendored from obsidian-kit@0.171.1, src/apps/mailstone/obsidian/pseudonymize-backlog.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// „Bestehende Mail-Notizen pseudonymisieren“: der Stapel ueber den Bestand (Notizen aus der Zeit vor dem Schalter). Je Notiz derselbe Weg wie „Notiz aus dem
// Original neu aufbauen“ (`RERENDER_COMMAND`), mit dem Pseudonymizer dazwischen; die Schleife ist der Kit-Stapel (`pseudonymizer-batch`).
//
// Ablauf: Probelauf (nie interaktiv, schreibt nichts, fragt den Mailserver nicht) -> Vorschau -> Lauf (nie interaktiv) ueber genau die Notizen, die die
// Vorschau als Arbeit genannt hat -> auf Wunsch ein zweiter Durchgang mit Prueffenster ueber die Wartenden. Probelauf und Lauf entscheiden ueber jede Notiz
// mit derselben Funktion (`decide`), deshalb nennt die Vorschau, was der Lauf tut. Der Kit-Probelauf
// (`previewPseudonymizeBatch`) taugt dafuer nicht: er kennt nur „Ersetzungen > 0“ und zaehlte bei einem zweiten Lauf jede fertige Notiz als Aenderung.
//
// Zusagen:
// - Geschrieben wird nur eine fertig pseudonymisierte Notiz, nie Klartext als „fertig“ (`onPlain: "stop"`), und nur nach gelungener Sicherung.
// - Gesichert und geschrieben wird in Bloecken (`WRITE_BLOCK`): erst entscheiden, dann EIN Eintrag ins Manifest fuer den Block, dann schreiben, dann die
//   Pruefsummen speichern. Je Notiz geschrieben wuechse das Manifest quadratisch. Nach „Abbrechen“ wird auch der angefangene Block nicht mehr geschrieben.
//   Im Prueffenster ist der Block eine Notiz: was der Mensch bestaetigt hat, steht sofort da.
// - Eine von Hand geaenderte Zone, fehlende Marker, unlesbares Frontmatter oder ein fehlendes Original werden ohne Aufruf des Pseudonymizers uebersprungen.
// - Die alten .eml bleiben (Entscheidung 2026-12-11), das Original vom Server wird nie in den Vault geschrieben.
// - Das Ergebnis traegt Pfade, Gruende und Zahlen, nie Mailtext, Platzhalter oder die Meldung eines Fehlers.
import type { App, TFile } from "obsidian";
import { pseudonymizeBatch, type PseudonymizeBatchItem, type PseudonymizeBatchStopReason, type PseudonymizePort } from "../../../kit-obsidian/pseudonymizer-batch";
import type { PseudonymizeOutcome } from "../../../kit-obsidian/pseudonymizer-call";
import type { TransformResult } from "../../../kit/pseudonymizer-source";
import type { BusyGuard } from "../../../code-kit/busy-guard";
import { t } from "../../../code-kit/i18n";
import { emlPathFor } from "../core/commands/eml";
import { RERENDER_COMMAND } from "../core/commands/rerender";
import type { CommandContext, MailTarget } from "../core/commands/types";
import { isSearchableValue } from "../../../code-kit/imap-wire";
import { mergeNote, type MergeErrorCode } from "../core/merge/merge";
import type { ParsedMail } from "../../../code-kit/eml-parse";
import type { NotePlan } from "../core/mirror/plan";
import { managedKeys, type MailProfile } from "../core/mirror/profile";
import type { Originals } from "../core/originals/fetch-original";
import type { OriginalFacts } from "../core/transform/original-facts";
import { applyTransformResult, transformRequestFor } from "../core/transform/transform-mail";
import { createBacklogSnapshot, type BacklogHash, type BacklogSnapshot } from "./backlog-runs";
import { loadRawOriginal, mailTargetFor, type CommandFlowDeps } from "./command-flow";
import type { Notifier } from "./notifier";
import { backlogStopText } from "./transform-text";
import { findMailNotes, noteText, vaultPlanExecutor, type ZoneHashStore } from "./vault-notes";
import { flushNote } from "../../../kit-obsidian/note-flush";
import { sameNoteText } from "../../../kit/note-edit";
import { noteNameList } from "../../../kit/note-name-list";
import { mailFields } from "./mail-fields";

/** Nach so vielen Fehlschlaegen in Folge wird der Server in diesem Durchgang nicht mehr gefragt: sonst meldet sich ein Lauf ueber den Bestand hundertfach
 *  an einem toten Server an (oder mit einem falschen Passwort, bis das Konto gesperrt ist). */
export const SERVER_FAILURE_LIMIT = 3;

/** So viele Notizen werden gemeinsam gesichert und geschrieben, danach stehen die Pruefsummen in der data.json. */
export const WRITE_BLOCK = 25;

export type BacklogPhase = "preview" | "run" | "review";
export type BacklogSkip = MergeErrorCode | "no-original" | "server-failed" | "content-changed";
export type BacklogFailure = "read-failed" | "pseudonymizer" | "locked-fields" | "incomplete" | "backup-failed" | "write-failed";
export type BacklogStop = Exclude<PseudonymizeBatchStopReason, "aborted"> | "off";

/** Der Ausgang eines Durchgangs: je Notiz ihr Pfad in genau einem Feld. Im Probelauf heisst `changed` „wuerde geaendert“. */
export interface BacklogTally {
  total: number;
  changed: string[];
  unchanged: string[];
  /** Der Pseudonymizer will erst pruefen lassen. */
  waiting: string[];
  /** Nur im Probelauf: ohne brauchbare .eml, das Original holt erst der Lauf vom Server. Ob sich etwas aendert, ist noch offen. */
  server: string[];
  skipped: { path: string; reason: BacklogSkip }[];
  errors: { path: string; reason: BacklogFailure }[];
  /** Gespeicherte .eml neben den angesehenen Notizen: sie bleiben und sind Klartext. */
  emlFiles: number;
  /** Notizen mit Arbeit (aendern, warten, vom Server holen) ohne gespeicherte Pruefsumme: eine Aenderung von Hand an ihrer Zone ist nicht erkennbar. */
  unchecked: string[];
  stopped: BacklogStop | null;
  cancelled: boolean;
}

export interface BacklogProgress {
  /** Abgebrochen vom Nutzer. */
  signal: AbortSignal;
  step(done: number): void;
  close(): void;
}

export interface BacklogDeps {
  app: App;
  pluginId: string;
  profile: () => MailProfile;
  hashes: ZoneHashStore & { delete(mailId: string): void };
  now: () => Date;
  port: PseudonymizePort;
  /** Der Zugang zu den Originalen auf dem Server, einer je Durchgang, mit einem EIGENEN Busy-Guard (den des Plugins haelt der Lauf selbst).
   *  Fehlt am Mobilgeraet. */
  openOriginals?: () => Originals;
  /** Der Guard des Plugins, ueber den ganzen Lauf gehalten, auch waehrend der Rueckfragen. */
  busy: BusyGuard;
  /** Die Wartenden dieser Sitzung (Pfade); „Wartende Mails pruefen“ nimmt sie mit. */
  pending: Set<string>;
  notify: Notifier;
  confirmPreview: (preview: BacklogTally) => Promise<boolean>;
  confirmReview: (count: number) => Promise<boolean>;
  progress: (phase: BacklogPhase, total: number) => BacklogProgress;
  /** Speichert die Pruefsummen. */
  save: () => Promise<void>;
  /** Der Name des Befehls, mit dem sich die Wartenden spaeter pruefen lassen. */
  laterCommand: string;
}

export interface BacklogOutcome { busy: boolean; preview: BacklogTally | null; run: BacklogTally | null; review: BacklogTally | null }

interface Candidate { file: TFile; target: MailTarget; frontmatter: Record<string, unknown> }

/** Alle Mail-Notizen (Frontmatter `idField`), nach Pfad; mit `only` nur diese. */
function candidates(app: App, profile: MailProfile, only?: ReadonlySet<string>): Candidate[] {
  const out: Candidate[] = [];
  for (const file of app.vault.getMarkdownFiles()) {
    if (only && !only.has(file.path)) continue;
    const frontmatter = mailFields(app, file) ?? {};
    const target = mailTargetFor(profile, file.path, frontmatter);
    if (target) out.push({ file, target, frontmatter });
  }
  return out.sort((a, b) => a.file.path.localeCompare(b.file.path));
}

const hashesNow = (list: readonly Candidate[], hashes: ZoneHashStore): BacklogHash[] =>
  list.map((c) => ({ path: c.file.path, mailId: c.target.mailId, before: hashes.get(c.target.mailId) }));

/** Was `mergeNote` an dieser Notiz ablehnen wuerde, gleich welche Mail kommt: damit entfaellt der Aufruf des Pseudonymizers. */
function noteProblem(content: string, profile: MailProfile, zoneHash: string | null): MergeErrorCode | null {
  const managed = managedKeys(profile);
  const r = mergeNote({ existing: content, derived: Object.fromEntries(managed.map((k) => [k, ""])), managed, block: "", expectedZoneHash: zoneHash });
  return r.ok ? null : r.code;
}

interface Item extends PseudonymizeBatchItem { candidate: Candidate; mail: ParsedMail; facts: OriginalFacts; zoneHash: string | null }

type Update = Extract<NotePlan, { kind: "update" }>;
type Decision = { kind: "write"; plan: Update } | { kind: "unchanged" } | { kind: "skip"; reason: BacklogSkip } | { kind: "failed"; reason: BacklogFailure };

/** Was mit einer Notiz geschieht, deren Mail der Pseudonymizer beantwortet hat. Liest die Notiz frisch; schreibt nichts. */
async function decide(deps: BacklogDeps, profile: MailProfile, item: Item, result: TransformResult, links: ReadonlyMap<string, TFile>): Promise<Decision> {
  // Nichts gefunden: die Notiz bleibt, auch wenn ein Neuaufbau sie aus anderem Grund anders schriebe.
  if (result.applied === 0) return { kind: "unchanged" };
  const transformed = applyTransformResult(item.mail, result, item.facts);
  if (transformed.kind !== "mail") return { kind: "failed", reason: transformed.reason === "locked-fields" ? "locked-fields" : "incomplete" };
  const { candidate } = item;
  const ctx: CommandContext = {
    now: deps.now(),
    profile,
    target: candidate.target,
    frontmatter: candidate.frontmatter,
    content: await noteText(deps.app, candidate.file),
    zoneHash: item.zoneHash,
    linkFor: (id) => links.get(id)?.path.replace(/\.md$/, "") ?? null,
    attachmentPathFor: () => { throw new Error("mail.rerender writes no attachments"); },
    existingAttachment: () => null,
    mail: transformed.mail,
    facts: transformed.facts,
  };
  const planned = RERENDER_COMMAND.plan({}, ctx);
  if (!planned.ok) {
    switch (planned.code) {
      case "nothing-to-do": return { kind: "unchanged" };
      case "zone-edited": case "fences-missing": case "frontmatter-unparseable": return { kind: "skip", reason: planned.code };
      default: return { kind: "failed", reason: "write-failed" };
    }
  }
  const plan = planned.plan.notes?.[0];
  return plan?.kind === "update" ? { kind: "write", plan } : { kind: "failed", reason: "write-failed" };
}

/** Eine entschiedene Notiz, die noch geschrieben werden muss. */
interface Write { path: string; plan: Update }

/** Ob sich das Original dieser Mail auf dem Server ueberhaupt suchen laesst (`fetchOriginal` lehnt die uebrigen ungesehen ab). */
const askable = (mailId: string): boolean => !mailId.startsWith("noid-") && isSearchableValue(mailId);

/** Sichert den Block mit einem Eintrag ins Manifest, schreibt ihn und speichert die Pruefsummen. Ohne Sicherung wird nichts geschrieben. */
async function writeBlock(deps: BacklogDeps, snapshot: BacklogSnapshot, block: readonly Write[], tally: BacklogTally, cancel: AbortSignal): Promise<void> {
  const { app } = deps;
  if (cancel.aborted) return;
  const ready: Write[] = [];
  for (const w of block) {
    // Seit der Entscheidung geaendert: nicht anfassen und nicht in die Sicherung nehmen (das Zuruecknehmen boete sie sonst an).
    const file = app.vault.getFileByPath(w.path);
    const current = file ? await noteText(app, file).catch(() => null) : null;
    if (current === null || (w.plan.expectedContent !== undefined && !sameNoteText(current, w.plan.expectedContent))) tally.skipped.push({ path: w.path, reason: "content-changed" });
    else ready.push(w);
  }
  if (ready.length === 0) return;
  let secured = ready;
  try {
    await snapshot.secure(ready.map((w) => w.path));
  } catch {
    // Eine Notiz, die sich nicht sichern laesst, soll den Block nicht mitreissen: einzeln nachfassen.
    secured = [];
    for (const w of ready) {
      try {
        await snapshot.secure([w.path]);
        secured.push(w);
      } catch {
        tally.errors.push({ path: w.path, reason: "backup-failed" });
      }
    }
  }
  const executor = vaultPlanExecutor(app, deps.hashes, (p, data) => { snapshot.wrote(p, data); });
  let wrote = 0;
  for (const w of secured) {
    if (cancel.aborted) break;
    const r = await executor.execute([w.plan]);
    if (r.errors.length > 0) tally.errors.push({ path: w.path, reason: "write-failed" });
    else if (r.updated === 0) tally.skipped.push({ path: w.path, reason: "content-changed" });
    else { tally.changed.push(w.path); wrote++; }
  }
  // Nach jedem Block: stuerzt Obsidian ab, gelten sonst alle geschriebenen Notizen als von Hand geaendert. Scheitert es, speichert das `finally` des Laufs.
  if (wrote > 0) await deps.save().catch(() => undefined);
}

/** Ein Durchgang ueber `list`. Ohne `snapshot` ist es der Probelauf: er schreibt nichts. */
async function pass(
  deps: BacklogDeps, profile: MailProfile, phase: BacklogPhase, list: readonly Candidate[],
  before: ReadonlyMap<string, string | null>, snapshot: BacklogSnapshot | null,
): Promise<BacklogTally> {
  const { app } = deps;
  const tally: BacklogTally = { total: list.length, changed: [], unchanged: [], waiting: [], server: [], skipped: [], errors: [], emlFiles: 0, unchecked: [], stopped: null, cancelled: false };
  const links = findMailNotes(app, profile.idField);
  const interactive = phase === "review";
  const progress = deps.progress(phase, list.length);
  const stop = new AbortController();
  const onCancel = (): void => { stop.abort(); };
  progress.signal.addEventListener("abort", onCancel);

  let serverFailures = 0;
  const originals = deps.openOriginals?.();
  const counted: CommandFlowDeps["fetchOriginal"] = originals && (async (req) => {
    const r = await originals.load(req);
    // „Nicht gefunden“ ist eine Antwort des Servers, kein Fehlschlag.
    serverFailures = r.ok || r.code === "original-not-found" || r.code === "original-unsearchable" ? 0 : serverFailures + 1;
    return r;
  });

  async function* source(): AsyncGenerator<Item> {
    let seen = 0;
    for (const candidate of list) {
      if (stop.signal.aborted) return;
      progress.step(seen++);
      const path = candidate.file.path;
      let item: Item;
      // Traegt der offene Editor einen Text, den die Platte nicht hat (das Sichern eines frueheren Laufs scheiterte), kaeme sonst „nichts zu ersetzen“ heraus,
      // waehrend in der Datei noch Klartext steht.
      try {
        await flushNote(app, path);
      } catch {
        tally.errors.push({ path, reason: "write-failed" });
        continue;
      }
      try {
        if (app.vault.getFileByPath(emlPathFor(profile, path))) tally.emlFiles++;
        const zoneHash = before.get(candidate.target.mailId) ?? null;
        const problem = noteProblem(await noteText(app, candidate.file), profile, zoneHash);
        if (problem) { tally.skipped.push({ path, reason: problem }); continue; }
        // Der Probelauf fragt den Server nicht: sonst holte jeder Lauf dasselbe Original zwei- bis dreimal.
        const askServer = snapshot !== null && counted !== undefined && serverFailures < SERVER_FAILURE_LIMIT;
        const original = await loadRawOriginal({ app, ...(askServer ? { fetchOriginal: counted } : {}) }, profile, candidate.file, candidate.target);
        if (!original.ok) {
          if (!snapshot && counted !== undefined && askable(candidate.target.mailId)) {
            tally.server.push(path);
            if (zoneHash === null) tally.unchecked.push(path);
            continue;
          }
          const server = (snapshot !== null && counted !== undefined && !askServer) || original.code.startsWith("error.sync.") || original.code === "busy";
          tally.skipped.push({ path, reason: server ? "server-failed" : "no-original" });
          continue;
        }
        const { req, facts } = transformRequestFor(original.mail, profile, interactive);
        item = { key: path, req, candidate, mail: original.mail, facts, zoneHash };
      } catch {
        tally.errors.push({ path, reason: "read-failed" });
        continue;
      }
      yield item;
    }
  }

  const unchecked = (item: Item): void => { if (item.zoneHash === null) tally.unchecked.push(item.key); };

  /** Entschiedene, noch nicht geschriebene Notizen. */
  const queue: Write[] = [];
  const blockSize = interactive ? 1 : WRITE_BLOCK;
  const flush = async (): Promise<void> => {
    if (!snapshot || queue.length === 0) return;
    await writeBlock(deps, snapshot, queue.splice(0), tally, progress.signal);
  };

  const onItem = async (path: string, outcome: PseudonymizeOutcome, item: Item): Promise<void> => {
    if (outcome.kind === "plain") {
      // Nur „off“ kommt hier an (alles andere haelt der Stapel selbst an): nichts schreiben, Schluss.
      tally.stopped = "off";
      stop.abort();
      return;
    }
    if (outcome.kind === "wait") {
      if (outcome.reason === "deferred" || outcome.reason === "cancelled") unchecked(item);
      // Wer ein Prueffenster abbricht, will nicht das naechste sehen.
      if (interactive && outcome.reason === "cancelled") stop.abort();
      return;
    }
    if (outcome.kind !== "pseudonymized") return;
    const d = await decide(deps, profile, item, outcome.result, links);
    if (d.kind === "unchanged") { tally.unchanged.push(path); return; }
    if (d.kind === "skip") { tally.skipped.push({ path, reason: d.reason }); return; }
    if (d.kind === "failed") { tally.errors.push({ path, reason: d.reason }); return; }
    if (!snapshot) { unchecked(item); tally.changed.push(path); return; }
    queue.push({ path, plan: d.plan });
    if (queue.length >= blockSize) await flush();
  };

  try {
    const result = await pseudonymizeBatch(source(), { port: deps.port, onItem, signal: stop.signal, onPlain: "stop" });
    // Der Rest unter einer Blockgroesse, auch wenn der Pseudonymizer den Lauf angehalten hat: diese Ergebnisse sind fertig.
    await flush();
    for (const w of result.waiting) if (w.reason === "deferred" || w.reason === "cancelled") tally.waiting.push(w.key);
    for (const e of result.errors) tally.errors.push({ path: e.key, reason: e.reason === "write-failed" || e.reason === "incomplete" ? e.reason : "pseudonymizer" });
    if (result.stopped && result.stopped.reason !== "aborted") tally.stopped = result.stopped.reason;
    tally.cancelled = progress.signal.aborted || (interactive && stop.signal.aborted && tally.stopped === null);
  } finally {
    progress.signal.removeEventListener("abort", onCancel);
    progress.close();
    await originals?.close();
  }
  return tally;
}

/** Fuehrt nach, wer noch wartet: Wartende kommen dazu, jede erledigte Notiz faellt heraus. Nicht Erreichte bleiben vorgemerkt. */
function remember(pending: Set<string>, tally: BacklogTally): void {
  for (const p of [...tally.changed, ...tally.unchanged, ...tally.skipped.map((s) => s.path), ...tally.errors.map((e) => e.path)]) pending.delete(p);
  for (const p of tally.waiting) pending.add(p);
}

/** Die Meldungen nach einem schreibenden Durchgang. */
function report(deps: BacklogDeps, tally: BacklogTally): void {
  if (tally.stopped) deps.notify.error("backlog.stopped.run", backlogStopText(tally.stopped), tally.changed.length);
  else if (tally.cancelled) deps.notify.info("backlog.cancelled", tally.changed.length);
  else deps.notify.info("backlog.done", tally.changed.length, tally.waiting.length, tally.skipped.length, tally.errors.length);
  // Was die Vorschau noch nicht wusste, mit Namen: die Zahlen oben sagen nicht, welche Notiz im Klartext bleibt.
  const byReason = <R extends string>(list: readonly { path: string; reason: R }[]): [R, string][] =>
    [...new Set(list.map((x) => x.reason))].map((reason) => [reason, noteNameList(list.filter((x) => x.reason === reason).map((x) => x.path), (n) => t("import.preview.more", n))]);
  for (const [reason, names] of byReason(tally.skipped)) deps.notify.error(reason === "content-changed" ? "backlog.skipped.changed" : `backlog.preview.skip.${reason}`, names);
  for (const [reason, names] of byReason(tally.errors)) deps.notify.error("backlog.errorNotes", t(`backlog.error.${reason}`), names);
}

const nothing = (over: Partial<BacklogOutcome> = {}): BacklogOutcome => ({ busy: false, preview: null, run: null, review: null, ...over });

/** Der zweite Durchgang mit Prueffenster ueber `waiting`. */
async function review(deps: BacklogDeps, profile: MailProfile, list: readonly Candidate[], before: ReadonlyMap<string, string | null>, snapshot: BacklogSnapshot): Promise<BacklogTally> {
  const tally = await pass(deps, profile, "review", list, before, snapshot);
  remember(deps.pending, tally);
  report(deps, tally);
  return tally;
}

async function finish(deps: BacklogDeps, snapshot: BacklogSnapshot): Promise<void> {
  if (!(await snapshot.finish())) deps.notify.error("backlog.snapshotUnfinished");
}

/** Der Befehl: Probelauf, Vorschau, Lauf, auf Wunsch die Wartenden. */
export async function runPseudonymizeBacklog(deps: BacklogDeps): Promise<BacklogOutcome> {
  if (!deps.busy.tryAcquire()) { deps.notify.error("error.command.busy"); return nothing({ busy: true }); }
  try {
    const profile = deps.profile();
    if (profile.pseudonymize === "off") return nothing();
    const list = candidates(deps.app, profile);
    const hashes = hashesNow(list, deps.hashes);
    const before = new Map(hashes.map((h) => [h.mailId, h.before]));
    const preview = await pass(deps, profile, "preview", list, before, null);
    if (preview.stopped) { deps.notify.error("backlog.stopped.preview", backlogStopText(preview.stopped)); return nothing({ preview }); }
    if (preview.cancelled || !(await deps.confirmPreview(preview))) return nothing({ preview });

    // Der Lauf nimmt nur, was die Vorschau als Arbeit genannt hat; nur diese Pruefsummen kommen in die Sicherung.
    const work = new Set([...preview.changed, ...preview.waiting, ...preview.server]);
    const todo = list.filter((c) => work.has(c.file.path));
    const snapshot = createBacklogSnapshot(deps.app, deps.pluginId, hashes.filter((h) => work.has(h.path)));
    let run: BacklogTally;
    let second: BacklogTally | null = null;
    try {
      run = await pass(deps, profile, "run", todo, before, snapshot);
      remember(deps.pending, run);
      report(deps, run);
      // Vor der naechsten Rueckfrage abschliessen: endet Obsidian dort, ist der Lauf trotzdem vollstaendig zuruecknehmbar.
      await finish(deps, snapshot);
      if (run.waiting.length > 0 && !run.stopped && !run.cancelled) {
        if (await deps.confirmReview(run.waiting.length)) {
          const waiting = new Set(run.waiting);
          second = await review(deps, profile, todo.filter((c) => waiting.has(c.file.path)), before, snapshot);
        } else {
          deps.notify.info("backlog.later", run.waiting.length, deps.laterCommand);
        }
      }
    } finally {
      await finish(deps, snapshot);
      await deps.save();
    }
    if (run.changed.length + (second?.changed.length ?? 0) > 0) deps.notify.info("backlog.undoHint", t("cmd.undoBacklog.name"));
    return nothing({ preview, run, review: second });
  } finally {
    deps.busy.release();
  }
}

/** Prueft die vorgemerkten Wartenden dieser Sitzung mit Prueffenster; eigener Schnappschuss. */
export async function reviewPendingBacklog(deps: BacklogDeps): Promise<BacklogOutcome> {
  if (deps.pending.size === 0) return nothing();
  if (!deps.busy.tryAcquire()) { deps.notify.error("error.command.busy"); return nothing({ busy: true }); }
  try {
    const profile = deps.profile();
    if (profile.pseudonymize === "off") return nothing();
    const list = candidates(deps.app, profile, deps.pending);
    // Inzwischen geloeschte oder verschobene Notizen fallen aus der Vormerkung.
    const there = new Set(list.map((c) => c.file.path));
    for (const p of [...deps.pending]) if (!there.has(p)) deps.pending.delete(p);
    if (list.length === 0) return nothing();
    const hashes = hashesNow(list, deps.hashes);
    const snapshot = createBacklogSnapshot(deps.app, deps.pluginId, hashes);
    try {
      const tally = await review(deps, profile, list, new Map(hashes.map((h) => [h.mailId, h.before])), snapshot);
      if (tally.changed.length > 0) deps.notify.info("backlog.undoHint", t("cmd.undoBacklog.name"));
      return nothing({ review: tally });
    } finally {
      await finish(deps, snapshot);
      await deps.save();
    }
  } finally {
    deps.busy.release();
  }
}

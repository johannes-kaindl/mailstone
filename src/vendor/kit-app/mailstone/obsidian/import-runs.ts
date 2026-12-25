// vendored from obsidian-kit@0.171.1, src/apps/mailstone/obsidian/import-runs.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Rueckholweg des `.eml`-Imports: je Lauf ein Schnappschuss (Kit `run-snapshot`) unter dem Plugin-Ordner, und der Befehl, der den juengsten
// Import zuruecknimmt. Angelegtes geht in den Papierkorb (wie in den Vault-Einstellungen), Aktualisiertes bekommt seinen Inhalt von vorher, die
// Zonen-Pruefsumme dazu. Eine Datei, die seit dem Import geaendert wurde, bleibt unberuehrt und wird genannt. Eine Mail wird als Gruppe
// behandelt: bleibt ihre Notiz (geaendert, nicht pruefbar, verschoben oder vom Nutzer geloescht), bleiben auch ihre `.eml` und Anhaenge.
// Darueber hinaus geht eine solche Datei nur, wenn keine Notiz, die bleibt, sie einbettet oder verlinkt (`stillLinked`).
import type { App, TFile } from "obsidian";
import { trashEmptyFolders } from "../../../kit-obsidian/empty-folders";
import { isFolderNote, vaultDirname } from "../../../kit/vault-path";
import { listRuns, restoreRun, startRunSnapshot, type RestoreRunResult, type RunHandle, type RunInfo } from "../../../kit-obsidian/run-snapshot";
import type { ConfirmOptions } from "../../../kit-obsidian/confirm";
import { isRestorable, type RunManifest, type RunRestoreStep } from "../../../code-kit/run-manifest";
import type { BusyGuard } from "../../../code-kit/busy-guard";
import { isRecord } from "../../../code-kit/is-record";
import { t, tn } from "../../../code-kit/i18n";
import { localDate, localTime } from "../../../code-kit/local-stamp";
import { errorMessage } from "../../../code-kit/error-message";
import type { NotePlan } from "../core/mirror/plan";
import type { Notifier } from "./notifier";
import type { ZoneHashStore } from "./vault-notes";
import { baseName } from "../../../code-kit/rel-path";

export const IMPORT_ORIGIN = "eml-import";

/** So viele juengste Importe behaelt das Ausduennen immer, auch wenn die Staffelung sie wegraeumte (Kit `run-snapshot`, Option `keep`). */
export const IMPORT_RUNS_KEPT = 10;

/** Herkunft der Laeufe von „Bestehende Mail-Notizen pseudonymisieren“ (`backlog-runs.ts`). */
export const BACKLOG_ORIGIN = "pseudonymize-backlog";

/** Das Ausduennen laeuft ueber alle Laeufe des Plugins: jeder Aufrufer behaelt deshalb die juengsten BEIDER Sorten, sonst raeumte ein Import die
 *  Sicherung einer Pseudonymisierung weg (und umgekehrt). */
export const keepUserRuns = (runs: readonly RunInfo[]): string[] =>
  [IMPORT_ORIGIN, BACKLOG_ORIGIN].flatMap((origin) => runs.filter((r) => r.manifest.origin === origin).slice(0, IMPORT_RUNS_KEPT).map((r) => r.id));

/** Je Notiz des Laufs die Pruefsumme von vorher (`null`: es gab keine). */
interface HashBefore { path: string; mailId: string; before: string | null }

/** Eine neue Notiz und die Dateien, die nur zu ihr gehoeren (`.eml`, Anhaenge). */
interface MailFiles { note: string; files: string[] }

/** Alle Dateien, die der Plan anlegt oder aendert, in Schreibreihenfolge. */
const pathsOf = (p: NotePlan): string[] => {
  if (p.kind === "create") return [...(p.attachments ?? []).map((a) => a.path), ...(p.emlPath === null ? [] : [p.emlPath]), p.path];
  return p.kind === "update" ? [p.path] : [];
};

/** Die Notizordner (und ihre `.eml`-Ordner, zuerst), die es vor dem Import nicht gibt: nur sie darf die Ruecknahme wegraeumen. */
async function newNoteFolders(app: App, plans: readonly NotePlan[]): Promise<string[]> {
  const out: string[] = [];
  for (const p of plans) {
    if (p.kind !== "create" || !isFolderNote(p.path)) continue;
    for (const dir of [...(p.emlPath === null ? [] : [vaultDirname(p.emlPath)]), vaultDirname(p.path)]) if (!(await app.vault.adapter.exists(dir))) out.push(dir);
  }
  return out;
}

/** Startet den Schnappschuss eines Imports und sichert VOR dem ersten Schreiben alle Pfade des Plans. Wirft, wenn das nicht gelingt. */
export async function openImportRun(app: App, pluginId: string, folder: string, plans: readonly NotePlan[], hashes: ZoneHashStore): Promise<RunHandle> {
  const before: HashBefore[] = plans.flatMap((p) => (p.kind === "create" || p.kind === "update" ? [{ path: p.path, mailId: p.mailId, before: hashes.get(p.mailId) }] : []));
  const groups: MailFiles[] = plans.flatMap((p) => (p.kind === "create" ? [{ note: p.path, files: pathsOf(p).filter((x) => x !== p.path) }] : [])).filter((g) => g.files.length > 0);
  const run = await startRunSnapshot(app, { pluginId, origin: IMPORT_ORIGIN, meta: { folder, hashes: before, groups, folders: await newNoteFolders(app, plans) }, keep: keepUserRuns });
  await run.capture(plans.flatMap(pathsOf));
  return run;
}

export interface ImportUndo {
  runId: string;
  at: string;
  folder: string;
  /** Notizen, die der Import angelegt hat und die noch so aussehen: sie gehen in den Papierkorb. */
  removeNotes: string[];
  /** Ebenso die `.eml` und Anhaenge. */
  removeFiles: string[];
  /** Notizen, die der Import geaendert hat und die noch so aussehen: sie bekommen den Inhalt von vorher. */
  restoreNotes: string[];
  /** Seit dem Import geaendert, geloescht oder nicht pruefbar: bleiben, wie sie sind. */
  kept: string[];
  /** `.eml` und Anhaenge, die bleiben, weil ihre Notiz bleibt. */
  keptWithNote: string[];
  /** `.eml` und Anhaenge, die bleiben, weil eine bleibende Notiz oder ein Canvas auf sie zeigt, oder weil sich das nicht sicher sagen laesst. */
  keptLinked: string[];
}

const isNote = (path: string): boolean => path.toLowerCase().endsWith(".md");
/** `.eml` oder Anhang (auch ein Anhang namens `*.md`), also keine Notiz des Imports. */
const isFile = (path: string, grouped: ReadonlySet<string>): boolean => grouped.has(path) || !isNote(path);
const folderOf = (meta: Record<string, unknown> | undefined): string => (typeof meta?.["folder"] === "string" ? meta["folder"] : "");

const groupsOf = (meta: Record<string, unknown> | undefined): MailFiles[] =>
  Array.isArray(meta?.["groups"])
    ? (meta["groups"] as unknown[]).filter((g): g is MailFiles => isRecord(g) && typeof g["note"] === "string" && Array.isArray(g["files"]) && (g["files"] as unknown[]).every((f) => typeof f === "string"))
    : [];

/** Darf mit den Dateien einer Mail aufgeraeumt werden? Wenn der Lauf ihre Notiz nie geschrieben hat (`afterAbsent`), gleich was heute auf dem Pfad
 *  liegt: eine fremde Notiz dort (aus dem Sync) ist nicht seine, sie bleibt, haelt aber seine `.eml` und Anhaenge nicht fest; verlinkt sie eine davon,
 *  schuetzt `stillLinked`. Sonst nur, wenn die geschriebene Notiz jetzt geht (`removed`): ist sie nicht mehr an ihrem Platz, wurde sie verschoben
 *  oder geloescht, und die Dateien bleiben. */
function noteLets(manifest: RunManifest, note: string, steps: readonly RunRestoreStep[], removed: (s: RunRestoreStep) => boolean): boolean {
  const step = steps.find((s) => s.path === note);
  if (!step) return false;
  return manifest.entries.find((e) => e.path === note)?.afterAbsent === true || removed(step);
}

/** Vorlauf vor dem Lauf, ab dem eine Aenderungszeit als „seit dem Import“ gilt (Uhren zweier Geraete gehen nicht gleich). */
const CLOCK_SLACK_MS = 60_000;

/** Welche der `files` noch gebraucht werden: eine bleibende Notiz bettet sie ein oder verlinkt sie (`metadataCache.resolvedLinks`, auch Notizen,
 *  die nie zu einem Import gehoerten), oder ein Canvas nennt ihren Namen. Der Index haengt dem Schreiben hinterher und fuehrt keine HTML-Verweise:
 *  eine Notiz, die seit dem Import (`since`) geschrieben wurde, wird deshalb zusaetzlich gelesen, der Dateiname im Text genuegt. `leaving`: Notizen,
 *  die im selben Zug gehen, zaehlen nicht. Fehlt auch nur einer bleibenden Notiz der Eintrag im Index (oder der Index ganz) oder ist eine zu lesende
 *  Datei nicht lesbar, ist nichts sicher: dann bleiben alle. */
async function stillLinked(app: App, files: readonly string[], leaving: ReadonlySet<string>, since: number): Promise<Set<string>> {
  const held = new Set<string>();
  if (files.length === 0) return held;
  const index = app.metadataCache.resolvedLinks as Record<string, Record<string, number> | undefined> | undefined;
  /** Dateien, deren Text zaehlt, nicht nur ihr Index-Eintrag. */
  const toRead: TFile[] = app.vault.getFiles().filter((f) => f.extension === "canvas");
  for (const note of app.vault.getMarkdownFiles()) {
    if (leaving.has(note.path)) continue;
    const targets = index?.[note.path];
    if (!targets) return new Set(files);
    for (const f of files) if (f !== note.path && Object.prototype.hasOwnProperty.call(targets, f)) held.add(f);
    // Eine unbekannte Aenderungszeit zaehlt als neu.
    if (!(note.stat.mtime < since - CLOCK_SLACK_MS)) toRead.push(note);
  }
  for (const file of toRead) {
    let text: string;
    try { text = await app.vault.cachedRead(file); }
    catch { return new Set(files); }
    for (const f of files) {
      const name = baseName(f);
      if (f !== file.path && (text.includes(name) || text.includes(encodeURI(name)))) held.add(f);
    }
  }
  return held;
}

type Described = Pick<ImportUndo, "removeNotes" | "removeFiles" | "restoreNotes" | "kept" | "keptWithNote">;

function describe(manifest: RunManifest, steps: readonly RunRestoreStep[]): Described {
  const grouped = new Set(groupsOf(manifest.meta).flatMap((g) => g.files));
  const held = new Set(groupsOf(manifest.meta).filter((g) => !noteLets(manifest, g.note, steps, (s) => isRestorable(s))).flatMap((g) => g.files));
  const out = { removeNotes: [] as string[], removeFiles: [] as string[], restoreNotes: [] as string[], kept: [] as string[], keptWithNote: [] as string[] };
  for (const s of steps) {
    if (s.decision === "done") continue;
    if (!isRestorable(s)) { out.kept.push(s.path); continue; }
    if (held.has(s.path)) { out.keptWithNote.push(s.path); continue; }
    if (s.actions.some((a) => a.op === "delete")) (isFile(s.path, grouped) ? out.removeFiles : out.removeNotes).push(s.path);
    else out.restoreNotes.push(s.path);
  }
  return out;
}

/** Der juengste Import, an dem sich noch etwas zurueckholen laesst. Liest nur. */
export async function findImportToUndo(app: App, pluginId: string): Promise<ImportUndo | null> {
  const { runs } = await listRuns(app, { pluginId });
  for (const run of runs) {
    if (run.manifest.origin !== IMPORT_ORIGIN) continue;
    const { steps } = await restoreRun(app, { pluginId, id: run.id, dryRun: true });
    const planned = describe(run.manifest, steps);
    const linked = await stillLinked(app, planned.removeFiles, new Set(planned.removeNotes), Date.parse(run.manifest.at));
    const d = { ...planned, removeFiles: planned.removeFiles.filter((p) => !linked.has(p)), keptLinked: planned.removeFiles.filter((p) => linked.has(p)) };
    if (d.removeNotes.length + d.removeFiles.length + d.restoreNotes.length === 0) continue;
    return { runId: run.id, at: run.manifest.at, folder: folderOf(run.manifest.meta), ...d };
  }
  return null;
}

export interface UndoResult {
  /** Zurueckgeholte Dateien. */
  restored: number;
  removedNotes: number;
  removedFiles: number;
  restoredNotes: number;
  /** Alles, was liegen blieb: seit dem Import geaendert, zu einer Notiz gehoerig, die bleibt, oder noch verlinkt. */
  kept: string[];
  failed: { path: string; message: string }[];
}

export interface UndoHashStore { set(mailId: string, hash: string): void; delete(mailId: string): void }

const hashesBefore = (meta: Record<string, unknown> | undefined): HashBefore[] =>
  Array.isArray(meta?.["hashes"])
    ? (meta["hashes"] as unknown[]).filter((h): h is HashBefore => isRecord(h) && typeof h["path"] === "string" && typeof h["mailId"] === "string" && (h["before"] === null || typeof h["before"] === "string"))
    : [];

/** Holt einen Import zurueck. Ohne Freigabe: nur Dateien, die noch genau das enthalten, was der Import hinterlassen hat. Zuerst die Notizen,
 *  danach `.eml` und Anhaenge nur der Notizen, die wirklich gegangen sind: aendert sich eine Notiz noch waehrend des Laufs, bleiben ihre Dateien.
 *  Und davon nur, was nach dem Zuruecknehmen der Notizen niemand mehr verlinkt (`stillLinked`, neu geprueft, nicht aus der Vorschau). */
export async function undoImport(app: App, pluginId: string, undo: ImportUndo, hashes: UndoHashStore): Promise<UndoResult> {
  const { runs } = await listRuns(app, { pluginId });
  const run = runs.find((r) => r.id === undo.runId);
  if (!run) throw new Error(`run ${undo.runId} is gone`);
  const { manifest } = run;
  const groups = groupsOf(manifest.meta);
  const grouped = new Set(groups.flatMap((g) => g.files));
  const paths = manifest.entries.map((e) => e.path);
  const first = await restoreRun(app, { pluginId, id: undo.runId, only: paths.filter((p) => !isFile(p, grouped)) });
  const gone = new Set(first.restored);
  const bound = new Set(groups.filter((g) => !noteLets(manifest, g.note, first.steps, (s) => gone.has(s.path))).flatMap((g) => g.files));
  const files = paths.filter((p) => isFile(p, grouped));
  const left = new Set(first.steps.filter((s) => gone.has(s.path) && s.actions.some((a) => a.op === "delete")).map((s) => s.path));
  const linked = await stillLinked(app, files.filter((p) => !bound.has(p) && app.vault.getFileByPath(p) !== null), left, Date.parse(manifest.at));
  const free = new Set(files.filter((p) => !bound.has(p) && !linked.has(p)));
  const second = await restoreRun(app, { pluginId, id: undo.runId, only: [...free] });
  const held: RestoreRunResult = await restoreRun(app, { pluginId, id: undo.runId, only: files.filter((p) => !free.has(p)), dryRun: true });
  const restored = [...first.restored, ...second.restored];
  const done = new Set(restored);
  for (const h of hashesBefore(manifest.meta)) {
    if (!done.has(h.path)) continue;
    if (h.before === null) hashes.delete(h.mailId);
    else hashes.set(h.mailId, h.before);
  }
  // Nur, worin eine zurueckgeholte Datei lag: ein nie beschriebener Ordner kann inzwischen dem Nutzer gehoeren. Laeufe von vor diesem Feld nennen keine.
  const folders: unknown = manifest.meta?.["folders"];
  const stuck: UndoResult["failed"] = [];
  if (Array.isArray(folders)) {
    await trashEmptyFolders(app, folders.filter((x): x is string => typeof x === "string" && restored.some((p) => p.startsWith(`${x}/`))), (path, e) => { stuck.push({ path, message: errorMessage(e) }); });
  }
  const steps = [...first.steps, ...second.steps].filter((s) => done.has(s.path));
  const deleted = steps.filter((s) => s.actions.some((a) => a.op === "delete")).map((s) => s.path);
  return {
    restored: restored.length,
    removedNotes: deleted.filter((p) => !isFile(p, grouped)).length, removedFiles: deleted.filter((p) => isFile(p, grouped)).length, restoredNotes: steps.length - deleted.length,
    kept: [...first.refused, ...second.refused].map((x) => x.path).concat(held.steps.filter((s) => s.decision !== "done").map((s) => s.path)),
    failed: [...first.failed, ...second.failed, ...stuck],
  };
}

export interface ImportUndoDeps {
  app: App;
  pluginId: string;
  /** Derselbe Guard wie beim Sync und beim Import. */
  busy?: BusyGuard;
  hashes: UndoHashStore;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  notify: Notifier;
  /** Speichert die geaenderten Pruefsummen. */
  save: () => Promise<void>;
}

/** Zeilen der Vorschau im Rueckfrage-Dialog: so viele unberuehrte Pfade werden genannt. */
const KEPT_LINES = 5;

/** Der Schluessel mit Zaehlform fuer den `Notifier`, der Schluessel statt Text nimmt (Regel wie Kit `tn`). */
const plural = (base: string, n: number): string => `${base}.${n === 1 ? "one" : "many"}`;

/** Der Befehl „Letzten .eml-Import zuruecknehmen“: Vorschau, Rueckfrage, Zurueckholen, Meldung. */
export async function runImportUndo(deps: ImportUndoDeps): Promise<void> {
  if (deps.busy && !deps.busy.tryAcquire()) { deps.notify.error("error.command.busy"); return; }
  try {
    const undo = await findImportToUndo(deps.app, deps.pluginId);
    if (!undo) { deps.notify.info("import.undo.none"); return; }
    const at = new Date(undo.at);
    const lines = [
      t("import.undo.from", undo.folder, `${localDate(at)} ${localTime(at)}`),
      t("import.undo.remove", tn("import.count.notes", undo.removeNotes.length), tn("import.count.files", undo.removeFiles.length)),
      t("import.undo.restore", undo.restoreNotes.length),
    ];
    for (const [key, paths] of [["import.undo.kept", undo.kept], ["import.undo.keptWithNote", undo.keptWithNote], ["import.undo.keptLinked", undo.keptLinked]] as const) {
      if (paths.length === 0) continue;
      lines.push(t(key, paths.length));
      lines.push(...paths.slice(0, KEPT_LINES));
      if (paths.length > KEPT_LINES) lines.push(t("import.preview.more", paths.length - KEPT_LINES));
    }
    const go = await deps.confirm({ title: t("import.undo.title"), message: lines, confirmLabel: t("import.undo.confirm"), cancelLabel: t("form.cancel"), warning: true });
    if (!go) return;
    try {
      const r = await undoImport(deps.app, deps.pluginId, undo, deps.hashes);
      deps.notify.info("import.undo.done", tn("import.count.notes", r.removedNotes), tn("import.count.files", r.removedFiles), r.restoredNotes);
      if (r.kept.length > 0) deps.notify.error(plural("import.undo.leftover", r.kept.length), r.kept.length);
      if (r.failed.length > 0) deps.notify.error(plural("import.undo.failed", r.failed.length), r.failed.length, r.failed[0]!.message);
    } catch (e) {
      deps.notify.error("import.undo.failed.one", 1, errorMessage(e));
    } finally {
      await deps.save();
    }
  } finally {
    deps.busy?.release();
  }
}

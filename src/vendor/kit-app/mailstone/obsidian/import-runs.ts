// vendored from obsidian-kit@0.127.1, src/apps/mailstone/obsidian/import-runs.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Rueckholweg des `.eml`-Imports: je Lauf ein Schnappschuss (Kit `run-snapshot`) unter dem Plugin-Ordner, und der Befehl, der den juengsten
// Import zuruecknimmt. Angelegtes geht in den Papierkorb (wie in den Vault-Einstellungen), Aktualisiertes bekommt seinen Inhalt von vorher, die
// Zonen-Pruefsumme dazu. Eine Datei, die seit dem Import geaendert wurde, bleibt unberuehrt und wird genannt. Eine Mail wird als Gruppe
// behandelt: bleibt ihre Notiz (geaendert, nicht pruefbar, verschoben oder vom Nutzer geloescht), bleiben auch ihre `.eml` und Anhaenge.
import type { App } from "obsidian";
import { listRuns, restoreRun, startRunSnapshot, type RestoreRunResult, type RunHandle, type RunInfo } from "../../../kit-obsidian/run-snapshot";
import type { ConfirmOptions } from "../../../kit-obsidian/confirm";
import { isRestorable, type RunManifest, type RunRestoreStep } from "../../../code-kit/run-manifest";
import type { BusyGuard } from "../../../code-kit/busy-guard";
import { isRecord } from "../../../code-kit/is-record";
import { t } from "../../../code-kit/i18n";
import { localDate, localTime } from "../../../code-kit/local-stamp";
import { errorMessage } from "../../../code-kit/error-message";
import type { NotePlan } from "../core/mirror/plan";
import type { Notifier } from "./notifier";
import type { ZoneHashStore } from "./vault-notes";

export const IMPORT_ORIGIN = "eml-import";

/** So viele juengste Importe behaelt das Ausduennen immer, auch wenn die Staffelung sie wegraeumte (Kit `run-snapshot`, Option `keep`). */
export const IMPORT_RUNS_KEPT = 10;

const keepImports = (runs: readonly RunInfo[]): string[] => runs.filter((r) => r.manifest.origin === IMPORT_ORIGIN).slice(0, IMPORT_RUNS_KEPT).map((r) => r.id);

/** Je Notiz des Laufs die Pruefsumme von vorher (`null`: es gab keine). */
interface HashBefore { path: string; mailId: string; before: string | null }

/** Eine neue Notiz und die Dateien, die nur zu ihr gehoeren (`.eml`, Anhaenge). */
interface MailFiles { note: string; files: string[] }

/** Alle Dateien, die der Plan anlegt oder aendert, in Schreibreihenfolge. */
const pathsOf = (p: NotePlan): string[] => {
  if (p.kind === "create") return [...(p.attachments ?? []).map((a) => a.path), ...(p.emlPath === null ? [] : [p.emlPath]), p.path];
  return p.kind === "update" ? [p.path] : [];
};

/** Startet den Schnappschuss eines Imports und sichert VOR dem ersten Schreiben alle Pfade des Plans. Wirft, wenn das nicht gelingt. */
export async function openImportRun(app: App, pluginId: string, folder: string, plans: readonly NotePlan[], hashes: ZoneHashStore): Promise<RunHandle> {
  const before: HashBefore[] = plans.flatMap((p) => (p.kind === "create" || p.kind === "update" ? [{ path: p.path, mailId: p.mailId, before: hashes.get(p.mailId) }] : []));
  const groups: MailFiles[] = plans.flatMap((p) => (p.kind === "create" ? [{ note: p.path, files: pathsOf(p).filter((x) => x !== p.path) }] : [])).filter((g) => g.files.length > 0);
  const run = await startRunSnapshot(app, { pluginId, origin: IMPORT_ORIGIN, meta: { folder, hashes: before, groups }, keep: keepImports });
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
}

const isNote = (path: string): boolean => path.toLowerCase().endsWith(".md");
const folderOf = (meta: Record<string, unknown> | undefined): string => (typeof meta?.["folder"] === "string" ? meta["folder"] : "");

const groupsOf = (meta: Record<string, unknown> | undefined): MailFiles[] =>
  Array.isArray(meta?.["groups"])
    ? (meta["groups"] as unknown[]).filter((g): g is MailFiles => isRecord(g) && typeof g["note"] === "string" && Array.isArray(g["files"]) && (g["files"] as unknown[]).every((f) => typeof f === "string"))
    : [];

/** Darf mit den Dateien einer Mail aufgeraeumt werden? Nur wenn ihre Notiz jetzt geht (`removed`) oder der Lauf sie nie geschrieben hat.
 *  Ist die geschriebene Notiz nicht mehr an ihrem Platz, wurde sie verschoben oder geloescht: die Dateien bleiben. */
function noteLets(manifest: RunManifest, note: string, steps: readonly RunRestoreStep[], removed: (s: RunRestoreStep) => boolean): boolean {
  const step = steps.find((s) => s.path === note);
  if (!step) return false;
  if (removed(step)) return true;
  return step.decision === "done" && manifest.entries.find((e) => e.path === note)?.afterAbsent === true;
}

function describe(manifest: RunManifest, steps: readonly RunRestoreStep[]): Pick<ImportUndo, "removeNotes" | "removeFiles" | "restoreNotes" | "kept" | "keptWithNote"> {
  const held = new Set(groupsOf(manifest.meta).filter((g) => !noteLets(manifest, g.note, steps, (s) => isRestorable(s))).flatMap((g) => g.files));
  const out = { removeNotes: [] as string[], removeFiles: [] as string[], restoreNotes: [] as string[], kept: [] as string[], keptWithNote: [] as string[] };
  for (const s of steps) {
    if (s.decision === "done") continue;
    if (!isRestorable(s)) { out.kept.push(s.path); continue; }
    if (held.has(s.path)) { out.keptWithNote.push(s.path); continue; }
    if (s.actions.some((a) => a.op === "delete")) (isNote(s.path) ? out.removeNotes : out.removeFiles).push(s.path);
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
    const d = describe(run.manifest, steps);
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
  /** Alles, was liegen blieb: seit dem Import geaendert oder zu einer Notiz gehoerig, die bleibt. */
  kept: string[];
  failed: { path: string; message: string }[];
}

export interface UndoHashStore { set(mailId: string, hash: string): void; delete(mailId: string): void }

const hashesBefore = (meta: Record<string, unknown> | undefined): HashBefore[] =>
  Array.isArray(meta?.["hashes"])
    ? (meta["hashes"] as unknown[]).filter((h): h is HashBefore => isRecord(h) && typeof h["path"] === "string" && typeof h["mailId"] === "string" && (h["before"] === null || typeof h["before"] === "string"))
    : [];

/** Holt einen Import zurueck. Ohne Freigabe: nur Dateien, die noch genau das enthalten, was der Import hinterlassen hat. Zuerst die Notizen,
 *  danach `.eml` und Anhaenge nur der Notizen, die wirklich gegangen sind: aendert sich eine Notiz noch waehrend des Laufs, bleiben ihre Dateien. */
export async function undoImport(app: App, pluginId: string, undo: ImportUndo, hashes: UndoHashStore): Promise<UndoResult> {
  const { runs } = await listRuns(app, { pluginId });
  const run = runs.find((r) => r.id === undo.runId);
  if (!run) throw new Error(`run ${undo.runId} is gone`);
  const { manifest } = run;
  const groups = groupsOf(manifest.meta);
  const grouped = new Set(groups.flatMap((g) => g.files));
  const first = await restoreRun(app, { pluginId, id: undo.runId, only: manifest.entries.map((e) => e.path).filter((p) => !grouped.has(p)) });
  const gone = new Set(first.restored);
  const free = new Set(groups.filter((g) => noteLets(manifest, g.note, first.steps, (s) => gone.has(s.path))).flatMap((g) => g.files));
  const second = await restoreRun(app, { pluginId, id: undo.runId, only: [...free] });
  const held: RestoreRunResult = await restoreRun(app, { pluginId, id: undo.runId, only: [...grouped].filter((p) => !free.has(p)), dryRun: true });
  const restored = [...first.restored, ...second.restored];
  const done = new Set(restored);
  for (const h of hashesBefore(manifest.meta)) {
    if (!done.has(h.path)) continue;
    if (h.before === null) hashes.delete(h.mailId);
    else hashes.set(h.mailId, h.before);
  }
  const steps = [...first.steps, ...second.steps].filter((s) => done.has(s.path));
  const deleted = steps.filter((s) => s.actions.some((a) => a.op === "delete")).map((s) => s.path);
  return {
    restored: restored.length,
    removedNotes: deleted.filter(isNote).length, removedFiles: deleted.filter((p) => !isNote(p)).length, restoredNotes: steps.length - deleted.length,
    kept: [...first.refused, ...second.refused].map((x) => x.path).concat(held.steps.filter((s) => s.decision !== "done").map((s) => s.path)),
    failed: [...first.failed, ...second.failed],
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

/** Der Befehl „Letzten .eml-Import zuruecknehmen“: Vorschau, Rueckfrage, Zurueckholen, Meldung. */
export async function runImportUndo(deps: ImportUndoDeps): Promise<void> {
  if (deps.busy && !deps.busy.tryAcquire()) { deps.notify.error("error.command.busy"); return; }
  try {
    const undo = await findImportToUndo(deps.app, deps.pluginId);
    if (!undo) { deps.notify.info("import.undo.none"); return; }
    const at = new Date(undo.at);
    const lines = [
      t("import.undo.from", undo.folder, `${localDate(at)} ${localTime(at)}`),
      t("import.undo.remove", undo.removeNotes.length, undo.removeFiles.length),
      t("import.undo.restore", undo.restoreNotes.length),
    ];
    for (const [key, paths] of [["import.undo.kept", undo.kept], ["import.undo.keptWithNote", undo.keptWithNote]] as const) {
      if (paths.length === 0) continue;
      lines.push(t(key, paths.length));
      lines.push(...paths.slice(0, KEPT_LINES));
      if (paths.length > KEPT_LINES) lines.push(t("import.preview.more", paths.length - KEPT_LINES));
    }
    const go = await deps.confirm({ title: t("import.undo.title"), message: lines, confirmLabel: t("import.undo.confirm"), cancelLabel: t("form.cancel"), warning: true });
    if (!go) return;
    try {
      const r = await undoImport(deps.app, deps.pluginId, undo, deps.hashes);
      deps.notify.info("import.undo.done", r.removedNotes, r.removedFiles, r.restoredNotes);
      if (r.kept.length > 0) deps.notify.error("import.undo.leftover", r.kept.length);
      if (r.failed.length > 0) deps.notify.error("import.undo.failed", r.failed.length, r.failed[0]!.message);
    } catch (e) {
      deps.notify.error("import.undo.failed", 1, errorMessage(e));
    } finally {
      await deps.save();
    }
  } finally {
    deps.busy?.release();
  }
}

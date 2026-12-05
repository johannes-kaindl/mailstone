// vendored from obsidian-kit@0.127.0, src/apps/mailstone/obsidian/import-runs.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Rueckholweg des `.eml`-Imports: je Lauf ein Schnappschuss (Kit `run-snapshot`) unter dem Plugin-Ordner, und der Befehl, der den juengsten
// Import zuruecknimmt. Angelegtes geht in den Papierkorb (wie in den Vault-Einstellungen), Aktualisiertes bekommt seinen Inhalt von vorher, die
// Zonen-Pruefsumme dazu. Eine Datei, die seit dem Import geaendert wurde, bleibt unberuehrt und wird genannt.
import type { App } from "obsidian";
import { listRuns, restoreRun, startRunSnapshot, type RunHandle } from "../../../kit-obsidian/run-snapshot";
import type { ConfirmOptions } from "../../../kit-obsidian/confirm";
import { isRestorable, type RunRestoreStep } from "../../../code-kit/run-manifest";
import type { BusyGuard } from "../../../code-kit/busy-guard";
import { isRecord } from "../../../code-kit/is-record";
import { t } from "../../../code-kit/i18n";
import { localDate, localTime } from "../../../code-kit/local-stamp";
import { errorMessage } from "../../../code-kit/error-message";
import type { NotePlan } from "../core/mirror/plan";
import type { Notifier } from "./notifier";
import type { ZoneHashStore } from "./vault-notes";

export const IMPORT_ORIGIN = "eml-import";

/** Je Notiz des Laufs die Pruefsumme von vorher (`null`: es gab keine). */
interface HashBefore { path: string; mailId: string; before: string | null }

/** Alle Dateien, die der Plan anlegt oder aendert, in Schreibreihenfolge. */
const pathsOf = (p: NotePlan): string[] => {
  if (p.kind === "create") return [...(p.attachments ?? []).map((a) => a.path), ...(p.emlPath === null ? [] : [p.emlPath]), p.path];
  return p.kind === "update" ? [p.path] : [];
};

/** Startet den Schnappschuss eines Imports und sichert VOR dem ersten Schreiben alle Pfade des Plans. Wirft, wenn das nicht gelingt. */
export async function openImportRun(app: App, pluginId: string, folder: string, plans: readonly NotePlan[], hashes: ZoneHashStore): Promise<RunHandle> {
  const before: HashBefore[] = plans.flatMap((p) => (p.kind === "create" || p.kind === "update" ? [{ path: p.path, mailId: p.mailId, before: hashes.get(p.mailId) }] : []));
  const run = await startRunSnapshot(app, { pluginId, origin: IMPORT_ORIGIN, meta: { folder, hashes: before } });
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
}

const isNote = (path: string): boolean => path.toLowerCase().endsWith(".md");
const folderOf = (meta: Record<string, unknown> | undefined): string => (typeof meta?.["folder"] === "string" ? meta["folder"] : "");

function describe(steps: readonly RunRestoreStep[]): Pick<ImportUndo, "removeNotes" | "removeFiles" | "restoreNotes" | "kept"> {
  const out = { removeNotes: [] as string[], removeFiles: [] as string[], restoreNotes: [] as string[], kept: [] as string[] };
  for (const s of steps) {
    if (s.decision === "done") continue;
    if (!isRestorable(s)) { out.kept.push(s.path); continue; }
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
    if (!steps.some((s) => isRestorable(s))) continue;
    return { runId: run.id, at: run.manifest.at, folder: folderOf(run.manifest.meta), ...describe(steps) };
  }
  return null;
}

export interface UndoResult {
  /** Zurueckgeholte Dateien. */
  restored: number;
  removedNotes: number;
  removedFiles: number;
  restoredNotes: number;
  kept: string[];
  failed: { path: string; message: string }[];
}

export interface UndoHashStore { set(mailId: string, hash: string): void; delete(mailId: string): void }

const hashesBefore = (meta: Record<string, unknown> | undefined): HashBefore[] =>
  Array.isArray(meta?.["hashes"])
    ? (meta["hashes"] as unknown[]).filter((h): h is HashBefore => isRecord(h) && typeof h["path"] === "string" && typeof h["mailId"] === "string" && (h["before"] === null || typeof h["before"] === "string"))
    : [];

/** Holt einen Import zurueck. Ohne Freigabe: nur Dateien, die noch genau das enthalten, was der Import hinterlassen hat. */
export async function undoImport(app: App, pluginId: string, undo: ImportUndo, hashes: UndoHashStore): Promise<UndoResult> {
  const { runs } = await listRuns(app, { pluginId });
  const meta = runs.find((r) => r.id === undo.runId)?.manifest.meta;
  const r = await restoreRun(app, { pluginId, id: undo.runId });
  const done = new Set(r.restored);
  for (const h of hashesBefore(meta)) {
    if (!done.has(h.path)) continue;
    if (h.before === null) hashes.delete(h.mailId);
    else hashes.set(h.mailId, h.before);
  }
  const ran = describe(r.steps.filter((s) => done.has(s.path)));
  return {
    restored: r.restored.length,
    removedNotes: ran.removeNotes.length, removedFiles: ran.removeFiles.length, restoredNotes: ran.restoreNotes.length,
    kept: r.refused.map((x) => x.path), failed: r.failed,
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
    if (undo.kept.length > 0) {
      lines.push(t("import.undo.kept", undo.kept.length));
      lines.push(...undo.kept.slice(0, KEPT_LINES));
      if (undo.kept.length > KEPT_LINES) lines.push(t("import.preview.more", undo.kept.length - KEPT_LINES));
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

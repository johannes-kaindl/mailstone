// vendored from obsidian-kit@0.171.1, src/apps/mailstone/obsidian/backlog-runs.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Sicherung und Rueckweg von „Bestehende Mail-Notizen pseudonymisieren“: ein Schnappschuss je Lauf (Kit `run-snapshot`) unter dem Plugin-Ordner, jede
// Notiz wird VOR dem Schreiben aufgenommen (blockweise, ein Manifest-Schreibvorgang je Block). Die Sicherung ist Klartext, das sagt die Vorschau. Zurueck geht es mit dem Dialog des Kits
// (`restoreRunInteractive`), angeboten werden nur Notizen, die noch genau so aussehen, wie der Lauf sie hinterlassen hat (oder deren Lauf nie
// abgeschlossen wurde: die sind „ungeprueft“ und von Haus aus nicht angehakt). Mit jeder zurueckgeholten Notiz kommt ihre Zonen-Pruefsumme zurueck.
import type { App } from "obsidian";
import { discardRun, listRuns, restoreRun, startRunSnapshot, type RunHandle, type RunInfo } from "../../../kit-obsidian/run-snapshot";
import type { ConfirmOptions } from "../../../kit-obsidian/confirm";
import { noteNameList } from "../../../kit/note-name-list";
import { openRunRestoreModal, restoreRunInteractive, type RunRestoreRow } from "../../../kit-obsidian/run-restore-modal";
import type { BusyGuard } from "../../../code-kit/busy-guard";
import { getLang, t } from "../../../code-kit/i18n";
import { isRecord } from "../../../code-kit/is-record";
import { BACKLOG_ORIGIN, IMPORT_ORIGIN, keepUserRuns, type UndoHashStore } from "./import-runs";
import type { Notifier } from "./notifier";

/** Je Notiz des Laufs die Pruefsumme von vorher (`null`: es gab keine). */
export interface BacklogHash { path: string; mailId: string; before: string | null }

export interface BacklogSnapshot {
  /** Sichert die Notizen, bevor sie geschrieben werden. Wirft, wenn das nicht gelingt: dann darf keine von ihnen geschrieben werden. */
  secure(paths: readonly string[]): Promise<void>;
  /** Was der Lauf an `path` hinterlassen hat; nur gelungene Schreibvorgaenge. */
  wrote(path: string, data: string | ArrayBuffer): void;
  /** Schreibt das Ergebnis ins Manifest; mehrfach aufrufbar (nach dem Lauf und nach dem Pruefen der Wartenden). `false`: es gelang nicht. */
  finish(): Promise<boolean>;
}

/** Der Lauf entsteht erst beim ersten `secure`: ein Durchgang, der nichts schreibt, hinterlaesst keinen. */
export function createBacklogSnapshot(app: App, pluginId: string, hashes: readonly BacklogHash[]): BacklogSnapshot {
  let run: RunHandle | null = null;
  const left = new Map<string, string | ArrayBuffer>();
  return {
    async secure(paths) {
      run ??= await startRunSnapshot(app, { pluginId, origin: BACKLOG_ORIGIN, meta: { hashes }, keep: keepUserRuns });
      await run.capture(paths);
    },
    wrote(path, data) { left.set(path, data); },
    async finish() {
      if (!run) return true;
      try {
        await run.finish(left);
        return true;
      } catch {
        return false;
      }
    },
  };
}

const OFFERED: ReadonlySet<string> = new Set(["restore", "unverified"]);

/** `locked`: die Notizen eines Laufs, von dem sich nichts mehr zuruecknehmen laesst; leer, sobald eine angeboten wird. */
interface RunToUndo { run: RunInfo; locked: string[] }

/** Der juengste Lauf, der nicht schon ganz zurueckgenommen ist. `skip` sind Laeufe, die diese Sitzung zuruecksetzt (abgebrochen, ohne dass
 *  etwas angehakt war, oder ganz gesperrt); bleibt sonst keiner, ist der juengste von ihnen doch wieder dran. Liest nur. */
async function findBacklogRunToUndo(app: App, pluginId: string, skip: ReadonlySet<string>): Promise<RunToUndo | null> {
  const { runs } = await listRuns(app, { pluginId });
  let skipped: RunToUndo | null = null;
  for (const run of runs) {
    if (run.manifest.origin !== BACKLOG_ORIGIN) continue;
    const { steps, failed } = await restoreRun(app, { pluginId, id: run.id, dryRun: true });
    // Was sich gerade nicht pruefen laesst (die Datei ist gesperrt), ist nicht erledigt: sonst kaeme stumm der aeltere Lauf dran.
    const open = [...steps.filter((s) => s.decision !== "done"), ...failed.map((f) => ({ path: f.path, decision: "failed" }))];
    if (open.length === 0) continue;
    const found = { run, locked: open.some((s) => OFFERED.has(s.decision)) ? [] : open.map((s) => s.path) };
    if (!skip.has(run.id)) return found;
    skipped ??= found;
  }
  return skipped;
}

const hashesOf = (meta: Record<string, unknown> | undefined): BacklogHash[] =>
  Array.isArray(meta?.["hashes"])
    ? (meta["hashes"] as unknown[]).filter((h): h is BacklogHash => isRecord(h) && typeof h["path"] === "string" && typeof h["mailId"] === "string" && (h["before"] === null || typeof h["before"] === "string"))
    : [];

export interface BacklogUndoDeps {
  app: App;
  pluginId: string;
  busy: BusyGuard;
  hashes: UndoHashStore;
  notify: Notifier;
  /** Speichert die geaenderten Pruefsummen. */
  save: () => Promise<void>;
  /** Ersetzt den Dialog (Tests). */
  confirm?: (rows: RunRestoreRow[]) => Promise<Set<string> | null>;
  /** Die in dieser Sitzung zurueckgesetzten Laeufe (gehoert der App-Instanz). */
  skippedRuns?: Set<string>;
}

/** Der Befehl „Letzte nachtraegliche Pseudonymisierung zuruecknehmen“. */
export async function runBacklogUndo(deps: BacklogUndoDeps): Promise<void> {
  if (!deps.busy.tryAcquire()) { deps.notify.error("error.command.busy"); return; }
  try {
    const skipped = deps.skippedRuns ?? new Set<string>();
    let found = await findBacklogRunToUndo(deps.app, deps.pluginId, skipped);
    // Laeufe, an denen nichts mehr zurueckgeht: ihre Notizen nennen, statt stumm den aelteren anzubieten.
    const locked = new Map<string, string[]>();
    while (found && found.locked.length > 0 && !locked.has(found.run.id)) {
      locked.set(found.run.id, found.locked);
      skipped.add(found.run.id);
      found = await findBacklogRunToUndo(deps.app, deps.pluginId, skipped);
    }
    if (locked.size > 0) {
      deps.notify.error("backlog.undo.changed", noteNameList([...new Set([...locked.values()].flat())], (n) => t("import.preview.more", n)));
      if (found && !locked.has(found.run.id)) deps.notify.info("backlog.undo.older");
      return;
    }
    if (!found) { deps.notify.info("backlog.undo.none"); return; }
    const { run } = found;
    const lang = getLang() === "de" ? "de" : "en";
    // Nicht angebotene Zeilen stehen gesperrt mit im Dialog (Kit-Zustand „blocked“, ohne Haken); der Text nennt die Gruende dieses Laufs.
    const ask = deps.confirm ?? ((rows: RunRestoreRow[]) => openRunRestoreModal(deps.app, rows, { strings: { lang, state: { blocked: t("backlog.undo.locked") } } }));
    let notOffered: string[] = [];
    /** Abgebrochen, und von Haus aus war nichts angehakt: dieser Lauf soll den aelteren nicht verdecken. */
    let nothingTicked = false;
    const outcome = await restoreRunInteractive(deps.app, {
      pluginId: deps.pluginId, id: run.id, keep: keepUserRuns, notify: false, strings: { lang },
      confirm: async (rows) => {
        const offered = new Set(rows.filter((r) => OFFERED.has(r.decision)).map((r) => r.path));
        notOffered = rows.map((r) => r.path).filter((path) => !offered.has(path));
        const chosen = await ask(rows.map((r) => (offered.has(r.path) ? r : { path: r.path, decision: "blocked" as const, checked: false })));
        nothingTicked = chosen === null && !rows.some((r) => offered.has(r.path) && r.checked);
        // Die Antwort zaehlt nur fuer angebotene Zeilen: eine gesperrte wird nie ueberschrieben.
        return chosen && new Set([...chosen].filter((path) => offered.has(path)));
      },
    });
    // Abbruch oder ein Fehler, den der Kit-Dialog schon gemeldet hat.
    if (outcome.status !== "restored") {
      if (outcome.status === "cancelled" && nothingTicked) {
        skipped.add(run.id);
        const older = await findBacklogRunToUndo(deps.app, deps.pluginId, skipped);
        if (older && older.run.id !== run.id) deps.notify.info("backlog.undo.older");
      }
      return;
    }
    const done = new Set(outcome.restored);
    for (const h of hashesOf(run.manifest.meta)) {
      if (!done.has(h.path)) continue;
      if (h.before === null) deps.hashes.delete(h.mailId);
      else deps.hashes.set(h.mailId, h.before);
    }
    deps.notify.info("backlog.undo.done", outcome.restored.length);
    const failed = new Set(outcome.failed.map((f) => f.path));
    const left = [...new Set([...notOffered, ...outcome.refused.map((r) => r.path), ...outcome.skipped])].filter((path) => !failed.has(path));
    if (left.length > 0) deps.notify.error("backlog.undo.left", noteNameList(left, (n) => t("import.preview.more", n)));
    // Der Grund steht nur hier: der Kit-Dialog meldet mit `notify: false` nichts.
    if (outcome.failed.length > 0) deps.notify.error(outcome.failed.length === 1 ? "import.undo.failed.one" : "import.undo.failed.many", outcome.failed.length, outcome.failed[0]!.message);
  } finally {
    try {
      await deps.save();
    } finally {
      deps.busy.release();
    }
  }
}

/** Wo die Sicherungen eines Plugins liegen, als Pfad im Vault (fuer Vorschau und Rueckfrage). */
export const backupFolder = (app: App, pluginId: string): string => `${app.vault.configDir}/plugins/${pluginId}/snapshots`;

export interface BacklogDiscardDeps {
  app: App;
  pluginId: string;
  busy: BusyGuard;
  confirm: (opts: ConfirmOptions) => Promise<boolean>;
  notify: Notifier;
}

/** Der Befehl „Sicherungen der Pseudonymisierung loeschen“: nach Rueckfrage jeder Lauf des Stapels (Notizen im Klartext), dazu die Importe, deren
 *  Sicherung eine fruehere Fassung einer Notiz haelt (womoeglich Klartext; in der Rueckfrage getrennt genannt). Ein Import, der nur angelegt hat, haelt
 *  keinen Text und bleibt zuruecknehmbar. */
export async function runBacklogDiscard(deps: BacklogDiscardDeps): Promise<void> {
  if (!deps.busy.tryAcquire()) { deps.notify.error("error.command.busy"); return; }
  try {
    const { runs, unreadable } = await listRuns(deps.app, { pluginId: deps.pluginId });
    const backlog = runs.filter((r) => r.manifest.origin === BACKLOG_ORIGIN);
    const imports = runs.filter((r) => r.manifest.origin === IMPORT_ORIGIN && r.manifest.entries.some((e) => e.saved !== null));
    const doomed = [...backlog, ...imports];
    if (doomed.length === 0) { deps.notify.info("backlog.discard.none"); return; }
    const message = [
      t("backlog.discard.runs", backlog.length),
      ...(imports.length > 0 ? [t("backlog.discard.imports", imports.length)] : []),
      t("backlog.discard.folder", backupFolder(deps.app, deps.pluginId)),
      ...(unreadable > 0 ? [t("backlog.discard.unreadable", unreadable)] : []),
      t("backlog.discard.noUndo"),
    ];
    if (!(await deps.confirm({ title: t("backlog.discard.title"), message, confirmLabel: t("backlog.discard.confirm"), cancelLabel: t("form.cancel"), warning: true }))) return;
    let failed = 0;
    for (const run of doomed) {
      try {
        await discardRun(deps.app, { pluginId: deps.pluginId, id: run.id });
      } catch {
        failed++;
      }
    }
    deps.notify.info("backlog.discard.done", doomed.length - failed);
    if (failed > 0) deps.notify.error("backlog.discard.failed", failed);
  } finally {
    deps.busy.release();
  }
}

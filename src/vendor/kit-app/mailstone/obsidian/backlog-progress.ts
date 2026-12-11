// vendored from obsidian-kit@0.149.0, src/apps/mailstone/obsidian/backlog-progress.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Fortschritts-Hinweis mit „Abbrechen“ fuer den Stapel ueber den Bestand: Kit `export-progress` mit eigenen Texten (die Vorgaben sagen „Exporting…“),
// der Klick wird zum `AbortSignal` des Stapels.
import { obsidianProgressPorts, startExportProgress, type ExportProgressPorts } from "../../../kit-obsidian/export-progress";
import { t } from "../../../code-kit/i18n";
import type { BacklogPhase, BacklogProgress } from "./pseudonymize-backlog";

export function noticeProgress(phase: BacklogPhase, total: number, ports: ExportProgressPorts = obsidianProgressPorts()): BacklogProgress {
  const abort = new AbortController();
  const progress = startExportProgress({
    total,
    // Jeder Schritt zeichnet neu: mit der Vorgabe (alle 100 ms) blieb der Zaehler auf dem Stand von vor einem langsamen Aufruf stehen.
    everyMs: 0,
    strings: { running: (p) => t(`backlog.progress.${phase}`, p.done, p.total), writing: "", cancel: t("form.cancel") },
    ports: { ...ports, openNotice: (text, cancel, onCancel) => ports.openNotice(text, cancel, () => { abort.abort(); onCancel(); }) },
  });
  return {
    signal: abort.signal,
    // Nach einem Abbruch wirft der Haltepunkt; das Signal traegt den Abbruch schon.
    step: (done) => { void progress.checkpoint({ done }).catch(() => undefined); },
    close: () => { progress.close(); },
  };
}

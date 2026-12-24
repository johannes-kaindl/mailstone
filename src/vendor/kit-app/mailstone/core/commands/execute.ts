// vendored from obsidian-kit@0.164.6, src/apps/mailstone/core/commands/execute.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { BusyGuard } from "../../../../code-kit/busy-guard";
import type { PlanExecutor } from "../mirror/execute";
import type { NotePlan } from "../mirror/plan";
import type { CommandErrorCode, MailCommandPlan } from "./types";

export interface CommandExecuteDeps {
  /** Derselbe Guard wie im SyncService — ein laufender Sync und ein Kommando schliessen
   *  einander aus, egal wer zuerst kam. */
  busy: BusyGuard;
  notes: PlanExecutor;
  writeAttachment(path: string, data: Uint8Array): Promise<void>;
  openExternal(url: string): void;
  /** Legt eine Aufgabe im Nachbarplugin an. Async, anders als openExternal: der Aufruf geht
   *  ueber eine fremde API und kann fehlschlagen. `path` ist der vault-relative Pfad der
   *  angelegten Aufgabennotiz (TaskNotes liefert kein `id`) — der brauchbare Teil fuer eine
   *  Erfolgs-Notice. */
  /** Legt eine Datei in den Papierkorb (`fileManager.trashFile`, folgt der Einstellung des Vaults;
   *  je nach Einstellung loescht das endgueltig). Wirft, wenn es nicht gelingt. */
  trash(path: string): Promise<void>;
  createTask(req: { title: string; due: string | null; noteLink: string }): Promise<{ ok: true; path: string } | { ok: false; code: CommandErrorCode }>;
}

export type CommandExecuteResult =
  | { ok: true; created: number; updated: number; stateChanged: number; skipped: NotePlan[]; attachmentPath?: string; openedUrl?: boolean; taskPath?: string; trashed?: number }
  | { ok: false; code: CommandErrorCode };

/**
 * Der EINZIGE Ort, an dem ein Kommando etwas schreibt. Reihenfolge: Anhang, Notizen, Papierkorb, URL —
 * s. Task-Kommentar im Plan (ein toter Wikilink ist schlimmer als ein nicht extrahierter
 * Anhang). Der Guard wird im finally freigegeben, auch wenn ein Port wirft.
 */
export async function executeCommandPlan(plan: MailCommandPlan, deps: CommandExecuteDeps): Promise<CommandExecuteResult> {
  if (!deps.busy.tryAcquire()) return { ok: false, code: "busy" };
  try {
    if (plan.attachment) {
      await deps.writeAttachment(plan.attachment.path, plan.attachment.data);
    }
    const r = await deps.notes.execute(plan.notes);
    if (r.errors.length > 0) return { ok: false, code: "write-failed" };
    let taskPath: string | undefined;
    if (plan.createTask) {
      const t = await deps.createTask(plan.createTask);
      if (!t.ok) return { ok: false, code: t.code };
      taskPath = t.path;
    }
    let trashed = 0;
    let trashFailed = false;
    // Wurde die Notiz uebersprungen (seit der Vorschau geaendert), behaelt sie ihren Link: dann bleibt auch ihre .eml liegen.
    const kept = new Set(r.skipped.map((p) => p.mailId));
    for (const t of (plan.trash ?? []).filter((t) => !kept.has(t.mailId))) {
      // Jede Datei einzeln: ein gesperrter Eintrag haelt die uebrigen nicht auf.
      try { await deps.trash(t.path); trashed++; } catch { trashFailed = true; }
    }
    if (trashFailed) return { ok: false, code: "write-failed" };
    if (plan.openUrl) deps.openExternal(plan.openUrl);
    return {
      ok: true,
      created: r.created,
      updated: r.updated,
      stateChanged: r.stateChanged,
      skipped: r.skipped,
      ...(plan.attachment ? { attachmentPath: plan.attachment.path } : {}),
      ...(plan.openUrl ? { openedUrl: true } : {}),
      ...(taskPath !== undefined ? { taskPath } : {}),
      ...(plan.trash ? { trashed } : {}),
    };
  } catch {
    // Fehler sind Werte (Spec § 5): ein werfender Port wird zum Code, nicht zum Stacktrace.
    return { ok: false, code: "write-failed" };
  } finally {
    deps.busy.release();
  }
}

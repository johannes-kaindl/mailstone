// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/mirror/execute.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { NotePlan, RelocatePlan } from "./plan";

export interface PlanExecutionResult {
  created: number;
  updated: number;
  skipped: NotePlan[];
  stateChanged: number;
  /** Ein gescheiterter Plan beendet den Lauf nicht — die uebrigen werden ausgefuehrt und der
   *  Fehlschlag wird als Wert gemeldet (Spec § 5: Fehler sind Werte, kein Stacktrace-Spam). */
  /** `file`: die Datei, die sich nicht verschieben liess, mit dem Pfad, an dem sie liegt. */
  errors: { plan: NotePlan; message: string; file?: string }[];
  /** Umzuege, bei denen Obsidian nach den Links gefragt haette: nichts bewegt, nichts geschrieben (`obsidian/held-moves`). */
  held?: RelocatePlan[];
}

/** Ein liegengelassener Umzug und die Herkunft, die in der Notiz stand, als er geplant wurde. */
export interface HeldMove { plan: RelocatePlan; source: string | null }

export interface PlanExecutor {
  execute(plans: NotePlan[]): Promise<PlanExecutionResult>;
}

export interface ZoneHashStore {
  get(mailId: string): string | null;
  set(mailId: string, hash: string): void;
}

// vendored from obsidian-kit@0.149.0, src/apps/mailstone/core/sync/events.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Kopierfamilie mit calendar-notes (Divergenz 2026-11-25): der Emitter kommt seit Welle 39 aus code-kit `typed-emitter`
// (`createEmitter`), hier bleiben nur die Payload-Typen. Ein werfender Listener stoppt weder die anderen noch den Aufrufer
// (SyncService, executeCommandPlan) — dieselbe Regel wie in der frueheren eigenen Fassung (Fix-Runde 1, Punkt 1).
import type { NotePlan } from "../mirror/plan";
import type { Emitter } from "../../../../code-kit/typed-emitter";

export { createEmitter, type Emitter, type Unsubscribe } from "../../../../code-kit/typed-emitter";

/** Zaehler eines Sync-Laufs. Liegt hier und nicht in service.ts: sonst importierten sich
 *  events.ts und service.ts gegenseitig, nur um einen Zaehler-Typ zu teilen.
 *  `detachSkipped` = Detach-Plaene, die dieser Lauf bewusst ausgelassen hat, weil er nicht jede
 *  Mail-ID auf dem Server bestimmen konnte (siehe service.ts, `undetermined`). Ohne diesen
 *  Zaehler waere ein stillgelegter Detach-Durchgang von "es gab nichts zu tun" nicht zu
 *  unterscheiden — der Lauf meldet in beiden Faellen ok: true. */
export interface SyncCounts { created: number; reattached: number; detached: number; skipped: number; detachSkipped: number; /** Neue Mails, die der Pseudonymizer zurueckgestellt hat (A5): keine Notiz, der naechste Lauf holt sie wieder. Kein Fehler. */ waiting: number; errors: number; /** Notizen, die einer in einen anderen gespiegelten Ordner verschobenen Mail nachgezogen wurden. */ moved: number; /** Bestehende Notizen, deren Markierungen (Stern, beantwortet, Schlagwoerter) nachgezogen wurden. */ marked: number }

/** Events, die `SyncService` ueber `SyncDeps.events` feuert — `synced` nach jedem Lauf
 *  (auch ohne Aenderungen), `changed` je tatsaechlich ausgefuehrtem `NotePlan`. */
export interface SyncEvents extends Record<string, unknown> {
  synced: { accountId: string; counts: SyncCounts };
  changed: { path: string; kind: NotePlan["kind"]; mailId: string };
}

export type SyncEmitter = Emitter<SyncEvents>;

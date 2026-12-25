// vendored from obsidian-kit@0.171.1, src/apps/mailstone/obsidian/held-moves.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Umzuege, die auf den Nutzer warten. Zieht eine Mail auf dem Server um und zeigt eine andere Notiz auf sie, fragt Obsidian beim Verschieben nach den
// Links, solange „Interne Links automatisch aktualisieren“ aus ist. Im Abgleich beantwortet das niemand: er stand, bis jemand klickte. Und bei
// offener Frage weiterschreiben geht auch nicht, Obsidian setzt den Link danach an die alte Textstelle und zerstoert Text (gemessen 2026-12-24 an
// 1.16.2). Deshalb laesst der Abgleich solche Mails liegen und nennt sie hier, und der Knopf in der Seitenleiste faehrt sie nacheinander, mit Sperre.
//
// Gemerkt wird nur im Speicher: solange `mail_source` den alten Serverordner nennt, plant jeder vollstaendige Abgleich denselben Umzug neu.
import type { App } from "obsidian";
import type { BusyGuard } from "../../../code-kit/busy-guard";
import type { HeldMove, PlanExecutor } from "../core/mirror/execute";
import type { RelocatePlan } from "../core/mirror/plan";
import type { MailProfile } from "../core/mirror/profile";
import { assertFree, isThere, mailIndex } from "./vault-notes";

export interface HeldMovesDeps {
  app: App;
  busy: BusyGuard;
  profile: () => MailProfile;
  accounts: () => readonly { id: string }[];
  /** Mit `ask: true` (`vaultPlanExecutor`). */
  executor: () => PlanExecutor;
  onMoved: (plan: RelocatePlan) => void;
  onChange: () => void;
  /** Plugin entladen: keine weitere Mail anfangen. */
  stopped: () => boolean;
}

export interface HeldMoves {
  /** Das Ergebnis eines Abgleichs: ein vollstaendiger ersetzt die Liste seines Kontos, ein unvollstaendiger ergaenzt sie. */
  set(accountId: string, moves: readonly HeldMove[], complete: boolean): void;
  count(): number;
  /** `file`: die erste Datei, die sich nicht verschieben liess. */
  run(): Promise<{ moved: number; failed: number; file?: string } | "busy">;
}

export function createHeldMoves(deps: HeldMovesDeps): HeldMoves {
  const byAccount = new Map<string, readonly HeldMove[]>();
  const waiting = (): HeldMove[] => deps.accounts().flatMap((a) => byAccount.get(a.id) ?? []);

  /** Gilt der Plan noch? Seit dem Abgleich kann die Notiz verschoben, neu eingeordnet oder das Ziel belegt sein; dann plant der naechste Abgleich neu. */
  async function stillValid({ plan, source }: HeldMove): Promise<boolean> {
    const now = mailIndex(deps.app, deps.profile()).get(plan.mailId);
    if (now?.path !== plan.path || now.source !== source) return false;
    try {
      const open = [...(plan.eml ? [plan.eml] : []), ...(plan.files ?? [])].filter((m) => !isThere(deps.app, m));
      for (const to of [...(plan.to === plan.path ? [] : [plan.to]), ...open.map((m) => m.to)]) await assertFree(deps.app, to);
      return true;
    } catch {
      return false;
    }
  }

  return {
    set(accountId, moves, complete) {
      const kept = complete ? [] : (byAccount.get(accountId) ?? []).filter((old) => !moves.some((m) => m.plan.mailId === old.plan.mailId));
      byAccount.set(accountId, [...kept, ...moves]);
      deps.onChange();
    },
    count: () => waiting().length,
    async run() {
      if (!deps.busy.tryAcquire()) return "busy";
      const result: { moved: number; failed: number; file?: string } = { moved: 0, failed: 0 };
      try {
        deps.onChange();
        for (const move of waiting()) {
          if (deps.stopped()) break;
          if (await stillValid(move)) {
            const r = await deps.executor().execute([move.plan]);
            if (r.errors.length > 0) {
              result.failed += 1;
              result.file ??= r.errors.find((e) => e.file !== undefined)?.file ?? move.plan.path;
            } else if (r.stateChanged > 0) {
              result.moved += 1;
              deps.onMoved(move.plan);
            }
          }
          for (const [id, list] of byAccount) byAccount.set(id, list.filter((m) => m !== move));
        }
      } finally {
        deps.busy.release();
        deps.onChange();
      }
      return result;
    },
  };
}

// vendored from obsidian-kit@0.171.1, src/apps/mailstone/obsidian/cli-sync-run.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// The sync run started from the Obsidian CLI (`mailstone:sync`): one run at a time, account by account, with its state,
// outcome and cancel. A cancel closes the connections the run opened and lets no further account start; what the run has
// already written to the vault stays (a request that comes after the mail was read is too late for that account).
import { NetError, type SocketTransport } from "../../../code-kit/socket-transport";
import type { CliRunOutcome } from "../../../code-kit/cli-contract";
import type { SyncRunResult } from "../core/sync/service";

export interface CliSyncRun {
  running(): boolean;
  /** How the last run that ended went; `never` after a reload. */
  last(): CliRunOutcome;
  progress(): { done: number; total: number };
  /** Starts the run and returns at once. */
  start(accountIds: readonly string[], syncOne: (accountId: string) => Promise<SyncRunResult | undefined>): void;
  cancel(): void;
  /** Every connection of the sync passes through here, so that a cancel can close it. */
  track(transport: SocketTransport): SocketTransport;
}

function outcomeOf(results: readonly (SyncRunResult | undefined)[], total: number, cancelled: boolean): CliRunOutcome {
  const good = results.filter((r) => r?.ok === true);
  if (cancelled && good.length < total) return "cancelled";
  if (good.length === 0) return "failed";
  return good.length < total || good.some((r) => r?.ok === true && (r.counts.errors > 0 || r.counts.waiting > 0)) ? "incomplete" : "ok";
}

export function createCliSyncRun(): CliSyncRun {
  let running = false;
  let cancelled = false;
  let last: CliRunOutcome = "never";
  let done = 0;
  let total = 0;
  const open = new Set<SocketTransport>();

  async function run(ids: readonly string[], syncOne: (accountId: string) => Promise<SyncRunResult | undefined>): Promise<void> {
    const results: (SyncRunResult | undefined)[] = [];
    try {
      for (const id of ids) {
        if (cancelled) break;
        results.push(await syncOne(id));
        done += 1;
      }
      last = outcomeOf(results, ids.length, cancelled);
    } catch (e) {
      // Only the kind of the error: its text can carry mail content.
      console.warn("[mailstone] sync run from the command line failed:", e instanceof Error ? e.constructor.name : typeof e);
      last = cancelled ? "cancelled" : "failed";
    } finally {
      running = false;
      open.clear();
    }
  }

  return {
    running: () => running,
    last: () => last,
    progress: () => ({ done, total }),
    start(ids, syncOne) {
      running = true;
      cancelled = false;
      done = 0;
      total = ids.length;
      void run(ids, syncOne);
    },
    cancel() {
      if (!running) return;
      cancelled = true;
      for (const t of open) void t.close().catch(() => undefined);
    },
    track(transport) {
      if (!running) return transport;
      // After a cancel the run must not reconnect (the follow step is followed by the read connection).
      if (cancelled) transport.connect = () => Promise.reject(new NetError("closed", "the sync run was cancelled"));
      open.add(transport);
      return transport;
    },
  };
}

// vendored from code-kit@0.140.0, src/ts/pure/poll-until.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Asking a condition at a fixed pace until it holds or a time limit is reached — for something that becomes true without
 *  telling (a cache that is filled later, a file another process writes).
 *
 *  Not {@link withTimeout} (`timeout`): that one waits for a promise. Timers are injected (the consumer binds `window`), the clock
 *  is injectable for tests.
 *
 *  Origin: obsidian-kit `apps/mailstone/obsidian/poll.ts` (Welle 48). One difference: a check that throws rejects the promise;
 *  there, a throw in a later round left it pending for ever. */
import type { TimeoutTimers } from "./timeout";

/** Returns `(check, timeoutMs)`: `check` runs at once and then every `intervalMs`; the promise is `true` as soon as it holds and
 *  `false` at the first round at or after `timeoutMs`. */
export function pollUntil(
  timers: Pick<TimeoutTimers, "setTimeout">,
  intervalMs = 1000,
  now: () => number = Date.now,
): (check: () => boolean, timeoutMs: number) => Promise<boolean> {
  return (check, timeoutMs) =>
    new Promise((resolve, reject) => {
      const start = now();
      const tick = (): void => {
        try {
          if (check()) { resolve(true); return; }
          if (now() - start >= timeoutMs) { resolve(false); return; }
          timers.setTimeout(tick, intervalMs);
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      };
      tick();
    });
}

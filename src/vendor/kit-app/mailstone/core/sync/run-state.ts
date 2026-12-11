// vendored from obsidian-kit@0.149.0, src/apps/mailstone/core/sync/run-state.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// uebernommen aus calendar-notes/src/core/state/collection-state.ts, 2026-09-01 —
// RunInfo/withRun/parseState an mailstone angepasst: `code?: SyncErrorCode` statt
// `error?: string` (die Anzeige loest ueber error.sync.<code> auf) und `at` in
// Millisekunden statt ISO (dueAccounts/nextDueAt rechnen in ms).
import type { Account } from "../settings";
import type { SyncCounts } from "./events";
import { SYNC_ERROR_CODES, type SyncErrorCode } from "./errors";
import type { SyncRunResult } from "./service";
import { intervalMs } from "./schedule";
import { isPlainObject } from "../../../../code-kit/settings_schema";

/** Der letzte Lauf eines Kontos — das, was die Statusleiste heute nur fluechtig zeigt. */
export interface RunInfo {
  at: number;
  ok: boolean;
  code?: SyncErrorCode;
  counts: SyncCounts;
}

export type RunState = Record<string, RunInfo>;

const COUNT_KEYS = ["created", "reattached", "detached", "skipped", "detachSkipped", "waiting", "errors", "moved", "marked"] as const;
/** Zaehler, die ein aelterer Lauf in `data.json` noch nicht kannte: fehlen sie, gelten sie als 0, der Eintrag faellt nicht weg. */
const COUNT_KEYS_OPTIONAL: ReadonlySet<string> = new Set(["waiting", "moved", "marked"]);

/** Aus der Code-Liste gebaut, nicht danebengeschrieben — s. SYNC_ERROR_CODES. */
const GUELTIGE_CODES: ReadonlySet<string> = new Set<string>(SYNC_ERROR_CODES);

function parseCounts(v: unknown): SyncCounts | null {
  if (!isPlainObject(v)) return null;
  const out = {} as Record<string, number>;
  for (const k of COUNT_KEYS) {
    const n = v[k] ?? (COUNT_KEYS_OPTIONAL.has(k) ? 0 : undefined);
    if (typeof n !== "number" || !Number.isFinite(n)) return null;
    out[k] = n;
  }
  return out as unknown as SyncCounts;
}

/** Schreibt die Ergebnisse eines Laufs fort. Rein: der Eingabezustand bleibt unberuehrt.
 *
 *  `busy` wird uebersprungen — es heisst, dass ein anderer Lauf die Sperre hielt und dieses
 *  Konto gar nicht lief. Es zu buchen ueberschriebe den letzten echten Stand mit einem
 *  Nicht-Ereignis (dieselbe Ueberlegung wie die Ruecknahme des lastRun-Stempels in
 *  runDueSyncs). */
export function recordRun(state: RunState, results: readonly SyncRunResult[], at: number): RunState {
  const next: RunState = { ...state };
  for (const r of results) {
    if (!r.ok && r.code === "busy") continue;
    next[r.accountId] = r.ok
      ? { at, ok: true, counts: r.counts }
      : { at, ok: false, code: r.code, counts: emptyCounts() };
  }
  return next;
}

function emptyCounts(): SyncCounts {
  return { created: 0, reattached: 0, detached: 0, skipped: 0, detachSkipped: 0, waiting: 0, errors: 0, moved: 0, marked: 0 };
}

/** Liest das Register aus `data.json`. Defensiv wie `parseState` in calendar-notes: ein
 *  unbrauchbarer Einzeleintrag faellt weg, er nimmt nicht das ganze Register mit. */
export function parseRunState(raw: unknown): RunState {
  if (!isPlainObject(raw)) return {};
  const out: RunState = {};
  for (const [id, v] of Object.entries(raw)) {
    if (!isPlainObject(v)) continue;
    const at = v["at"];
    const ok = v["ok"];
    const counts = parseCounts(v["counts"]);
    if (typeof at !== "number" || !Number.isFinite(at) || typeof ok !== "boolean" || !counts) continue;
    // Nur ein BEKANNTER Code wird uebernommen. Die Anzeige baut daraus `error.sync.<code>`,
    // und `t()` gibt bei unbekanntem Schluessel den Schluessel selbst zurueck — ein
    // hand-editiertes data.json zeigte dem Nutzer sonst rohes "error.sync.xyz". Ein
    // unbekannter Code faellt weg wie ein fehlender; die Anzeige nimmt dann ihren
    // `?? "protocol"`-Rueckfall ("Antwort des Servers war unverstaendlich"), was fuer einen
    // nicht deutbaren Registereintrag genau die richtige Aussage ist.
    const code = v["code"];
    out[id] = typeof code === "string" && GUELTIGE_CODES.has(code)
      ? { at, ok, code: code as SyncErrorCode, counts }
      : { at, ok, counts };
  }
  return out;
}

/** Wann das Konto fruehestens wieder laeuft — `null`, wenn die Frage nicht beantwortbar ist
 *  (Konto aus, oder in dieser Sitzung noch kein Lauf bekannt). Die Klemmung kommt aus
 *  `intervalMs` in schedule.ts, also aus DERSELBEN Funktion wie beim Wecker — Anzeige und
 *  Wecker koennen so nicht mehr auseinanderlaufen. */
export function nextDueAt(account: Account, lastRunMs: number | undefined): number | null {
  if (!account.sync.enabled) return null;
  if (lastRunMs === undefined) return null;
  return lastRunMs + intervalMs(account);
}

/** Der juengste ERFOLGREICHE Lauf ueber alle Konten — Grundlage fuer den Sync-Stand-Hinweis
 *  auf Mobile (Welle 7, Owner-Task „Lesemodus auf Mobile"): Sync laeuft nur am Desktop, die
 *  Settings-Seite auf Mobile nennt deshalb, wann die angezeigten Notizen zuletzt aktuell
 *  waren. Ein gescheiterter Lauf zaehlt nicht — er hat nichts synchronisiert. */
export function latestSuccessfulSyncAt(state: RunState): number | null {
  let latest: number | null = null;
  for (const info of Object.values(state)) {
    if (!info.ok) continue;
    if (latest === null || info.at > latest) latest = info.at;
  }
  return latest;
}

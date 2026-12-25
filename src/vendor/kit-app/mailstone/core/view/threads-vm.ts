// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/view/threads-vm.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Bases-Ansicht „Vorgänge“ (A4): aus den Mail-Notizen eine Zeile je Vorgang — rein, ohne Vault. Die Obsidian-Schicht
// hat den Vorgangswert schon zum Pfad der Wurzel-Notiz aufgeloest.
import { compareDated } from "../thread/order";

export interface ThreadMail {
  path: string;
  /** Pfad der Wurzel-Notiz, `null` ohne (lesbaren) Vorgangswert. */
  rootPath: string | null;
  subject: string;
  date: string;
  time: string;
  /** Rohwert des Richtungsfeldes (`eingehend`, `ausgehend` oder leer). */
  direction: string;
}

/** `waiting`: die letzte Mail ging hinaus (`days` = ganze Kalendertage seither, `null` ohne Datum); sie kam herein: `replied`, wenn der
 *  Vorgang auch eine ausgehende hat, sonst `open`. */
export type ThreadState = { kind: "waiting"; days: number | null } | { kind: "replied" } | { kind: "open" };

export interface ThreadRow {
  rootPath: string;
  /** Betreff der Wurzel; leer, wenn die Wurzel nicht unter den Mails ist oder keinen Betreff hat. */
  subject: string;
  count: number;
  /** Datum der letzten Mail, `""` ohne. */
  date: string;
  direction: "in" | "out" | null;
  state: ThreadState | null;
}

const DAY_MS = 86_400_000;

function daysSince(date: string, today: string): number | null {
  const from = Date.parse(`${date}T00:00:00Z`);
  const to = Date.parse(`${today}T00:00:00Z`);
  return Number.isNaN(from) || Number.isNaN(to) ? null : Math.max(0, Math.round((to - from) / DAY_MS));
}

/** Ohne Datum gilt eine Mail hier als AELTESTE (anders als `compareDated`, das sie ans Ende stellt): sie soll nie als letzte zaehlen. */
function later(a: ThreadMail, b: ThreadMail): boolean {
  if ((a.date === "") !== (b.date === "")) return b.date === "";
  return compareDated({ ...a, mailId: a.path }, { ...b, mailId: b.path }) > 0;
}

/** Eine Zeile je Vorgang aus `selected` (Wurzelpfade), gezaehlt ueber alle `mails`; neueste letzte Mail zuerst. */
export function threadRows(mails: readonly ThreadMail[], selected: ReadonlySet<string>, today: string): ThreadRow[] {
  const groups = new Map<string, { count: number; last: ThreadMail; subject: string; sent: boolean }>();
  for (const m of mails) {
    if (m.rootPath === null || !selected.has(m.rootPath)) continue;
    const g = groups.get(m.rootPath) ?? { count: 0, last: m, subject: "", sent: false };
    g.count += 1;
    if (m.direction === "ausgehend") g.sent = true;
    if (later(m, g.last)) g.last = m;
    if (m.path === m.rootPath) g.subject = m.subject;
    groups.set(m.rootPath, g);
  }
  const rows = [...groups].map(([rootPath, g]): ThreadRow => {
    const direction = g.last.direction === "ausgehend" ? "out" : g.last.direction === "eingehend" ? "in" : null;
    const state: ThreadState | null = direction === "out" ? { kind: "waiting", days: daysSince(g.last.date, today) } : direction === "in" ? { kind: g.sent ? "replied" : "open" } : null;
    return { rootPath, subject: g.subject, count: g.count, date: g.last.date, direction, state };
  });
  return rows.sort((a, b) => b.date.localeCompare(a.date) || a.rootPath.localeCompare(b.rootPath));
}

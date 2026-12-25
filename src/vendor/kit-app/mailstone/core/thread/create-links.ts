// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/thread/create-links.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Vorgangswert NEUER Notizen beim Anlegen (E24, Welle 36). Keine volle Gruppierung: die neue
// Notiz uebernimmt den Wert ihrer Vorgaengerin; hat die Vorgaengerin keinen, ist sie die Wurzel; ohne
// Vorgaengerin ist die neue Notiz ihre eigene Wurzel. Die volle Gruppierung (`group.ts`) laeuft nur im
// Befehl „Vorgaenge neu berechnen“. Die Vorgaengerin darf eine Notiz desselben Laufs sein.
import { parseLinkTarget } from "../../../../kit/link-target";
import { wikilinkOf } from "../../../../kit/frontmatter";
import type { Dated } from "./order";
import { buildPredecessorLookup, predecessorOf, type PredecessorMail } from "./predecessor";
import type { Subjected } from "./token";

/** Eine Notiz, die es im Vault schon gibt. Datum, Uhrzeit und Betreff stehen fuer die Kennung im Betreff da. */
export interface KnownThreadNote extends Dated, Subjected {
  /** Pfad ohne `.md`. */
  path: string;
  /** Der Vorgangswert, der in der Notiz steht (Wikilink auf die Wurzel), `null` ohne Wert. */
  value: string | null;
  /** Die Rohwerte der Schluessel aus `inheritFields` (Metadata-Cache), nur gefuellt, wenn welche eingestellt sind (A2). */
  inherit?: Readonly<Record<string, unknown>>;
}

/** Eine Notiz, die dieser Lauf anlegt; `path` steht schon fest (`assignRunPaths`). */
export interface NewThreadMail extends PredecessorMail {
  /** Pfad der neuen Notiz ohne `.md`. */
  path: string;
}

const isWikilink = (v: string): boolean => parseLinkTarget(v)?.syntax === "wikilink";

/** Mail-ID der neuen Notiz -> Vorgangswert (`[[Pfad der Wurzel]]`). Eine Mail, deren Wurzelpfad sich nicht als
 *  Wikilink schreiben laesst, fehlt in der Antwort (ein Link auf die falsche Notiz waere schlimmer als keiner). */
export function threadValuesForNew(
  fresh: readonly NewThreadMail[],
  known: readonly KnownThreadNote[],
  tokenPattern: RegExp | null,
  /** Der Ausdruck fuer die Kennung ist abgelehnt (`tokenPatternProblem`): eine Mail, die ueber die Header keinen Vorgangswert findet, bekommt dann keinen,
   *  statt als eigene Wurzel zu gelten. „Vorgaenge neu berechnen“ traegt ihn nach. */
  tokenRefused = false,
): Map<string, string> {
  const rootLink = (path: string): string | null => (tokenRefused ? null : wikilinkOf(path));
  const knownById = new Map<string, KnownThreadNote>();
  for (const k of known) if (!knownById.has(k.mailId)) knownById.set(k.mailId, k);
  const runById = new Map<string, NewThreadMail>();
  for (const f of fresh) if (!runById.has(f.mailId) && !knownById.has(f.mailId)) runById.set(f.mailId, f);

  const lookup = buildPredecessorLookup(
    [...[...knownById.values()].map((k): PredecessorMail => ({ ...k, inReplyTo: null, references: [] })), ...runById.values()],
    tokenPattern,
  );
  const memo = new Map<string, string | null>();
  const visiting = new Set<string>();

  /** Der Vorgangswert, den die Notiz zu `id` traegt oder tragen wird. */
  function valueOf(id: string): string | null {
    const k = knownById.get(id);
    if (k) return k.value !== null && isWikilink(k.value) ? k.value : rootLink(k.path);
    const r = runById.get(id);
    if (!r) return null;
    if (memo.has(id)) return memo.get(id) ?? null;
    // Ein Kreis in den Verweisen (kaputte Header): die Notiz, an der er sich schliesst, wird Wurzel.
    if (visiting.has(id)) return rootLink(r.path);
    visiting.add(id);
    const pred = predecessorOf(r, lookup, tokenPattern);
    const v = pred === null ? rootLink(r.path) : valueOf(pred);
    visiting.delete(id);
    memo.set(id, v);
    return v;
  }

  const out = new Map<string, string>();
  for (const id of runById.keys()) {
    const v = valueOf(id);
    if (v !== null) out.set(id, v);
  }
  return out;
}

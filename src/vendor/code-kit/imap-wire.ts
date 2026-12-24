// vendored from code-kit@0.140.0, src/ts/pure/imap-wire.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** IMAP on the wire (RFC 3501 § 4): reading logical lines with literals, a tokenizer for atoms, strings, NIL and lists, and the
 *  building blocks of a command line (quoting, CR/LF guard, UID sets). Used by `imap-client`.
 *
 *  Origin (Welle 48, D36): mailstone `core/imap/{types,parser,commands}.ts`, the only carrier. Changed against the source:
 *  - the tokenizer was quadratic on a line of many `[` that never close (each atom read to the end of the line and started over);
 *  - a deeply nested list threw a `RangeError` (stack overflow) instead of `NetError("protocol")`, now limited to {@link MAX_LIST_DEPTH};
 *  - the guarded mailbox encoder is named {@link encodeMailboxArg} (the unguarded `encodeMailbox` stays in `imap-mailbox`);
 *  - `chunk` rejects a size below 1 (it looped forever), error texts are English.
 *  Pure, linear. */
import { encodeMailbox } from "./imap-mailbox";
import { NetError, type SocketTransport } from "./socket-transport";

/** Upper bound of one literal (64 MiB). A larger one is no mailbox content but a broken or hostile server. */
export const MAX_LITERAL_BYTES = 64 * 1024 * 1024;

/** Upper bound of the literal bytes of ONE command, all its responses together (and of one line read without a budget). */
export const MAX_COMMAND_LITERAL_BYTES = 256 * 1024 * 1024;

/** Upper bound of the literals of one line; the commands of `imap-client` ask for one, `LIST` may carry two. */
export const MAX_LITERALS_PER_LINE = 100;

/** What is left for the literals of one command; {@link readRawLine} counts it down. */
export interface LiteralBudget {
  bytes: number;
  literals: number;
}

export function literalBudget(bytes = MAX_COMMAND_LITERAL_BYTES, literals = Number.POSITIVE_INFINITY): LiteralBudget {
  return { bytes, literals };
}

/** Upper bound of nested lists in one response; real `BODYSTRUCTURE` answers stay far below. */
export const MAX_LIST_DEPTH = 100;

export type ImapItem =
  | { kind: "atom"; value: string }
  | { kind: "string"; value: string }
  | { kind: "literal"; bytes: Uint8Array }
  | { kind: "nil" }
  | { kind: "list"; items: ImapItem[] };

export interface ImapResponse {
  tag: string;
  items: ImapItem[];
  text: string;
}

export interface RawLine {
  text: string;
  literals: Uint8Array[];
  /** Offset in `text` behind the `{n}` of each literal. With it, the same characters elsewhere in a line stay an atom. */
  literalEnds?: number[];
}

/** A literal is announced by `{n}` at the END of a line (`{n+}` is LITERAL+, RFC 7888). Only there: the same characters inside a
 *  quoted string are text. */
const LITERAL_AT_END = /\{(\d+)\+?\}$/;

export async function readRawLine(t: SocketTransport, budget: LiteralBudget = literalBudget()): Promise<RawLine> {
  const literals: Uint8Array[] = [];
  const literalEnds: number[] = [];
  let text = await t.readLine();
  // Only the segment just read is checked: if the line ends right after a literal (`LIST` with a literal name) the rest is empty, and
  // `text` would still end in `{n}` and read the same literal twice.
  let segment = text;
  for (;;) {
    const m = LITERAL_AT_END.exec(segment);
    if (!m) return { text, literals, literalEnds };
    const n = Number(m[1]);
    if (!Number.isSafeInteger(n) || n < 0 || n > MAX_LITERAL_BYTES) {
      throw new NetError("protocol", `implausible literal size: ${String(m[1])}`);
    }
    // Checked before the bytes are read: an announced size must not be allocated first.
    if (literals.length >= MAX_LITERALS_PER_LINE || budget.literals < 1 || n > budget.bytes) {
      throw new NetError("protocol", "too many literals or literal bytes for one command");
    }
    budget.literals -= 1;
    budget.bytes -= n;
    literalEnds.push(text.length);
    literals.push(await t.readBytes(n));
    segment = await t.readLine();
    text += segment;
  }
}

const DELIM = new Set([" ", "(", ")"]);

/** Positions of the `[` that have no matching `]` behind them. */
function unmatchedBrackets(text: string): Set<number> {
  const open: number[] = [];
  if (text.includes("[")) {
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "[") open.push(i);
      else if (text[i] === "]") open.pop();
    }
  }
  return new Set(open);
}

export function tokenize(text: string, literals: Uint8Array[], literalEnds?: readonly number[]): ImapItem[] {
  const literalAt = literalEnds && new Map(literalEnds.map((end, k) => [end, literals[k]]));
  // Shared by all bracket-counting scans of the line: every atom that fails to balance is read again, so without a budget a line
  // of pairs in front of one open `[` is quadratic. Once spent, the rest is read without counting.
  let bracketSteps = 2 * text.length;
  let i = 0;
  let litIndex = 0;
  let depthOfLists = 0;
  const unmatched = unmatchedBrackets(text);

  function readList(): ImapItem[] {
    const out: ImapItem[] = [];
    for (;;) {
      while (text[i] === " ") i++;
      const c = text[i];
      if (c === undefined || c === ")") return out;
      out.push(readItem());
    }
  }

  function readQuoted(): ImapItem {
    i++; // opening "
    let v = "";
    while (i < text.length) {
      const c = text[i];
      if (c === "\\") {
        v += text[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (c === '"') {
        i++;
        return { kind: "string", value: v };
      }
      v += c;
      i++;
    }
    throw new NetError("protocol", "unterminated quoted string");
  }

  /** End of an atom from `start`. With `keepBrackets`, square brackets and their content belong to the atom (spaces and parentheses
   *  included), which `BODY[HEADER.FIELDS (MESSAGE-ID)]` needs. `-1` when the line ends inside an open bracket. */
  function atomEnd(start: number, keepBrackets: boolean): number {
    let j = start;
    let depth = 0;
    while (j < text.length) {
      const c = text[j];
      if (c === undefined) break;
      if (keepBrackets && --bracketSteps < 0) return -1;
      if (keepBrackets && c === "[") {
        // A bracket that never closes: the scan could only end at the end of the line. Say so now (the linear part of the tokenizer).
        if (unmatched.has(j)) return -1;
        depth++;
      }
      // Never below 0: a `]` without `[` must not make the depth negative, or no delimiter would ever apply again.
      else if (keepBrackets && c === "]") depth = Math.max(0, depth - 1);
      else if (depth === 0 && DELIM.has(c)) break;
      j++;
    }
    return depth > 0 ? -1 : j;
  }

  /** The square bracket is NOT symmetric: RFC 3501 § 9 counts `]` among the atom specials (`resp-specials`) but not `[`, so a keyword
   *  flag may carry `[` without closing it. Bracket counting exists for `BODY[...]` only; a line that ends with an open bracket was no
   *  section, and the atom is read again without counting. Treating `)` inside brackets as the end instead would cut
   *  `BODY[HEADER.FIELDS (MESSAGE-ID)]` after `(MESSAGE-ID`. A stray `[` followed later by a foreign `]` cannot be told apart. */
  function readAtom(): ImapItem {
    const start = i;
    const balanced = atomEnd(start, true);
    i = balanced >= 0 ? balanced : atomEnd(start, false);
    const value = text.slice(start, i);
    if (value === "NIL") return { kind: "nil" };
    if (LITERAL_AT_END.test(value)) {
      // Without positions (a hand-built line) the literals are handed out in order.
      const bytes = literalAt ? literalAt.get(i) : literals[litIndex++];
      return bytes ? { kind: "literal", bytes } : { kind: "atom", value };
    }
    return { kind: "atom", value };
  }

  function readItem(): ImapItem {
    const c = text[i];
    if (c === "(") {
      if (depthOfLists >= MAX_LIST_DEPTH) throw new NetError("protocol", `more than ${String(MAX_LIST_DEPTH)} nested lists`);
      i++;
      depthOfLists++;
      const items = readList();
      depthOfLists--;
      if (text[i] === ")") i++;
      return { kind: "list", items };
    }
    if (c === '"') return readQuoted();
    return readAtom();
  }

  // A stray `)` at the top level ends `readList`: what follows it is dropped, as in the source.
  return readList();
}

export function parseResponse(raw: RawLine): ImapResponse {
  const items = tokenize(raw.text, raw.literals, raw.literalEnds);
  const first = items[0];
  const tag = first?.kind === "atom" ? first.value : "";
  const space = raw.text.indexOf(" ");
  return { tag, items, text: space === -1 ? "" : raw.text.slice(space + 1) };
}

export function firstLiteral(items: ImapItem[]): Uint8Array | null {
  for (const it of items) {
    if (it.kind === "literal") return it.bytes;
    if (it.kind === "list") {
      const inner = firstLiteral(it.items);
      if (inner) return inner;
    }
  }
  return null;
}

export function findAtomValue(items: ImapItem[], key: string): string | null {
  for (let i = 0; i < items.length - 1; i++) {
    const k = items[i];
    const v = items[i + 1];
    if (k?.kind === "atom" && k.value.toUpperCase() === key.toUpperCase() && v?.kind === "atom") return v.value;
  }
  return null;
}

/** A value from settings must never turn one command line into two. */
export function assertNoCrlf(value: string, what: string): void {
  if (/[\r\n]/.test(value)) throw new NetError("protocol", `${what} contains line breaks`);
}

/** The mailbox name for a command line: `encodeMailbox` (modified UTF-7) behind the CR/LF guard. */
export function encodeMailboxArg(name: string): string {
  assertNoCrlf(name, "mailbox name");
  return encodeMailbox(name);
}

export function quoteArg(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** May this value go into a SEARCH command as a quoted string? Printable ASCII without space only: CR and LF would be a second
 *  command line, and without `CHARSET` non-ASCII cannot be searched safely (RFC 3501 § 6.4.4). */
export function isSearchableValue(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x21 || c > 0x7e) return false;
  }
  return true;
}

export function buildUidSet(uids: readonly number[]): string {
  // Deduplicated before sorting: duplicates would give "1,1:3" instead of "1:3".
  const sorted = [...new Set(uids)].sort((a, b) => a - b);
  const parts: string[] = [];
  let i = 0;
  while (i < sorted.length) {
    const start = sorted[i];
    if (start === undefined) break;
    let end = start;
    while (i + 1 < sorted.length && sorted[i + 1] === end + 1) { i++; end += 1; }
    parts.push(start === end ? String(start) : `${String(start)}:${String(end)}`);
    i++;
  }
  return parts.join(",");
}

export function chunk<T>(items: readonly T[], size: number): T[][] {
  if (!(size >= 1)) throw new RangeError("chunk size must be at least 1");
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// vendored from code-kit@0.140.0, src/ts/web/link-targets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Lifted from mailstone (obsidian-kit, src/apps/mailstone/core/render/safe-body.ts), Welle 48.
/** Link targets of a Markdown TEXT (not of a DOM): the text-side companion of `web/link-guard`.
 *
 *  `neutralizeUnsafeLinksInTree` cuts a `javascript:` target in a rendered tree; text that is WRITTEN to a note (a foreign mail, a
 *  model answer) is rendered later by every processor of the vault, so its targets have to be cut before it is stored. Every
 *  destination of an inline link `](…)` and of a reference definition (`]: …`, wherever it stands: quote, list, any label) is read the way a Markdown parser reads it
 *  (backslash escapes and character references resolved: `java&#115;cript:` and `javascript\:` are `javascript:`) and checked with
 *  {@link isSafeHref}. An unsafe or overlong (> 2048 characters) inline destination becomes `#`, the link text stays; before an unsafe definition target the
 *  colon is escaped (`]\:`), which turns it into plain text that renders unchanged (prose like `[Anna]: Termin: morgen` loses nothing). Idempotent.
 *
 *  Order: this pass sees what is left as a destination, so run it AFTER `pure/safe-markdown` `neutralizeModelMarkdown`:
 *  `neutralizeLinkTargets(neutralizeModelMarkdown(md))`. The composition is the caller's; it is not a kit function.
 *
 *  A footnote definition (`[^label]:` at the start of a line, behind quote or list markers too; a label without blank and bracket) is
 *  prose, not a link: `[^1]: Quelle: Zeitung` stays a footnote. Its target is masked only when it is a never-scheme (`javascript:`,
 *  `data:`, `vbscript:`, `file:`, `app:`, `obsidian:`) with something after the colon (anything but ASCII whitespace or the end of the text
 *  counts: U+00A0, U+3000, U+FEFF do not end a destination in CommonMark), or overlong, because a processor without
 *  footnotes reads the line as a reference definition; other unknown schemes there are left to the DOM pass.
 *
 *  Not covered: autolinks `<javascript:…>` and raw `<a href>` (the first pass turns `<` into `&lt;`), a destination that a parser reads
 *  through a rule this function does not know — the DOM pass after rendering stays the second line. */
import { decodeEntities } from "../decode-entities";
import { isSafeHref } from "./link-guard";

const UNSAFE_TARGET = "#";
/** A destination longer than this is replaced without being read. */
const DEST_CAP = 2048;

/** Named references for a blank or an invisible character. `decodeEntities` leaves them as written, a Markdown parser resolves them, and
 *  `linkScheme` skips what they stand for, so a plain space does. */
const BLANK_NAMES = /&(?:nbsp|NonBreakingSpace|ensp|emsp|emsp1[34]|numsp|puncsp|thinsp|ThinSpace|hairsp|VeryThinSpace|MediumSpace|ThickSpace|zwnj|zwj|lrm|rlm);/g;

function markdownDestination(raw: string): string {
  return decodeEntities(raw.replace(/\\([!-/:-@[-`{-~])/g, "$1").replace(BLANK_NAMES, " "), "html");
}

/** Positions every destination scan needs, computed once in one pass so that each hit costs O(1): a text of many `](` is linear, not
 *  hits x cap. Escapes (`\\x`) are skipped the way the old per-hit scan skipped them. */
interface Scan {
  n: number;
  /** First unescaped whitespace at or after i. */
  nextWs: Int32Array;
  /** First index j > i whose parenthesis depth is below that at i (the unescaped `)` that closes a bare destination is j - 1), or n + 1. */
  nextLess: Int32Array;
  nextGt: Int32Array;
  nextNl: Int32Array;
}

/** Indexed read that stays a number under `noUncheckedIndexedAccess`. */
function at(a: ArrayLike<number>, i: number): number {
  return a[i] ?? 0;
}

function scanOf(s: string): Scan {
  const n = s.length;
  const depth = new Int32Array(n + 2);
  const wsAt = new Uint8Array(n + 1);
  let d = 0;
  let i = 0;
  while (i < n) {
    depth[i] = d;
    const c = s.charAt(i);
    if (c === "\\") { if (i + 1 < n) depth[i + 1] = d; i += 2; continue; }
    if (/\s/.test(c)) wsAt[i] = 1;
    else if (c === "(") d++;
    else if (c === ")") d--;
    i++;
  }
  depth[n] = d;
  depth[n + 1] = d;
  const nextWs = new Int32Array(n + 2);
  const nextGt = new Int32Array(n + 2);
  const nextNl = new Int32Array(n + 2);
  nextWs[n] = nextGt[n] = nextNl[n] = n;
  nextWs[n + 1] = nextGt[n + 1] = nextNl[n + 1] = n;
  for (let k = n - 1; k >= 0; k--) {
    nextWs[k] = wsAt[k] === 1 ? k : at(nextWs, k + 1);
    nextGt[k] = s.charAt(k) === ">" ? k : at(nextGt, k + 1);
    nextNl[k] = s.charAt(k) === "\n" ? k : at(nextNl, k + 1);
  }
  const nextLess = new Int32Array(n + 2);
  const stack: number[] = [];
  for (let k = n; k >= 0; k--) {
    while (stack.length > 0 && at(depth, at(stack, stack.length - 1)) >= at(depth, k)) stack.pop();
    nextLess[k] = stack.length > 0 ? at(stack, stack.length - 1) : n + 1;
    stack.push(k);
  }
  return { n, nextWs, nextLess, nextGt, nextNl };
}

/** Range of the destination that starts at `from` (`<...>` form or bare form with balanced parentheses) and whether it was cut at the cap.
 *  Blanks are skipped before it, and after a line break also quote markers `>`: `> [a]:\n> javascript:x` has its destination on the
 *  next line, behind the marker of the container. */
function destinationRange(s: string, sc: Scan, from: number): { start: number; end: number; truncated: boolean } {
  const n = sc.n;
  let p = from;
  let seenNl = false;
  while (p < n) {
    const c = s.charAt(p);
    if (c === "\n") seenNl = true;
    else if (!/\s/.test(c) && !(c === ">" && seenNl)) break;
    p++;
  }
  const limit = Math.min(n, p + DEST_CAP);
  if (s.charAt(p) === "<") {
    const q = Math.min(at(sc.nextGt, p + 1), at(sc.nextNl, p + 1));
    if (q < limit) return s.charAt(q) === ">" ? { start: p, end: q + 1, truncated: false } : { start: p, end: p, truncated: false };
    return { start: p, end: limit, truncated: limit < n };
  }
  const close = at(sc.nextLess, p) - 1;
  const cand = Math.min(at(sc.nextWs, p), close, n);
  return { start: p, end: Math.min(cand, limit), truncated: cand >= limit && limit < n };
}

/** `[^label]:` at the start of a line, behind quote and list markers. The match ends right after the colon. */
const FOOTNOTE_DEF = /(?:^|\n)(?:[ \t]*(?:>|[-+*]|[0-9]{1,9}[.)]))*[ \t]*\[\^[^\][\s\\]+\]:/g;
/** A scheme with nothing behind it (`File:` in `[^1]: File: report.pdf`) opens nothing. */
const BARE_SCHEME = /^[a-z][a-z0-9+.-]*:$/i;

/** Whether the destination at `from` is unsafe or overlong; its range is pushed to `edits` when `replace` is given. */
function guardTarget(s: string, sc: Scan, from: number, edits: Array<[number, number, string]> | null, footnote = false): boolean {
  const r = destinationRange(s, sc, from);
  if (r.end === r.start) return false;
  let unsafe = r.truncated;
  if (!unsafe) {
    const dest = markdownDestination(s.slice(r.start, r.end).replace(/^<|>$/g, ""));
    // In a footnote any word with a colon is prose; `internal` keeps refusing the never-schemes and `obsidian:`. A bare scheme is exempt
    // only when the raw text ends there for a parser too: `destinationRange` stops at every `\s`, CommonMark only at ASCII whitespace,
    // so `javascript:<U+00A0>alert(1)` is one destination there.
    const bare = footnote && BARE_SCHEME.test(s.slice(r.start, r.end)) && /^[ \t\r\n]?$/.test(s.charAt(r.end));
    unsafe = !isSafeHref(dest, { internal: footnote }) && !bare;
  }
  if (unsafe && edits !== null) edits.push([r.start, r.end, UNSAFE_TARGET]);
  return unsafe;
}

/** Every unsafe destination (`javascript:`, `data:`, `vbscript:`, `file:`, `app:`, `obsidian:`, unknown schemes, overlong) of an inline
 *  link becomes `#`; before an unsafe `]:` the colon is escaped (`]\:`), so the text stays word for word and is no definition.
 *  `http(s):`, `mailto:`, relative and `#…` targets stay. See the module header for the order with `neutralizeModelMarkdown`. */
export function neutralizeLinkTargets(md: string): string {
  const edits: Array<[number, number, string]> = [];
  const sc = scanOf(md);
  for (const m of md.matchAll(/\]\(/g)) guardTarget(md, sc, (m.index ?? 0) + 2, edits);
  // A reference definition is not located by its line: it may sit in a quote or a list, its label may hold `\]`, span lines or be
  // over 999 characters (marked reads it). Every `]:` is read as one. Prose such as `[Anna]: Termin: morgen` reads as one too, so the
  // fix leaves the target alone and masks the colon: `]\:` is no definition and renders as `]:`.
  const footnotes = new Set<number>();
  for (const m of md.matchAll(FOOTNOTE_DEF)) footnotes.add((m.index ?? 0) + m[0].length - 2);
  for (const m of md.matchAll(/\]:/g)) {
    const i = m.index ?? 0;
    if (guardTarget(md, sc, i + 2, null, footnotes.has(i))) edits.push([i + 1, i + 2, "\\:"]);
  }
  if (edits.length === 0) return md;
  edits.sort((x, y) => x[0] - y[0]);
  let out = "";
  let pos = 0;
  for (const [x, y, rep] of edits) {
    if (x < pos) continue;
    out += md.slice(pos, x) + rep;
    pos = y;
  }
  return out + md.slice(pos);
}

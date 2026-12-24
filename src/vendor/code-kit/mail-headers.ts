// vendored from code-kit@0.140.0, src/ts/pure/mail-headers.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/**
 * Mail header values: RFC 2047 encoded words, folding, Message-ID and References reading, address checks.
 *
 * Moved from mailstone `core/mime/headers.ts`, `sanitizeHeaderValue` from `core/mime/build.ts` and `isAddress` (here `isMailAddress`)
 * from `core/send/outgoing.ts` (Welle 48, D35). Pure, every pattern is linear on foreign input.
 */
import { utf8ToBase64 } from "./data-url";
import { sha256HexUtf8 } from "./sha256";

export interface MailAddress {
  name: string;
  address: string;
}

/** CR, LF, every other control character and runs of white space become one space. Every value that ends up in a header line must pass
 *  through here, or a value such as "x\r\nBcc: ..." adds a header line. */
export function sanitizeHeaderValue(v: string): string {
  return v.replace(/[\s\p{Cc}]+/gu, " ").trim();
}

// Invisible letters are not `Cf`: the fillers (U+115F, U+1160, U+3164, U+FFA0, all default-ignorable) and the blank braille U+2800
// would push the real domain out of a confirmation dialog.
const ADDRESS = /^[^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800@<>,;:"\\()]+@([^\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800@<>,;:"\\()]+)$/u;

/** A strict, coarse address grammar: one `@`, a dot inside the domain, no white space, control or format
 *  characters (zero width, bidi overrides) or list/route punctuation.
 *  Safe to put into a header line and into an SMTP `RCPT TO:<...>`. */
export function isMailAddress(s: string): boolean {
  // RFC 5321 path limit: longer addresses would push a header line past 998 characters.
  if (s.length > 254) return false;
  const m = ADDRESS.exec(s);
  return m !== null && (m[1] ?? "").slice(1, -1).includes(".");
}

// The optional group starts with a non-space, so the two white-space runs cannot share characters (`<` plus many spaces stays linear).
const BRACKETED = /<\s*(?:([^<>\s]+)\s*)?>/;

export function normalizeMessageId(raw: string | null | undefined): string | null {
  if (!raw) return null;
  // White space directly inside the brackets is tolerated; the captured id never contains white space.
  const m = BRACKETED.exec(raw);
  if (m) return m[1] ?? null;
  // Without brackets the trimmed value itself, but never one with white space or bracket remains (header injection surface).
  const v = raw.trim();
  return v.length > 0 && !/[\s<>]/.test(v) ? v : null;
}

export function splitReferences(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out = new Set<string>();
  for (const m of raw.matchAll(new RegExp(BRACKETED, "g"))) if (m[1]) out.add(m[1]);
  if (out.size > 0) return [...out];
  // Fallback only without any bracketed id: some senders write ids bare, separated by white space or commas.
  for (const t of raw.split(/[\s,]+/)) if (t.includes("@") && !/[<>]/.test(t)) out.add(t);
  return [...out];
}

/** Display form ("Name <address>"). For notes and lists, not for a header line: the name is not quoted. */
export function formatAddress(a: MailAddress): string {
  return a.name ? `${a.name} <${a.address}>` : a.address;
}

/** Reverse of {@link formatAddress}: the bare address out of "Name <address>" or out of a bare address, or `null`. */
export function addressOf(formatted: string): string | null {
  const m = /<([^<>]+)>\s*$/.exec(formatted.trim());
  const candidate = (m?.[1] ?? formatted).trim();
  return candidate.includes("@") && !candidate.includes(" ") ? candidate : null;
}

// RFC 2047 limits one encoded word to 75 characters: 63 base64 characters, rounded down to whole 3-byte groups = 45 bytes.
const ENCODED_WORD_CHUNK_BYTES = 45;
// An ASCII word longer than this cannot be folded and would break the SMTP line limit of 998.
const MAX_PLAIN_WORD = 900;

/** `value` unchanged when it can stand in a header as it is, otherwise as UTF-8 "B" encoded words (split on code points). */
export function encodeHeaderWord(value: string): string {
  // Plain only when printable ASCII, nothing a reader would decode as an encoded word, and every word foldable.
  if (/^[ -~]*$/.test(value) && !value.includes("=?") && value.split(" ").every((w) => w.length <= MAX_PLAIN_WORD)) return value;
  const encoder = new TextEncoder();
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 0;
  for (const cp of value) {
    const byteLen = encoder.encode(cp).length;
    if (current && currentBytes + byteLen > ENCODED_WORD_CHUNK_BYTES) {
      chunks.push(current);
      current = "";
      currentBytes = 0;
    }
    current += cp;
    currentBytes += byteLen;
  }
  if (current) chunks.push(current);
  // White space between adjacent encoded words is not shown when decoding (RFC 2047).
  return chunks.map((c) => `=?UTF-8?B?${utf8ToBase64(c)}?=`).join(" ");
}

/** "Name: value" folded at spaces. CR and LF inside `value` become spaces; a `name` that is not a header field name throws. */
export function foldHeader(name: string, value: string): string {
  if (!/^[!-9;-~]+$/.test(name)) throw new Error("invalid header name");
  const words = value.replace(/[\r\n]+/g, " ").split(" ");
  const lines: string[] = [];
  let cur = `${name}:`;
  for (const w of words) {
    // A long FIRST word moves to its own line too, so "Name: " plus a 72-character encoded word stays within 78.
    if (cur.length + 1 + w.length > 76) {
      lines.push(cur);
      cur = ` ${w}`;
    } else cur += ` ${w}`;
  }
  lines.push(cur);
  return lines.join("\r\n");
}

/** A stable id for a mail without Message-ID: `noid-` plus 32 hex characters. */
export function fallbackId(date: string, from: string, subject: string): string {
  return `noid-${sha256HexUtf8(`${date}|${from}|${subject}`).slice(0, 32)}`;
}

/** No second "Re:" in front, and none in front of a German "AW:" either. */
const REPLY_PREFIX = /^(re|aw)\s*:/i;

/** The subject of a reply. From mailstone `core/commands/reply.ts` (Welle 50). */
export function replySubject(subject: string): string {
  const s = subject.trim();
  if (s === "") return "Re:";
  return REPLY_PREFIX.test(s) ? s : `Re: ${s}`;
}

/** A `mailto:` URL for a reply (RFC 6068). `@` stays raw: `%40` is allowed but older mail clients treat it differently. Every value is
 *  percent-encoded, so none of them can add a second parameter or header. From mailstone `core/commands/reply.ts` (Welle 50). */
export function buildMailtoUrl(input: { to: string; subject: string; inReplyTo: string | null }): string {
  const to = encodeURIComponent(input.to).replace(/%40/g, "@");
  const params = [`subject=${encodeURIComponent(replySubject(input.subject))}`];
  if (input.inReplyTo) params.push(`in-reply-to=${encodeURIComponent(`<${input.inReplyTo}>`)}`);
  return `mailto:${to}?${params.join("&")}`;
}

// vendored from code-kit@0.131.0, src/ts/pure/mime-build.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/**
 * Builds an outgoing MIME message (text, HTML, iCalendar invitation, attachments), hardened against header and SMTP command injection.
 *
 * Moved from mailstone `core/mime/build.ts`; `OutgoingMessage`, `Sender` and `validateOutgoing` from `core/send/outgoing.ts`
 * (Welle 48, D35). The mailer name and the boundary tag are options now. Pure; the caller passes the date and the Message-ID.
 */
import { bytesToBase64 } from "./data-url";
import { encodeHeaderWord, foldHeader, isMailAddress, sanitizeHeaderValue } from "./mail-headers";
import { sha256HexUtf8 } from "./sha256";

export interface OutgoingMessage {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  calendar?: { method: "REQUEST" | "CANCEL" | "REPLY"; ics: string };
  attachments?: { name: string; type: string; data: Uint8Array }[];
  inReplyTo?: string;
  references?: string[];
}

export interface Sender {
  address: string;
  name: string;
}

export type OutgoingValidation = { ok: true } | { ok: false; code: "no-recipients" | "invalid-address" };

export interface BuildOptions {
  sender: Sender;
  messageId: string;
  date: Date;
  boundarySeed?: string;
  /** Value of the `X-Mailer` header; without it there is no such header. */
  mailer?: string;
  /** Goes into the MIME boundaries (`=_<tag>_<hash>`); letters, digits and `-` only. Default `part`. */
  boundaryTag?: string;
}

/** Needs at least one recipient and only well-formed addresses. An empty subject is allowed (RFC 5322 does not require one). */
export function validateOutgoing(msg: OutgoingMessage): OutgoingValidation {
  const all = [...msg.to, ...(msg.cc ?? []), ...(msg.bcc ?? [])];
  if (all.length === 0) return { ok: false, code: "no-recipients" };
  if (!all.every(isMailAddress)) return { ok: false, code: "invalid-address" };
  return { ok: true };
}

const CRLF = "\r\n";
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const METHODS: readonly string[] = ["REQUEST", "CANCEL", "REPLY"];
const pad = (n: number): string => String(n).padStart(2, "0");

/** `d` as an RFC 5322 date in the local time zone. */
export function rfc5322Date(d: Date): string {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const a = Math.abs(off);
  return `${DAYS[d.getDay()]}, ${pad(d.getDate())} ${MONTHS[d.getMonth()]} ${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())} ${sign}${pad(Math.floor(a / 60))}${pad(a % 60)}`;
}

/** Quoted-printable with CRLF line ends and lines of at most 76 characters; a space or tab that ends a line or the text is encoded,
 *  because a reader strips it otherwise. */
export function encodeQuotedPrintable(text: string): string {
  const bytes = new TextEncoder().encode(text.replace(/\r?\n/g, CRLF));
  let out = "";
  let line = "";
  const flush = (soft: boolean): void => {
    out += line + (soft ? "=" : "") + CRLF;
    line = "";
  };
  const protectEnd = (): void => {
    const last = line[line.length - 1];
    if (last !== " " && last !== "\t") return;
    line = line.slice(0, -1);
    if (line.length + 3 > 76) flush(true);
    line += last === " " ? "=20" : "=09";
  };
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i] ?? 0;
    if (b === 13 && bytes[i + 1] === 10) {
      protectEnd();
      flush(false);
      i++;
      continue;
    }
    const enc = (b === 61 || b < 32 || b > 126) && b !== 9 ? `=${b.toString(16).toUpperCase().padStart(2, "0")}` : String.fromCharCode(b);
    if (line.length + enc.length > 75) flush(true);
    line += enc;
  }
  protectEnd();
  return out + line;
}

// Longest Message-ID taken over into a header line, and longest "type/subtype" (RFC 6838: 127 each). Both are foreign data, and a
// line of more than 998 characters is refused or cut on the way.
const MAX_ID = 250;
const MAX_TYPE = 255;
// Longest ASCII file name written as a plain quoted string; anything longer or outside printable ASCII goes through RFC 2231.
const MAX_PLAIN_NAME = 200;

/** Ids carry no white space, control characters or brackets inside `<...>`. */
function sanitizeId(v: string): string {
  return v.replace(/[\s\p{Cc}<>]+/gu, "");
}

/** An id of a foreign mail for `In-Reply-To` / `References`; one over {@link MAX_ID} is dropped (empty string). */
function referenceId(v: string): string {
  const id = sanitizeId(v);
  return id.length <= MAX_ID ? id : "";
}

/** Cut at the first white space or `;` BEFORE filtering ("text/plain\r\nContent-Disposition: inline" has only one `/`), then keep
 *  token characters; anything that is not "type/subtype" becomes the safe default. */
function sanitizeAttachmentType(v: string): string {
  const rawType = v.split(/[\s;]/)[0] ?? "";
  const type = rawType.replace(/[^A-Za-z0-9!#$&^_.+\-/]/g, "");
  return type.length <= MAX_TYPE && /^[^/]+\/[^/]+$/.test(type) ? type : "application/octet-stream";
}

/** The `From` value. A display name with RFC 5322 specials is quoted, or "x <a@b.example>, y" would add a second sender. */
function fromValue(displayName: string, address: string): string {
  const clean = sanitizeHeaderValue(displayName);
  const name = /^"[^"\\]*"$/.test(clean) ? clean.slice(1, -1) : clean;
  if (!name) return address;
  const encoded = encodeHeaderWord(name);
  const phrase = encoded === name && /[()<>[\]:;@\\,."]/.test(name) ? `"${name.replace(/["\\]/g, "\\$&")}"` : encoded;
  return `${phrase} <${address}>`;
}

function base64Lines(data: Uint8Array): string {
  const b64 = bytesToBase64(data);
  const lines: string[] = [];
  for (let i = 0; i < b64.length; i += 76) lines.push(b64.slice(i, i + 76));
  return lines.join(CRLF);
}

function qpPart(contentType: string, content: string): string {
  return `Content-Type: ${contentType}${CRLF}Content-Transfer-Encoding: quoted-printable${CRLF}${CRLF}${encodeQuotedPrintable(content)}`;
}

/** One MIME parameter with its leading `;`. A short printable ASCII value stays a quoted string. Everything else is UTF-8 in the
 *  extended form of RFC 2231, percent-encoded and split into numbered lines (between code points) of at most 78 characters. */
function parameter(key: string, value: string): string {
  if (value.length <= MAX_PLAIN_NAME && /^[ -~]*$/.test(value)) return `; ${key}="${value}"`;
  const encoder = new TextEncoder();
  const segments: string[] = [];
  let current = "UTF-8''";
  for (const cp of value) {
    let encoded = "";
    if (/^[A-Za-z0-9!#$&+\-.^_`|~]$/.test(cp)) encoded = cp;
    else for (const b of encoder.encode(cp)) encoded += `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
    if (current.length + encoded.length > 60) {
      segments.push(current);
      current = "";
    }
    current += encoded;
  }
  segments.push(current);
  if (segments.length === 1) return `;${CRLF} ${key}*=${current}`;
  return segments.map((s, i) => `;${CRLF} ${key}*${i}*=${s}`).join("");
}

function attachmentPart(contentType: string, name: string, data: Uint8Array): string {
  return `Content-Type: ${contentType}${parameter("name", name)}${CRLF}Content-Disposition: attachment${parameter("filename", name)}${CRLF}Content-Transfer-Encoding: base64${CRLF}${CRLF}${base64Lines(data)}`;
}

function multipart(subtype: string, boundary: string, parts: string[]): string {
  return `Content-Type: multipart/${subtype}; boundary="${boundary}"${CRLF}${CRLF}` + parts.map((p) => `--${boundary}${CRLF}${p}${CRLF}`).join("") + `--${boundary}--`;
}

/**
 * The message bytes and the SMTP envelope recipients (`to`, `cc`, `bcc`; `bcc` appears nowhere in the bytes).
 * Throws on an invalid sender or recipient address, an empty Message-ID or an unknown calendar method: a silently trimmed value
 * would be a mail to someone else than shown.
 */
export function buildMime(msg: OutgoingMessage, opts: BuildOptions): { bytes: Uint8Array; envelopeRecipients: string[] } {
  const seed = opts.boundarySeed ?? `${opts.messageId}:${opts.date.getTime()}`;
  const tag = (opts.boundaryTag ?? "part").replace(/[^A-Za-z0-9-]/g, "").slice(0, 32);
  const boundary = (n: number): string => `=_${tag}_${sha256HexUtf8(`${seed}:${n}`).slice(0, 24)}`;
  // envelopeRecipients go into "RCPT TO:" lines unchanged; an address with CRLF would be an SMTP command of its own.
  const recipients = [...msg.to, ...(msg.cc ?? []), ...(msg.bcc ?? [])];
  if (!recipients.every(isMailAddress)) throw new Error("invalid recipient address");
  const senderAddr = opts.sender.address.trim();
  if (!isMailAddress(senderAddr)) throw new Error("invalid sender address");
  const mid = sanitizeId(opts.messageId);
  if (!mid) throw new Error("invalid message-id");
  // The method comes from another plugin at run time; the type does not protect the header line.
  if (msg.calendar && !METHODS.includes(msg.calendar.method)) throw new Error("invalid calendar method");

  const h: string[] = [foldHeader("From", fromValue(opts.sender.name, senderAddr)), foldHeader("To", msg.to.join(", "))];
  if (msg.cc?.length) h.push(foldHeader("Cc", msg.cc.join(", ")));
  h.push(foldHeader("Subject", encodeHeaderWord(sanitizeHeaderValue(msg.subject))), `Date: ${rfc5322Date(opts.date)}`, `Message-ID: <${mid}>`);
  const inReplyTo = referenceId(msg.inReplyTo ?? "");
  if (inReplyTo) h.push(`In-Reply-To: <${inReplyTo}>`);
  const references = (msg.references ?? []).map(referenceId).filter(Boolean);
  if (references.length) h.push(foldHeader("References", references.map((r) => `<${r}>`).join(" ")));
  h.push("MIME-Version: 1.0");
  const mailer = sanitizeHeaderValue(opts.mailer ?? "");
  if (mailer) h.push(foldHeader("X-Mailer", mailer));

  const textPart = qpPart("text/plain; charset=utf-8", msg.text);
  const htmlPart = msg.html ? qpPart("text/html; charset=utf-8", msg.html) : null;
  const parts: string[] = [];
  if (msg.calendar) {
    const cal = qpPart(`text/calendar; method=${msg.calendar.method}; charset=utf-8`, msg.calendar.ics);
    parts.push(multipart("alternative", boundary(1), htmlPart ? [textPart, htmlPart, cal] : [textPart, cal]));
    parts.push(attachmentPart("application/ics", "invite.ics", new TextEncoder().encode(msg.calendar.ics)));
  } else {
    parts.push(htmlPart ? multipart("alternative", boundary(1), [textPart, htmlPart]) : textPart);
  }
  for (const a of msg.attachments ?? []) {
    // Quote and backslash would end or escape the quoted file name.
    const name = sanitizeHeaderValue(a.name).replace(/["\\]/g, "");
    parts.push(attachmentPart(sanitizeAttachmentType(a.type), name, a.data));
  }

  const body = parts.length === 1 ? (parts[0] ?? "") : multipart("mixed", boundary(0), parts);
  return { bytes: new TextEncoder().encode(`${h.join(CRLF)}${CRLF}${body}${CRLF}`), envelopeRecipients: recipients };
}

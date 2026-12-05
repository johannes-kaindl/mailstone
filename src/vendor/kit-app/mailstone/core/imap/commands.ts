// vendored from obsidian-kit@0.129.0, src/apps/mailstone/core/imap/commands.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Bausteine fuer IMAP-Kommandozeilen: Ordnernamen-Kodierung (modified UTF-7, RFC 3501 § 5.1.3),
// Quoting und der CR/LF-Riegel. Alles, was aus den Settings kommt, laeuft hier durch — eine
// Kommandozeile darf nie durch einen Ordnernamen zu zwei Zeilen werden (vgl. STARTTLS-
// Injektionsschutz aus dem M2-Final-Review).
import { bytesToBase64 } from "../../../../code-kit/data-url";
import { NetError } from "../net/types";

export function assertNoCrlf(value: string, what: string): void {
  if (/[\r\n]/.test(value)) throw new NetError("protocol", `${what} enthaelt Zeilenumbrueche`);
}

/** Base64 der UTF-16BE-Bytes, wie modified UTF-7 es verlangt — mit "," statt "/" und ohne "=". */
function b64Utf16(s: string): string {
  const bytes: number[] = [];
  for (const ch of s) {
    const cp = ch.codePointAt(0) ?? 0;
    if (cp > 0xffff) {
      const v = cp - 0x10000;
      const hi = 0xd800 + (v >> 10);
      const lo = 0xdc00 + (v & 0x3ff);
      bytes.push(hi >> 8, hi & 0xff, lo >> 8, lo & 0xff);
    } else {
      bytes.push(cp >> 8, cp & 0xff);
    }
  }
  return bytesToBase64(new Uint8Array(bytes)).replace(/=+$/, "").replace(/\//g, ",");
}

export function encodeMailbox(name: string): string {
  assertNoCrlf(name, "Ordnername");
  let out = "";
  let buf = "";
  const flush = (): void => {
    if (buf) { out += `&${b64Utf16(buf)}-`; buf = ""; }
  };
  for (const ch of name) {
    const cp = ch.codePointAt(0) ?? 0;
    if (ch === "&") { flush(); out += "&-"; continue; }
    if (cp >= 0x20 && cp <= 0x7e) { flush(); out += ch; continue; }
    buf += ch;
  }
  flush();
  return out;
}

/** Die Rueckrichtung von {@link encodeMailbox}, fuer die Namen aus `LIST` (RFC 3501 § 5.1.3). Eine Folge, die kein gueltiges
 *  modified UTF-7 ist (kein Base64, ungerade Bytezahl), bleibt stehen, wie der Server sie schrieb; geworfen wird nie. */
export function decodeMailbox(wire: string): string {
  return wire.replace(/&([^-]*)-/g, (whole: string, b64: string) => {
    if (b64 === "") return "&";
    if (!/^[A-Za-z0-9+,]+$/.test(b64) || b64.length % 4 === 1) return whole;
    const bin = atob(b64.replace(/,/g, "/"));
    if (bin.length % 2 !== 0) return whole;
    let out = "";
    for (let i = 0; i < bin.length; i += 2) out += String.fromCharCode((bin.charCodeAt(i) << 8) | bin.charCodeAt(i + 1));
    return out;
  });
}

export function quoteArg(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Darf dieser Wert als quoted string in ein SEARCH-Kommando? Nur druckbares ASCII ohne
 *  Leerzeichen: CR und LF waeren eine zweite Kommandozeile, und ohne `CHARSET` laesst sich
 *  Nicht-ASCII nicht sicher suchen (RFC 3501 § 6.4.4). Eine Message-ID hat nie Leerraum. */
export function isSearchableValue(value: string): boolean {
  if (value.length === 0) return false;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c < 0x21 || c > 0x7e) return false;
  }
  return true;
}

export function buildUidSet(uids: readonly number[]): string {
  // Set vor dem Sortieren: doppelte UIDs ergaben sonst "1,1:3" statt "1:3" — semantisch dasselbe,
  // aber laenger und im Log irritierend. Sie entstehen, sobald eine Aufrufstelle zwei Quellen
  // zusammenwirft.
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
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

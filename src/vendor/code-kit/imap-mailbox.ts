// vendored from code-kit@0.123.0, src/ts/pure/imap-mailbox.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** IMAP mailbox names in modified UTF-7 (RFC 3501 § 5.1.3): `Entwürfe` ↔ `Entw&APw-rfe`. The wire form is printable ASCII; everything else travels as
 *  Base64 of UTF-16BE between `&` and `-`, with `,` for `/` and no padding, and a literal `&` is `&-`.
 *
 *  Origin (Welle 45, k1): obsidian-kit `apps/mailstone/core/imap/commands.ts` (`encodeMailbox`, `decodeMailbox`, with the Base64 helper `b64Utf16`), the only
 *  carrier; the library had no IMAP module. The mailstone copy also refused a CR or LF in the name (`assertNoCrlf`); that guard stays with the carrier, which
 *  keeps the command line safe, and is not part of the encoding. Here a control character is encoded like any other non-printable one, so **the output of
 *  {@link encodeMailbox} never contains CR, LF or any character outside 0x20..0x7E**, whatever the input.
 *
 *  - {@link encodeMailbox} never throws. A lone surrogate is encoded as the code unit it is and comes back as the same lone surrogate.
 *  - {@link decodeMailbox} never throws. A run between `&` and `-` that is no valid modified UTF-7 (a character outside the alphabet, a length that leaves one
 *    character over, an odd number of bytes) stays as the server wrote it, `&` and `-` included; so does a `&` without a closing `-`.
 *  - A name the encoder wrote decodes to itself; the other direction is not the identity (`&AGE-` is `a`, the encoder writes `a`): a server may encode a printable
 *    character, the encoder never does.
 *  Pure, linear. Not here: the hierarchy delimiter, `INBOX` case rules, the `quoteArg` quoting (a protocol concern of the carrier). */
import { base64ToBytes, bytesToBase64 } from "./data-url";

/** Base64 of the UTF-16BE bytes of `s` (UTF-16 code units, a surrogate pair as two units), `,` for `/`, no `=`. */
function b64Utf16(s: string): string {
  const bytes = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) {
    const unit = s.charCodeAt(i);
    bytes[2 * i] = unit >> 8;
    bytes[2 * i + 1] = unit & 0xff;
  }
  return bytesToBase64(bytes).replace(/=+$/, "").replace(/\//g, ",");
}

/** A mailbox name as it goes on the wire: printable ASCII stays, `&` becomes `&-`, every other run becomes `&<base64>-`. */
export function encodeMailbox(name: string): string {
  let out = "";
  let run = "";
  const flush = (): void => {
    if (run !== "") {
      out += `&${b64Utf16(run)}-`;
      run = "";
    }
  };
  for (let i = 0; i < name.length; i++) {
    const ch = name.charAt(i);
    const code = name.charCodeAt(i);
    if (ch === "&") {
      flush();
      out += "&-";
    } else if (code >= 0x20 && code <= 0x7e) {
      flush();
      out += ch;
    } else run += ch;
  }
  flush();
  return out;
}

/** A mailbox name from the wire form, as `LIST` returns it. Whatever is not valid modified UTF-7 stays as written.
 *  Scanned with `indexOf`, not with a regular expression: `/&([^-]*)-/g` reads to the end of the text from every `&` that no `-` follows, which is quadratic
 *  on a text of many `&` (measured: the mailstone copy, 50 000 × `&A`). */
export function decodeMailbox(wire: string): string {
  let out = "";
  let at = 0;
  for (;;) {
    const open = wire.indexOf("&", at);
    if (open < 0) break;
    const close = wire.indexOf("-", open + 1);
    if (close < 0) break; // no `-` anywhere behind: no later `&` can close either
    out += wire.slice(at, open) + shifted(wire.slice(open, close + 1), wire.slice(open + 1, close));
    at = close + 1;
  }
  return out + wire.slice(at);
}

/** One `&…-` sequence: its text, or the original when `b64` is no valid modified UTF-7. */
function shifted(whole: string, b64: string): string {
  if (b64 === "") return "&";
  if (!/^[A-Za-z0-9+,]+$/.test(b64) || b64.length % 4 === 1) return whole;
  const bytes = base64ToBytes(b64.replace(/,/g, "/"));
  if (bytes.length % 2 !== 0) return whole;
  let out = "";
  for (let i = 0; i < bytes.length; i += 2) out += String.fromCharCode(((bytes[i] ?? 0) << 8) | (bytes[i + 1] ?? 0));
  return out;
}

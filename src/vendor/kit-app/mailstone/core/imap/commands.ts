// vendored from obsidian-kit@0.142.0, src/apps/mailstone/core/imap/commands.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Bausteine fuer IMAP-Kommandozeilen: Ordnernamen-Kodierung (modified UTF-7, RFC 3501 § 5.1.3),
// Quoting und der CR/LF-Riegel. Alles, was aus den Settings kommt, laeuft hier durch — eine
// Kommandozeile darf nie durch einen Ordnernamen zu zwei Zeilen werden (vgl. STARTTLS-
// Injektionsschutz aus dem M2-Final-Review).
import { encodeMailbox as encodeMailboxName } from "../../../../code-kit/imap-mailbox";
import { NetError } from "../net/types";

export { decodeMailbox } from "../../../../code-kit/imap-mailbox";

export function assertNoCrlf(value: string, what: string): void {
  if (/[\r\n]/.test(value)) throw new NetError("protocol", `${what} enthaelt Zeilenumbrueche`);
}

/** Der Ordnername auf der Leitung. Die Kodierung steht in code-kit; der CR/LF-Riegel bleibt hier, weil er die Kommandozeile
 *  schuetzt und nicht Teil der Kodierung ist. */
export function encodeMailbox(name: string): string {
  assertNoCrlf(name, "Ordnername");
  return encodeMailboxName(name);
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

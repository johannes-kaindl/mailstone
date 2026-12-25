// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/mime/parse.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import PostalMime from "postal-mime";
import { parseEml as parseEmlWith, type ParsedMail } from "../../../../code-kit/eml-parse";
import { unquietValue } from "../../../../kit/quiet-marks";

/** Der Parser-Anschluss der App: code-kit `parseEml` bekommt `postal-mime` (Abhaengigkeit der App, nicht des Kits) und liefert
 *  `ParsedMail`. Die einzige Stelle, die `postal-mime` kennt; Aufrufer und Tests binden hier.
 *
 *  Kopfwerte stehen hier wie nach dem Lesen aus der Notiz (`mailFields`), also ohne das Zeichen aus `quietValue`. Braechte eine Mail es schon mit, waere der Wert aus der Mail sonst nie gleich dem aus
 *  der Notiz: der naechste Abgleich faende die Notiz unter ihrer Kennung nicht und legte sie jedes Mal neu an. `messageIdRaw` und die Schluessel der Anhaenge bleiben, wie sie sind. */
export async function parseEml(bytes: Uint8Array): Promise<ParsedMail> {
  const mail = await parseEmlWith(bytes, (b) => PostalMime.parse(b, { attachmentEncoding: "arraybuffer" }));
  const { id, inReplyTo, references, from, to, cc, subject } = mail;
  const head = unquietValue({ id, inReplyTo, references, from, to, cc, subject }) as Pick<ParsedMail, "id" | "inReplyTo" | "references" | "from" | "to" | "cc" | "subject">;
  return { ...mail, ...head, attachments: mail.attachments.map((a) => ({ ...a, name: unquietValue(a.name) })) };
}

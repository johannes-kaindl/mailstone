// vendored from obsidian-kit@0.161.1, src/apps/mailstone/core/mime/parse.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import PostalMime from "postal-mime";
import { parseEml as parseEmlWith, type ParsedMail } from "../../../../code-kit/eml-parse";

/** Der Parser-Anschluss der App: code-kit `parseEml` bekommt `postal-mime` (Abhaengigkeit der App, nicht des Kits) und liefert
 *  `ParsedMail`. Die einzige Stelle, die `postal-mime` kennt; Aufrufer und Tests binden hier. */
export function parseEml(bytes: Uint8Array): Promise<ParsedMail> {
  return parseEmlWith(bytes, (b) => PostalMime.parse(b, { attachmentEncoding: "arraybuffer" }));
}

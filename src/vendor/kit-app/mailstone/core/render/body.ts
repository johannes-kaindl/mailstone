// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/render/body.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import TurndownService from "turndown";
import type { ParsedMail } from "../../../../code-kit/eml-parse";
import { neutralizeModelMarkdown } from "../../../../code-kit/safe-markdown";
import { neutralizeLinkTargets } from "../../../../code-kit/web/link-targets";
import { quietMarks } from "../../../../kit/quiet-marks";
import { addForeignHtmlRules, chooseBodySource, DEFAULT_PLAIN_MIN_RATIO, foreignHtmlToMarkdown } from "../../../../code-kit/foreign-html";

export interface RenderBodyOptions { plainMinRatio?: number; /** Ueberschrift des Blocks, Default "Nachricht" */ heading?: string }

export { DEFAULT_PLAIN_MIN_RATIO };

/** Quellwahl und Turndown-Regeln liegen in code-kit `pure/foreign-html`; hier bleibt der Dienst (Turndown ist Abhaengigkeit der App)
 *  und der deutsche Platzhalter fuer cid:-Bilder (er steht in gespeicherten Notizen, bleibt also). */
export function chooseSource(m: Pick<ParsedMail, "text" | "html">, opts: RenderBodyOptions = {}): "text" | "html" | "none" {
  return chooseBodySource(m, opts.plainMinRatio);
}

let td: TurndownService | null = null;
function turndown(): TurndownService {
  if (td) return td;
  td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" });
  addForeignHtmlRules(td, { inlineImageText: (label) => `(Inline-Bild: ${label})` });
  return td;
}

export function htmlToMarkdown(html: string): string {
  return foreignHtmlToMarkdown(turndown(), html);
}

/** Die Fence-Marker duerfen im gerenderten Mailtext nicht vorkommen: ein "%% mailstone:end %%"
 *  in einer Mail wuerde die verwaltete Zone vorzeitig schliessen und den Rest des Mailtexts in
 *  den freien Bereich entlassen — der beim naechsten Merge unangetastet bliebe und dauerhaft
 *  in der Notiz stuende. Absichtlich unuebersetzt: core bleibt sprachfrei. */
const FENCE_MARKER_RE = /%%\s*mailstone:(begin|end)\s*%%/gi;
const FENCE_MARKER_REPLACEMENT = "(mailstone marker removed)";

/** Der Markdown-Text, den `renderMessageBlock` unter die Ueberschrift setzt: Quellwahl nach `chooseSource`, HTML ueber
 *  Turndown, CRLF zu LF, getrimmt, Fence-Marker ersetzt, bei leerem Ergebnis die Hinweiszeile.
 *
 *  Vorstufe fuer A5 (Anonymizer), verdrahtet mit dem Pseudonymizer-Aufruf: ein Transformer bekommt genau diesen einen
 *  Markdown-Body und gibt ihn zurueck. Zusage: `renderMessageBlock({ ...m, text: bodyMarkdown(m, opts), html: null }, opts)`
 *  ist byte-gleich zu `renderMessageBlock(m, opts)`. Die Funktion ist deshalb idempotent unter ihrer eigenen Ausgabe. */
export function bodyMarkdown(m: Pick<ParsedMail, "text" | "html">, opts: RenderBodyOptions = {}): string {
  const src = chooseSource(m, opts);
  let body: string;
  if (src === "text") body = (m.text ?? "").replace(/\r\n/g, "\n").trim();
  else if (src === "html") body = htmlToMarkdown(m.html ?? "");
  else body = "";
  // Leer ist auch ein HTML, das zu nichts rendert (nur Trackingpixel): dieselbe Hinweiszeile wie ohne Body, damit der
  // Rundlauf ueber `text` (leerer Text waehlt "none") dieselben Bytes ergibt.
  if (body === "") body = NO_TEXT;
  // Fremdtext: aktiven und nachladenden Inhalt entschaerfen, bevor er in die Notiz geschrieben wird (Klartext und HTML gleichermassen).
  return quietMarks(neutralizeLinkTargets(neutralizeModelMarkdown(body)).replace(FENCE_MARKER_RE, FENCE_MARKER_REPLACEMENT));
}

const NO_TEXT = "*(no text content)*";

export function renderMessageBlock(m: Pick<ParsedMail, "text" | "html">, opts: RenderBodyOptions = {}): string {
  return `## ${opts.heading ?? "Nachricht"}\n\n${bodyMarkdown(m, opts)}`;
}

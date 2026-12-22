// vendored from code-kit@0.131.0, src/ts/pure/foreign-html.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// New in code-kit (Welle 48, D26): how HTML from somebody else (a mail, a web page, a feed) becomes Markdown, lifted from mailstone
// `core/render/body.ts`. THE RESULT IS WRITTEN INTO A NOTE.
//
// code-kit has no npm dependencies, so the converter (Turndown) is the CALLER'S: it makes the service and hands it in; this module adds the
// rules. Make the service with `{ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-" }` as mailstone does. What stays in
// the app: its own markers (mailstone replaces its `%% …:begin/end %%` zone markers afterwards), the block heading, the empty-body line.
//
// This is NOT a security boundary. Link targets, image URLs (a remote image in a note is fetched when the note is shown) and markup that
// Markdown passes through are the business of `web/remote-resources` and `web/link-guard`.

/** What the rules need of a DOM node; a Turndown node has it. */
export interface HtmlNodeLike {
  nodeName: string;
  getAttribute(name: string): string | null;
}

/** What this module calls on a Turndown service (`TurndownService` fits). */
export interface TurndownLike {
  addRule(key: string, rule: object): unknown;
  turndown(html: string): string;
}

export interface ForeignHtmlOptions {
  /** The text for an inline image (`cid:`), from its alt, title or content id. Default `(inline image: <label>)`. */
  inlineImageText?: (label: string) => string;
  /** Levels every heading is pushed down, capped at `######`, so that a mail's `<h1>` stays under the heading of its block. Default 2. */
  headingShift?: number;
}

/** Adds to `service`: `style`, `script`, `head`, `title` are dropped; 1×1 images with literal `width="1" height="1"` (tracking pixels) are
 *  dropped; `cid:` images become a text (never a data URI, never extracted); headings move down; layout tables become paragraphs. */
export function addForeignHtmlRules(service: TurndownLike, options: ForeignHtmlOptions = {}): void {
  const imageText = options.inlineImageText ?? ((label: string) => `(inline image: ${label})`);
  const shift = options.headingShift ?? 2;
  const rule = (name: string, filter: string[] | string | ((node: HtmlNodeLike) => boolean), replacement: (content: string, node: HtmlNodeLike) => string): void => {
    service.addRule(name, { filter, replacement });
  };
  rule("foreign-drop", ["style", "script", "head", "title"], () => "");
  rule("tracking-pixel", (node) => node.nodeName === "IMG" && node.getAttribute("width") === "1" && node.getAttribute("height") === "1", () => "");
  rule("cid-image", (node) => node.nodeName === "IMG" && (node.getAttribute("src") ?? "").startsWith("cid:"),
    (_content, node) => imageText(node.getAttribute("alt") || node.getAttribute("title") || (node.getAttribute("src") ?? "").slice(4)));
  rule("heading-demote", ["h1", "h2", "h3", "h4", "h5", "h6"],
    (content, node) => `\n\n${"#".repeat(Math.min(Number(node.nodeName.charAt(1)) + shift, 6))} ${content}\n\n`);
  // Layout tables of mails are not tabular data: cells as text with blanks, rows as paragraphs.
  rule("table-cell", ["td", "th"], (content) => `${content.trim()} `);
  rule("table-row", "tr", (content) => `${content.trim()}\n\n`);
  rule("table", ["table", "thead", "tbody", "tfoot"], (content) => content);
}

/** `service.turndown(html)` with at most one blank line in a row, trimmed. Call {@link addForeignHtmlRules} on the service first. */
export function foreignHtmlToMarkdown(service: TurndownLike, html: string): string {
  return service.turndown(html).replace(/\n{3,}/g, "\n\n").trim();
}

/** A plain part that is shorter than this share of the HTML's text is a stub ("This message contains HTML."). */
export const DEFAULT_PLAIN_MIN_RATIO = 0.1;

/** `s` without every `<tag …>…</tag>` block; an opener without closer stays. */
function withoutBlocks(s: string, tag: "style" | "script"): string {
  const open = new RegExp(`<${tag}`, "gi");
  const close = new RegExp(`</${tag}>`, "gi");
  let out = "";
  let from = 0;
  for (let m = open.exec(s); m; m = open.exec(s)) {
    close.lastIndex = m.index + m[0].length;
    if (!close.exec(s)) break;
    out += s.slice(from, m.index);
    from = close.lastIndex;
    open.lastIndex = from;
  }
  return out + s.slice(from);
}

/** What `/<[^>]+>/g` with `" "` does, in one pass. */
function tagsToBlanks(s: string): string {
  let out = "";
  let from = 0;
  let end = -1;
  for (let at = s.indexOf("<"); at !== -1; at = s.indexOf("<", at + 1)) {
    if (at < from) continue;
    if (end <= at) end = s.indexOf(">", at + 1);
    if (end === -1) break;
    if (end === at + 1) continue;
    out += s.slice(from, at) + " ";
    from = end + 1;
  }
  return out + s.slice(from);
}

function textLengthOfHtml(html: string): number {
  return tagsToBlanks(withoutBlocks(withoutBlocks(html, "style"), "script")).replace(/\s+/g, " ").trim().length;
}

/** Which part of a message carries the content: the plain `text`, the `html`, or `none` when both are blank. Plain wins unless it is shorter
 *  than `plainMinRatio` (default {@link DEFAULT_PLAIN_MIN_RATIO}) of the text of the HTML. */
export function chooseBodySource(parts: { text?: string | null; html?: string | null }, plainMinRatio: number = DEFAULT_PLAIN_MIN_RATIO): "text" | "html" | "none" {
  const text = (parts.text ?? "").trim();
  const html = (parts.html ?? "").trim();
  if (!text && !html) return "none";
  if (!html) return "text";
  if (!text) return "html";
  return text.length >= plainMinRatio * textLengthOfHtml(html) ? "text" : "html";
}

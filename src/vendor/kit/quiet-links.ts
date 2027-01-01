// vendored from obsidian-kit@0.178.0, src/pure/quiet-links.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// quiet-links.ts — ein Link auf eine Datei, deren Name `<%` enthält, so geschrieben, dass die Zeichenfolge weder in der Notiz noch in ihrer gezeichneten Fassung steht. Die Datei behält ihren Namen. Kein obsidian-Import.
//
// `quietMarks` geht hier nicht: ein Zeichen im Pfad, und der Link träfe die Datei nicht mehr. Ein Markdown-Link darf seinen Pfad dagegen kodiert schreiben, und Obsidian liest daraus wieder genau denselben
// (gemessen an 1.16.2: Einbettung, Öffnen, Rücklinks, Umbenennen). Als Text steht der Name nur im Anzeigetext, dort mit `quietMarks`.
//
// Vorgelebt in mailstone (Anhänge, die unter ihrem alten Namen gespeichert sind, Welle 50).
import { codeSpans } from "../code-kit/critic-markup";
import { quietMarks } from "./quiet-marks";

const hex = (c: string): string => `%${c.charCodeAt(0).toString(16).toUpperCase()}`;

/** Ein Pfad als Ziel eines Markdown-Links, das Obsidian wieder zu genau diesem Pfad liest. `null`: das geht nicht (ein Doppelpunkt hieße Adresse im Netz, ein halbes Zeichen lässt sich nicht kodieren).
 *  Nicht `encodeURIComponent`: Obsidian liest mit `decodeURI`, und das nimmt dessen `%2F`, `%26` und `%23` nicht zurück. Hinter einem `&` wird der erste Buchstabe kodiert, sonst läse Markdown `&amp;` als Zeichen. */
export function linkDestination(path: string): string | null {
  if (path.includes(":")) return null;
  try {
    return encodeURI(path).replace(/[()]/g, hex).replace(/&([a-z])/gi, (_all, c: string) => `&${hex(c)}`);
  } catch {
    return null;
  }
}

/** Reiner Text in den eckigen Klammern eines Links. Ein `\|` trennt in einer Tabelle nicht und bleibt. */
const label = (text: string): string => quietMarks(text.split("\\|").map((part) => part.replace(/[\\`*_[\]<>~=$%#&^!]/g, "\\$&")).join("\\|"));

const WIKILINK = /(\\?)(!?)\[\[((?:(?!\[\[|\]\])[^\n])+)\]\]/g;

/**
 * Jeder Wikilink und jede Einbettung, deren Ziel `quietMarks` ändern würde, als Markdown-Link mit kodiertem Pfad: `![[A/Plan <% x %>.pdf]]` wird `![](A/Plan%20%3C%25%20x%20%25%3E.pdf)`. Pfad, Überschrift, Größe und Anzeigetext bleiben;
 * ohne eigenen Anzeigetext zeigt ein Link den Dateinamen. Alles andere bleibt Zeichen für Zeichen, auch ein Link in Code, und ein zweiter Durchgang ändert nichts.
 *
 * Umgeschrieben wird nur, was `isFile` als Datei kennt (gefragt wird mit dem Text vor `#` und `|`). Eine Endung belegt nichts: `[[<% … %>.md]]` ist die Vorlage einer Person, die sie noch füllt.
 * Auf Text ohne Kopf anwenden: in einer Eigenschaft schützt `quietHead` den Link.
 */
export function quietLinks(text: string, isFile: (target: string) => boolean): string {
  if (!text.includes("[[") || quietMarks(text) === text) return text;
  // Ein Backtick in einem Namen öffnet keinen Code, wenn der Link vor ihm beginnt.
  const { fenced, inline } = codeSpans(text.replace(WIKILINK, (link) => link.replaceAll("`", "'")));
  const code = [...fenced, ...inline].sort((a, b) => a[0] - b[0]);
  let c = 0;
  return text.replace(WIKILINK, (whole: string, escape: string, embed: string, inner: string, at: number) => {
    const bar = inner.indexOf("|", 1);
    const target = (bar < 0 ? inner : inner.slice(0, bar)).replace(/\\$/, "").trim();
    if (quietMarks(target) === target) return whole;
    let span = code[c];
    while (span !== undefined && span[1] <= at) span = code[++c];
    if (span !== undefined && span[0] <= at) return whole;
    // `\[[` ist Text, `\![[` ein Ausrufezeichen vor einem Link.
    if (escape !== "" && embed === "") return whole;
    const hash = target.indexOf("#"), path = (hash < 0 ? target : target.slice(0, hash)).trim(), to = linkDestination(target);
    if (to === null || !isFile(path)) return whole;
    const shown = bar < 0 ? null : inner.slice(bar + 1).trim(), embedded = embed !== "" && escape === "";
    return `${escape}${embed}[${shown !== null ? label(shown) : embedded ? "" : label(target.slice(path.lastIndexOf("/") + 1))}](${to})`;
  });
}

/** So lang ist ein Ziel höchstens, mit jedem Leerzeichen als `%20`. */
const LONGEST = 3000;

/**
 * Verschiebt jemand eine solche Datei in Obsidian und behält ihren Namen, schreibt Obsidian das Ziel neu und kodiert nur Leerzeichen, Rückstrich und Steuerzeichen (gelesen und gemessen an 1.16.2): aus `![](A/Plan%20%3C%25%20x%20%25%3E.pdf)` wird
 * `![](B/Plan%20<%%20x%20%>.pdf)`. Das liest auch Obsidian selbst nicht mehr, der Link ist tot. Hier wird jedes Ziel in genau dieser Schreibweise wieder zu dem von `linkDestination`, wenn `isFile` die Datei kennt.
 * Alles andere bleibt Zeichen für Zeichen, auch in Code. Wie `quietLinks` auf Text ohne Kopf anwenden.
 */
export function recodeLinks(text: string, isFile: (target: string) => boolean): string {
  if (!text.includes("](") || quietMarks(text) === text) return text;
  const { fenced, inline } = codeSpans(text);
  const code = [...fenced, ...inline];
  return text.replace(/\]\((\S[^ \t\n]*)/g, (whole: string, run: string, at: number) => {
    if (quietMarks(run) === run || code.some(([from, to]) => from <= at && at < to)) return whole;
    // Eine Klammer im Namen steht roh da: Das Ziel endet an der ersten, bis zu der es die Datei gibt.
    for (let end = run.indexOf(")"); end >= 0 && end <= LONGEST; end = run.indexOf(")", end + 1)) {
      const target = run.slice(0, end).replace(/%(?:20|5C|0[08BCEF]|1[\dA-F])/g, decodeURIComponent), hash = target.indexOf("#"), path = hash < 0 ? target : target.slice(0, hash);
      const to = quietMarks(path) !== path && isFile(path) ? linkDestination(target) : null;
      if (to !== null) return `](${to}${run.slice(end)}`;
    }
    return whole;
  });
}

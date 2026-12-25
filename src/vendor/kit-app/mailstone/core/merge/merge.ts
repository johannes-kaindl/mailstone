// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/merge/merge.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { parseFrontmatter, serializeFrontmatter, type FmValue } from "../../../../kit/frontmatter";
import { patchFrontmatter, type FmLiteral, type FrontmatterPatchResult } from "../../../../kit/frontmatter-patch";
import type { FmVal } from "../mirror/profile";
import { splitBody, wrapBlock } from "./fences";
import { matchesZoneHash, quietFields, zoneHash } from "../../../../kit/quiet-fields";
import { detectEol } from "../../../../code-kit/text-window";

export type MergeErrorCode = "fences-missing" | "zone-edited" | "frontmatter-unparseable";
export interface MergeInput {
  existing: string;
  derived: Record<string, FmVal>;
  managed: string[];
  block: string;
  expectedZoneHash: string | null; // null = noch kein Hash bekannt (Erstanlage via Import)
  /** Keys, die sich bei JEDEM Lauf aendern (z. B. mail_synced). Sie zaehlen fuer sich allein
   *  nicht als Aenderung: bleibt sonst alles gleich, wird gar nicht geschrieben und der alte
   *  Stempel bleibt stehen. Ohne dieses Feld waere jeder Sync-Lauf ein Schreibvorgang. */
  volatileKeys?: string[];
}
export type MergeResult =
  | { ok: true; content: string; changed: boolean; zoneHash: string }
  | { ok: false; code: MergeErrorCode };

const toFm = (v: FmVal): FmValue => (typeof v === "boolean" ? String(v) : v);

// serializeFrontmatter liefert bereits den vollstaendigen "---\n...\n---\n"-Block MIT
// Delimitern (siehe src/vendor/kit/frontmatter.ts) — hier also kein zweites Wrapping.
function fmBlock(data: Record<string, FmValue>, order: string[]): string {
  return serializeFrontmatter(data, order);
}

/** Ueberschrift der verwalteten Zone einer bestehenden Notiz (`## <Text>` als erste Zeile), oder
 *  `undefined`. Ein Re-Render nimmt sie wieder auf: Bestand wird nie in eine andere Sprache umgeschrieben. */
export function blockHeadingOf(content: string): string | undefined {
  const { block } = splitBody(content);
  const m = block === null ? null : /^## ([^\r\n]+)\r?\n/.exec(block + "\n");
  return m ? m[1]!.trim() : undefined;
}

export function newNote(
  derived: Record<string, FmVal>,
  onCreate: Record<string, FmVal>,
  block: string,
  userHead = "## Notizen\n\n",
  /** Werte, die nur beim Anlegen entstehen und am Vault-Stand haengen (Vorgang, spaeter geerbte Felder):
   *  zwischen `onCreate` und `derived`. `derived` gewinnt immer, ein verwalteter Schluessel bleibt unantastbar. */
  extra: Record<string, FmVal> = {},
): { content: string; zoneHash: string } {
  const data: Record<string, FmValue> = {};
  const order: string[] = [];
  for (const [k, v] of Object.entries({ ...onCreate, ...extra, ...derived })) {
    // Ein Wahrheitswert unter den Anlage-Werten (onCreate, taskPreset, extra) bleibt einer und wird als `true`/`false` geschrieben (E2, Kit
    // 0.100.0: `FmValue` traegt `boolean`); `toFm` machte `"true"` daraus, ein Text, und ein Bases-Filter auf die Checkbox griff nicht. Nur
    // wenn `derived` den Schluessel belegt, gilt dessen Wert und die alte Textform (verwaltete Felder tragen nie einen Wahrheitswert).
    data[k] = typeof v === "boolean" && !Object.hasOwn(derived, k) ? v : toFm(v);
    order.push(k);
  }
  // Was aus der Mail kommt (auch ueber Links und geerbte Felder), wertet kein anderes Plugin aus; ein Anlage-Wert der Person bleibt, wie sie ihn schrieb.
  const content = quietFields(`${fmBlock(data, order)}\n${userHead}${wrapBlock(block)}\n`, Object.keys({ ...extra, ...derived }));
  return { content, zoneHash: zoneHash(block) };
}

// --- Frontmatter in-place ----------------------------------------------------------
// Merge-Regel 2 (Spec § 2.2): "unbekannte Keys bleiben samt Wert und Reihenfolge; Parsing
// nach Schluessel, nie nach Position." Eine Re-Serialisierung ueber das vendorte yaml_lite
// kann das nicht halten — es kennt weder Kommentare noch verschachtelte Maps, Block-Skalare
// oder Block-Listen und wuerfe sie beim Schreiben weg. Deshalb schreibt das Kit
// (`patchFrontmatter`) den ROHTEXT zeilenweise um: nur die Zeilen der verwalteten Keys werden
// ersetzt bzw. ergaenzt, alles andere bleibt Byte fuer Byte stehen, auch alles hinter dem Block.

/** Die Notiz mit dem Ergebnis des Kits als Kopf und der Zone aus `block`: der Rumpf kommt aus dem gepatchten Text (das Kit laesst
 *  alles hinter dem Frontmatter byte-gleich), nur die Zone zwischen den Markern wird ersetzt. Das Zeilenende folgt dem Kopf, bei
 *  einer Notiz ohne Kopf dem Text: eine CRLF-Notiz bleibt CRLF. */
function assemble(patched: string, existing: string, block: string): string {
  const body = parseFrontmatter(patched).body;
  const head = patched.slice(0, patched.length - body.length);
  const { before, after } = splitBody(body);
  const eol = detectEol(head === "" ? existing : head);
  return `${head}${before}${wrapBlock(block, eol)}${after}`;
}

export function mergeNote(input: MergeInput): MergeResult {
  const set: Record<string, FmValue> = {};
  for (const k of input.managed) if (Object.hasOwn(input.derived, k)) set[k] = toFm(input.derived[k] as FmVal);
  // `create`: eine Notiz ohne Frontmatter bekommt einen Block; `protect: []`: `created` ist hier kein geschuetzter Schluessel.
  const patched = patchFrontmatter(input.existing, { set, create: true, protect: [] });
  // Rangfolge der Fehler wie bisher: ein nie geschlossener Block gewinnt gegen alles; erst danach Zone, und was das Kit sonst am
  // Frontmatter ablehnt (Block-Skalar am verwalteten Key, unlesbarer Schluessel) zuletzt. Das Kit prueft
  // Schluessel und Werte VOR dem Block und nennt dann `invalid-*`, auch bei einem nie geschlossenen Block: den fragt eine Anfrage
  // ohne Schreibauftrag allein.
  if (!patchFrontmatter(input.existing, {}).ok) return { ok: false, code: "frontmatter-unparseable" };
  const existingFm = parseFrontmatter(input.existing);
  const { block } = splitBody(existingFm.body);
  if (block === null) return { ok: false, code: "fences-missing" };
  // Mehrere Werte, durch Leerzeichen getrennt: zwei Geraete hatten verschiedene Stempel (`reloadSettings`); jeder stammt von einem Schreiben des Plugins.
  if (input.expectedZoneHash !== null && !matchesZoneHash(block, input.expectedZoneHash.split(" "))) {
    return { ok: false, code: "zone-edited" };
  }
  if (!patched.ok) return { ok: false, code: "frontmatter-unparseable" };

  const built = (head: string): string => quietFields(assemble(head, input.existing, input.block), Object.keys(set));
  const candidate = built(patched.content);
  // Vergleichsfassung: fluechtige Keys, die es schon gibt, auf ihrem BESTEHENDEN Wert
  // halten. Nur wenn sich sonst etwas unterscheidet, wird geschrieben.
  const present = new Set(existingFm.order);
  const skip = (input.volatileKeys ?? []).filter((k) => present.has(k));
  let probe = candidate;
  if (skip.length > 0) {
    const stable = { ...set };
    for (const k of skip) delete stable[k];
    const p = patchFrontmatter(input.existing, { set: stable, create: true, protect: [] });
    if (!p.ok) return { ok: false, code: "frontmatter-unparseable" };
    probe = built(p.content);
  }
  if (probe === input.existing) {
    return { ok: true, content: input.existing, changed: false, zoneHash: zoneHash(input.block) };
  }
  return { ok: true, content: candidate, changed: true, zoneHash: zoneHash(input.block) };
}

/** Die Gruende des Kits (`unparseable`, `block-scalar`, `invalid-key`, `invalid-value`, `protected`) heissen hier alle
 *  `frontmatter-unparseable`: der Aufrufer faellt auf die API zurueck bzw. ueberspringt die Notiz (`plan.ts`). `protected`
 *  ist mit `protect: []` unerreichbar. */
function fromPatch(r: FrontmatterPatchResult, existing: string, written: readonly string[]):
  | { ok: true; content: string; changed: boolean }
  | { ok: false; code: MergeErrorCode } {
  if (!r.ok) return { ok: false, code: "frontmatter-unparseable" };
  const content = quietFields(r.content, written);
  return { ok: true, content, changed: r.changed && content !== existing };
}

function toFmValues(values: Record<string, FmVal>): Record<string, FmValue> {
  const out: Record<string, FmValue> = {};
  for (const [k, v] of Object.entries(values)) out[k] = toFm(v);
  return out;
}

/**
 * Setzt EINEN Frontmatter-Key zeilenweise — der Ersatz fuer `fileManager.processFrontMatter`
 * im Zustandswechsel (`setState`). Der Unterschied ist nicht die Wirkung, sondern der Kollateral:
 * die Obsidian-API liest den Block als YAML und schreibt ihn komplett neu, wodurch die
 * Formatierung fremder Felder umgeschrieben wird (aus `to: [adresse]` wird eine Block-Liste —
 * an einem echten Postfach gemessen, M3-Nachlese 2026-08-30). Hier bleibt jede nicht betroffene
 * Zeile byte-identisch, wie im ganzen uebrigen Modul.
 *
 * Anders als `mergeFrontmatterOnly` LEGT diese Funktion den Key an, wenn er fehlt: der Zustand
 * einer gespiegelten Mail ist eine Aussage ueber die Notiz, kein Feld der Nachricht, das man
 * nicht erfinden darf — und `processFrontMatter` tat es ebenfalls.
 *
 * `frontmatter-unparseable` heisst hier: der Block schliesst nicht, der Key selbst liegt als
 * Block-Skalar vor (den koennte nur eine echte YAML-Implementierung ersetzen), oder der Key ist
 * keiner, den der Zeilenleser erkennt (etwa mit Doppelpunkt). Ein Wert mit Zeilenumbruch ist seit Kit 0.96.0 kein Grund mehr:
 * er wird als Escape in doppelten Anfuehrungszeichen geschrieben.
 * Der Aufrufer darf in diesem Fall auf die API zurueckfallen — sie kann es, um den Preis der
 * Re-Serialisierung.
 */
export function setFrontmatterField(input: { existing: string; key: string; value: FmVal }):
  | { ok: true; content: string; changed: boolean }
  | { ok: false; code: MergeErrorCode } {
  return fromPatch(patchFrontmatter(input.existing, { set: toFmValues({ [input.key]: input.value }), create: true, protect: [] }), input.existing, [input.key]);
}

/**
 * Setzt MEHRERE Frontmatter-Keys zeilenweise und LEGT fehlende an (E1, Welle 36): der Weg fuer Kommandos,
 * deren Feld im Bestand fehlen darf (Vorgang, Folgen-Markierung). Anders als `mergeFrontmatterOnly` (nur Bestehendes)
 * und wie `setFrontmatterField`; die Zone und alles andere bleibt Byte fuer Byte stehen.
 *
 * `literals` schreibt fertige YAML-Skalare unveraendert (E2): `{ k: "false" }` ergibt `k: false`, nicht `k: "false"`,
 * das `toFm` aus einem Wahrheitswert machen wuerde. Was das Kit nicht als Literal zulaesst, ist `frontmatter-unparseable`.
 * `remove` entfernt Schluessel samt Zeile; ein fehlender ist kein Fehler. Derselbe Schluessel in zwei der drei
 * Angaben ist ein Fehler, es wird nicht geraten, welcher gewinnt.
 */
export function setFrontmatterFields(input: {
  existing: string;
  values: Record<string, FmVal>;
  literals?: Record<string, string>;
  remove?: readonly string[];
}):
  | { ok: true; content: string; changed: boolean }
  | { ok: false; code: MergeErrorCode } {
  const set: Record<string, FmValue | FmLiteral> = toFmValues(input.values);
  for (const [k, literal] of Object.entries(input.literals ?? {})) {
    if (Object.hasOwn(set, k)) return { ok: false, code: "frontmatter-unparseable" };
    set[k] = { literal };
  }
  return fromPatch(patchFrontmatter(input.existing, { set, create: true, protect: [], ...(input.remove ? { remove: input.remove } : {}) }), input.existing, Object.keys(input.values));
}

/**
 * Aendert AUSSCHLIESSLICH bestehende Frontmatter-Keys und laesst den Body Byte fuer Byte
 * stehen — auch die verwaltete Zone. Fuer Kommandos, die am Inhalt der Nachricht nichts zu
 * suchen haben (mail.relink). Bewusst OHNE Zone-Hash-Pruefung: wer die Zone nicht anfasst,
 * darf an einer von Hand geaenderten Zone nicht scheitern.
 *
 * Keys, die im Frontmatter nicht vorkommen, werden ignoriert statt angelegt: ein Kommando,
 * das `in_reply_to` setzt, soll es dort, wo es die Mail nie gab, auch nicht erfinden.
 *
 * Ein Key, den der Zeilenleser nicht erkennt,
 * heisst `frontmatter-unparseable`, auch wenn der Key im Frontmatter gar nicht vorkommt: das Kit prueft
 * vor dem Lesen. Der Relink fuehrt die Notiz dann als uebersprungen.
 */
export function mergeFrontmatterOnly(input: { existing: string; values: Record<string, FmVal> }):
  | { ok: true; content: string; changed: boolean }
  | { ok: false; code: MergeErrorCode } {
  return fromPatch(patchFrontmatter(input.existing, { set: toFmValues(input.values), onlyExisting: true, protect: [] }), input.existing, Object.keys(input.values));
}

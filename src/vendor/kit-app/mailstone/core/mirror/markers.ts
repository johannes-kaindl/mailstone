// vendored from obsidian-kit@0.136.0, src/apps/mailstone/core/mirror/markers.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Was der Server an nutzergesetzten Metadaten einer Mail fuehrt (IMAP-Flags und Keywords) als Frontmatter. Nur gelesen:
// Mailstone sendet nie `STORE`. Geschrieben wird sparsam: ein Feld entsteht erst, wenn es etwas zu sagen hat, und bleibt
// danach stehen (ein entfernter Stern wird zu `false`).
import type { FmVal, MailProfile } from "./profile";
import { isPseudonymizing } from "./profile";

export interface Markers { flagged: boolean; answered: boolean; keywords: string[] }
/** Keyword (klein geschrieben) -> Name im Frontmatter; `""` blendet das Keyword aus. */
export type KeywordNames = Record<string, string>;
/** Die aktuellen Werte der drei Felder einer Notiz, unbesehen aus dem Frontmatter. */
export interface MarkerValues { flagged: unknown; answered: unknown; keywords: unknown }

export const MARKER_FIELDS = { flagged: "mail_flagged", answered: "mail_answered", keywords: "mail_keywords" } as const;

/** Die Standard-Schlagwoerter von Thunderbird, `$Forwarded` und die Spam-Merker, die kein Mensch gesetzt hat. */
export const DEFAULT_KEYWORD_NAMES: Readonly<KeywordNames> = {
  $label1: "Important", $label2: "Work", $label3: "Personal", $label4: "To Do", $label5: "Later",
  $forwarded: "Forwarded", junk: "", nonjunk: "", $junk: "", $notjunk: "", notjunk: "", $mdnsent: "",
};

/** Die Einstellung „Namen der Schlagwoerter“: je Zeile `keyword = Name`. Zeilen ohne `=` oder ohne Keyword zaehlen nicht. */
export function keywordNamesOf(setting: string, defaults: Readonly<KeywordNames> = DEFAULT_KEYWORD_NAMES): KeywordNames {
  const out: KeywordNames = { ...defaults };
  for (const line of setting.split("\n")) {
    const at = line.indexOf("=");
    const key = line.slice(0, Math.max(at, 0)).trim().toLowerCase();
    if (key !== "") out[key] = line.slice(at + 1).trim();
  }
  return out;
}

export function markersFrom(flags: Iterable<string>, names: Readonly<KeywordNames>): Markers {
  let flagged = false;
  let answered = false;
  const keywords = new Set<string>();
  for (const flag of flags) {
    const key = flag.toLowerCase();
    if (key === "\\flagged") flagged = true;
    else if (key === "\\answered") answered = true;
    else if (!flag.startsWith("\\")) {
      const name = Object.prototype.hasOwnProperty.call(names, key) ? names[key]! : flag;
      if (name !== "") keywords.add(name);
    }
  }
  return { flagged, answered, keywords: [...keywords].sort((a, b) => a.localeCompare(b)) };
}

const same = (a: unknown, b: FmVal): boolean =>
  Array.isArray(b) ? Array.isArray(a) && a.length === b.length && a.every((v, i) => v === b[i]) : a === b;

/** Die zu schreibenden Felder. `current` ist der Stand der Notiz, `null` bei einer neuen. Bei Pseudonymisierung bleiben die
 *  Schlagwoerter weg (freier Text, der Namen tragen kann). */
export function markerPatch(profile: Pick<MailProfile, "pseudonymize">, markers: Markers, current: MarkerValues | null): Record<string, FmVal> {
  const out: Record<string, FmVal> = {};
  const put = (field: keyof Markers, value: boolean | string[]): void => {
    const old = current?.[field];
    const empty = Array.isArray(value) ? value.length === 0 : !value;
    if (old === undefined || old === null ? !empty : !same(old, value)) out[MARKER_FIELDS[field]] = value;
  };
  put("flagged", markers.flagged);
  put("answered", markers.answered);
  if (!isPseudonymizing(profile)) put("keywords", markers.keywords);
  return out;
}

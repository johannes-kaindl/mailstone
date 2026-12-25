// vendored from obsidian-kit@0.171.1, src/pure/caller-grants.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Dauerhaft gemerkte Erlaubnisse „Plugin X darf das“ (Welle 48, D25). Vorlage: mailstone `core/api/trust.ts` und `repairTrustedSenders`.
// Alles fällt zur Seite „Nein“: kaputter Speicher, unbrauchbare ID, unbekannter Aufrufer, werfende Prüfung.
// **Die Aufrufer-ID ist eine Selbstauskunft.** Obsidian kennt keinen Aufrufer-Kontext; ein Plugin kann jede ID nennen, auch die eines erlaubten. Die Liste schützt vor Versehen
// und macht sichtbar, sie authentifiziert nicht. Deshalb ist `isKnownCaller` Pflicht: eine Erlaubnis gilt nur für eine ID, hinter der gerade ein Plugin steht (Kit: `isPluginEnabled`).
import { isValidPluginId } from "./plugin-id";

/** Ein Eintrag der Liste: die Plugin-ID und, was der Aufrufer sonst zur Erlaubnis merkt (etwa die Identität, unter der sie gilt). */
export interface CallerGrant { pluginId: string }

/** Die Erlaubnis für `callerId`, sonst `null` („fragen“). Vergleich mit `===` (Frage nach der Identität, s. `samePluginId`). */
export function findGrant<T extends CallerGrant>(grants: readonly T[], callerId: string, isKnownCaller: (id: string) => boolean): T | null {
  if (!Array.isArray(grants) || !isValidPluginId(callerId)) return null;
  try {
    if (!isKnownCaller(callerId)) return null;
  } catch {
    return null;
  }
  const list: readonly T[] = grants;
  return list.find((g) => (g as CallerGrant | null)?.pluginId === callerId) ?? null;
}

/** Nimmt eine Erlaubnis auf und ERSETZT alle desselben Plugins (ein Widerruf muss alles entfernen). Eine unbrauchbare ID wird nicht gespeichert. Neue Liste, die Eingabe bleibt. */
export function rememberGrant<T extends CallerGrant>(grants: readonly T[], grant: T): T[] {
  if (!isValidPluginId(grant.pluginId)) return [...grants];
  return [...forgetGrant(grants, grant.pluginId), grant];
}

/** Widerruf: entfernt jeden Eintrag des Plugins. Neue Liste, die Eingabe bleibt. */
export function forgetGrant<T extends CallerGrant>(grants: readonly T[], pluginId: string): T[] {
  return grants.filter((g) => g.pluginId !== pluginId);
}

/** Die Liste aus `data.json` lesen; wirft nie. `parse` prüft einen Eintrag und liefert ihn neu gebaut oder `null`. Je Plugin zählt der erste gültige Eintrag. */
export function repairGrants<T extends CallerGrant>(raw: unknown, parse: (entry: Record<string, unknown>) => T | null): T[] {
  if (!Array.isArray(raw)) return [];
  const out: T[] = [];
  const seen = new Set<string>();
  for (const entry of raw as unknown[]) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const grant = parse(entry as Record<string, unknown>);
    if (grant === null || !isValidPluginId(grant.pluginId) || seen.has(grant.pluginId)) continue;
    seen.add(grant.pluginId);
    out.push(grant);
  }
  return out;
}

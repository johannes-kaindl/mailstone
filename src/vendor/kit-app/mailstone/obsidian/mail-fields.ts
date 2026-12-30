// vendored from obsidian-kit@0.172.0, src/apps/mailstone/obsidian/mail-fields.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Die Felder einer Notiz aus dem Metadata-Cache, wie sie aus der Mail kamen.
import type { App, TFile } from "obsidian";
import { unquietValue } from "../../../kit/quiet-marks";

/** Ohne das unsichtbare Zeichen, das `quietHead` in manche Werte setzt: die Kennung findet sonst ihre Mail nicht wieder, und eine Antwort truege es im Betreff. `undefined`: kein Kopf, oder der Cache kennt die Datei noch nicht. */
export function mailFields(app: App, file: TFile): Record<string, unknown> | undefined {
  const fields = app.metadataCache.getFileCache(file)?.frontmatter;
  return fields === undefined ? undefined : Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, unquietValue(value)]));
}

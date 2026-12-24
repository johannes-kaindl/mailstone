// vendored from obsidian-kit@0.164.6, src/apps/mailstone/obsidian/command-i18n.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Titel, Beschreibung und Plan-Satz uebersetzt Kit `pure/command-i18n`; hier nur, was Mailstone dazu hat.
import { tOr } from "../../../code-kit/i18n";
import type { ContextErrorCode } from "../core/commands/types";

export { tr, trDescription, trPlan, trTitle } from "../../../kit/command-i18n";

/** Feldname fuer die Diff-Tabelle. Frontmatter-Keys (`subject`, `to`) bleiben, wie sie in
 *  der Notiz stehen — sie sind der Sache nach schon der richtige Name. Nur die wenigen
 *  eigenen Bezeichner (`attachment`) haben einen Eintrag und werden uebersetzt. */
export function fieldLabel(name: string): string {
  return tOr(`plan.field.${name}`, name);
}

/** Der i18n-Schluessel eines Fehlers: ein Kommando-Code liegt unter `error.command.*`, ein
 *  Netzfehler des Originalabrufs ist schon der volle Schluessel (`error.sync.auth`). */
export function errorKey(code: ContextErrorCode): string {
  return code.startsWith("error.") ? code : `error.command.${code}`;
}

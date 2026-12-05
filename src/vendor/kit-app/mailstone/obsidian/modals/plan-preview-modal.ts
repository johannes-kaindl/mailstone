// vendored from obsidian-kit@0.130.0, src/apps/mailstone/obsidian/modals/plan-preview-modal.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { App } from "obsidian";
import { t } from "../../../../code-kit/i18n";
import type { MailCommandPlan } from "../../core/commands/types";
import { fieldLabel, trPlan } from "../command-i18n";
import { previewFieldDiff } from "../../../../kit-obsidian/field-diff-modal";

/** Zeilen der Vorschau-Tabelle; "—" statt undefined, damit die Spalte nicht leer wirkt.
 *  Pure, ohne DOM testbar. */
export function diffRows(plan: MailCommandPlan): { field: string; before: string; after: string }[] {
  return plan.diff.map((d) => ({
    field: fieldLabel(d.field),
    before: d.before ?? "—",
    // Der Grund einer uebersprungenen .eml (mail.removeEml) ist ein Code des Kerns, kein Text.
    after: d.field === "skipped" && d.after !== undefined ? t(`plan.skipReason.${d.after}`) : d.after ?? "—",
  }));
}

/** Zeigt einen Plan als Feld-Diff (Kit `obsidian/field-diff-modal`), bevor er ausgefuehrt wird. `true`, wenn der Nutzer ausfuehren will. */
export async function previewMailPlan(app: App, plan: MailCommandPlan): Promise<boolean> {
  const result = await previewFieldDiff(app, {
    title: t("plan.heading"),
    summary: trPlan(plan),
    rows: diffRows(plan),
    texts: { field: t("plan.col.field"), before: t("plan.col.before"), after: t("plan.col.after"), confirm: t("plan.execute"), cancel: t("plan.cancel") },
  });
  return result === "confirmed";
}

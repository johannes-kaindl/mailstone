// vendored from obsidian-kit@0.127.1, src/apps/mailstone/obsidian/modals/import-preview-modal.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Die Vorschau vor dem `.eml`-Import: eine Plan-Karte (Kit `plan-card`) mit Neu, Aktualisiert, Uebersprungen (mit Grund), Zurueckgestellt und
// Unlesbar, darunter Abbrechen und Importieren nach der Confirm-Grammatik (UI-STANDARD § 2). Sie zeigt nur den Plan; geschrieben wird erst
// nach dem Bestaetigen (`obsidian/import-eml.ts`).
import { ButtonComponent, Modal, type App } from "obsidian";
import { t } from "../../../../code-kit/i18n";
import { renderPlanCard, type PlanCardGroup, type PlanCardModel, type PlanCardRow } from "../../../../kit-obsidian/plan-card";
import type { NotePlan } from "../../core/mirror/plan";
import { writeCount, type ImportPlan, type ImportPlanItem } from "../import-eml";
import { noMailText } from "../transform-text";
import { IMPORT_RUNS_KEPT } from "../import-runs";

/** Bis so viele Zeilen steht eine Gruppe offen: bei einem grossen Import bleibt die Karte so auf einen Blick lesbar. */
const OPEN_UP_TO = 20;

const fromSource = (item: ImportPlanItem): string => t("import.preview.from", item.source);
const rowOf = (item: ImportPlanItem, i: number, note: string): PlanCardRow => ({ key: `${item.plan.path}#${String(i)}`, label: item.plan.path, note });

function group(id: string, labelKey: string, rows: PlanCardRow[], over: Partial<PlanCardGroup> = {}): PlanCardGroup[] {
  return rows.length === 0 ? [] : [{ id, label: t(labelKey, rows.length), open: rows.length <= OPEN_UP_TO, rows, ...over }];
}

const skipReason = (p: NotePlan): string => (p.kind === "skip" ? t(`import.reason.${p.reason}`) : "");

/** Das Modell der Plan-Karte; ohne DOM pruefbar. `undoName`: der Name des Befehls, der den Import zuruecknimmt. */
export function importPreviewModel(plan: ImportPlan, undoName: string): PlanCardModel {
  const of = (kind: NotePlan["kind"]): ImportPlanItem[] => plan.items.filter((i) => i.plan.kind === kind);
  const skipped = of("skip").filter((i) => i.plan.kind === "skip" && i.plan.reason !== "unchanged");
  const unchanged = of("skip").length - skipped.length;
  const writes = writeCount(plan);
  return {
    heading: t("import.preview.heading", plan.folder),
    ...(writes === 0 ? { reasons: [t("import.preview.nothing")] } : { notes: [t("import.preview.undoNote", undoName, IMPORT_RUNS_KEPT)] }),
    unchanged: { count: unchanged, text: (n) => t("import.preview.unchanged", n) },
    groups: [
      ...group("create", "import.preview.create", of("create").map((it, i) => rowOf(it, i, fromSource(it)))),
      ...group("update", "import.preview.update", of("update").map((it, i) => rowOf(it, i, fromSource(it)))),
      ...group("skip", "import.preview.skip", skipped.map((it, i) => rowOf(it, i, skipReason(it.plan)))),
      ...group("held", "import.preview.held", plan.held.map((h, i) => ({ key: `held#${String(i)}`, label: h.path, note: noMailText(h) })), { separate: true }),
      ...group("errors", "import.preview.errors", plan.errors.map((e, i) => ({ key: `error#${String(i)}`, label: e.path, note: e.message })), { separate: true, open: true }),
    ],
  };
}

/** Zeigt den Plan; `confirm()` liefert true nur, wenn der Mensch „Importieren“ waehlt. Gibt es nichts zu schreiben, gibt es nur „Schliessen“. */
export class ImportPreviewModal extends Modal {
  private settled = false;
  private resolveFn: (v: boolean) => void = () => undefined;

  constructor(app: App, private readonly plan: ImportPlan, private readonly undoName: string) {
    super(app);
  }

  confirm(): Promise<boolean> {
    return new Promise((resolve) => {
      this.resolveFn = resolve;
      this.open();
    });
  }

  onOpen(): void {
    this.titleEl.setText(t("import.preview.title"));
    this.contentEl.addClass("mailstone-import-preview");
    renderPlanCard(this.contentEl.createDiv({ cls: "mailstone-import-body" }), importPreviewModel(this.plan, this.undoName), { moreText: (n) => t("import.preview.more", n) });
    const btns = this.contentEl.createDiv({ cls: "modal-button-container" });
    if (writeCount(this.plan) === 0) {
      new ButtonComponent(btns).setButtonText(t("import.close")).onClick(() => { this.close(); });
      return;
    }
    new ButtonComponent(btns).setButtonText(t("import.cancel")).onClick(() => { this.close(); });
    new ButtonComponent(btns).setButtonText(t("import.confirm")).setCta().onClick(() => { this.settle(true); this.close(); });
  }

  onClose(): void {
    this.contentEl.empty();
    this.settle(false);
  }

  private settle(v: boolean): void {
    if (this.settled) return;
    this.settled = true;
    this.resolveFn(v);
  }
}

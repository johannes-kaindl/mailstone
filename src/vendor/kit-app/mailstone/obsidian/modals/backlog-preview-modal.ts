// vendored from obsidian-kit@0.149.0, src/apps/mailstone/obsidian/modals/backlog-preview-modal.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Die Vorschau vor dem Pseudonymisieren des Bestands: eine Plan-Karte (Kit `plan-card`) mit „wird pseudonymisiert“, „braucht Pruefung“, „Original wird
// vom Server geholt“, den Notizen ohne Pruefsumme, Uebersprungenem je Grund und Fehlern, darueber was der Lauf NICHT anfasst; darunter Abbrechen und Pseudonymisieren nach der Confirm-Grammatik (UI-STANDARD § 2).
import { ButtonComponent, Modal, type App } from "obsidian";
import { t } from "../../../../code-kit/i18n";
import { renderPlanCard, type PlanCardGroup, type PlanCardModel, type PlanCardRow } from "../../../../kit-obsidian/plan-card";
import type { BacklogSkip, BacklogTally } from "../pseudonymize-backlog";

/** Bis so viele Zeilen steht eine Gruppe offen. */
const OPEN_UP_TO = 20;
const SKIPS: readonly BacklogSkip[] = ["zone-edited", "fences-missing", "frontmatter-unparseable", "no-original", "server-failed", "content-changed"];

export interface BacklogPreviewNames {
  /** Der Befehl, der gespeicherte .eml entfernt. */
  removeEml: string;
  /** Der Befehl, der den Lauf zuruecknimmt. */
  undo: string;
  /** Der Befehl, der die Klartext-Sicherungen loescht. */
  discard: string;
  /** Wo die Sicherungen liegen (Pfad im Vault). */
  folder: string;
}

const rows = (paths: readonly string[]): PlanCardRow[] => paths.map((p) => ({ key: p, label: p }));

function group(id: string, labelKey: string, list: PlanCardRow[], over: Partial<PlanCardGroup> = {}): PlanCardGroup[] {
  return list.length === 0 ? [] : [{ id, label: t(labelKey, list.length), open: list.length <= OPEN_UP_TO, rows: list, ...over }];
}

/** Ob die Vorschau etwas anzubieten hat. */
export const backlogHasWork = (p: BacklogTally): boolean => p.changed.length + p.waiting.length + p.server.length > 0;

/** Das Modell der Plan-Karte; ohne DOM pruefbar. */
export function backlogPreviewModel(p: BacklogTally, names: BacklogPreviewNames): PlanCardModel {
  const notes = [
    ...(p.emlFiles > 0 ? [t("backlog.preview.eml", p.emlFiles, names.removeEml)] : []),
    ...(backlogHasWork(p) ? [t("backlog.preview.scope"), t("backlog.preview.undo", names.folder, names.undo, names.discard)] : []),
  ];
  return {
    heading: t("backlog.preview.heading", p.total),
    ...(backlogHasWork(p) ? {} : { reasons: [t("backlog.preview.nothing")] }),
    notes,
    unchanged: { count: p.unchanged.length, text: (n) => t("backlog.preview.unchanged", n) },
    groups: [
      ...group("change", "backlog.preview.change", rows(p.changed)),
      ...group("waiting", "backlog.preview.waiting", rows(p.waiting)),
      ...group("server", "backlog.preview.server", rows(p.server), { hint: t("backlog.preview.serverHint") }),
      // Eigene Schluessel: dieselben Notizen stehen auch in einer der Gruppen darueber.
      ...group("unchecked", "backlog.preview.unchecked", p.unchecked.map((path) => ({ key: `unchecked:${path}`, label: path })), { open: false }),
      ...SKIPS.flatMap((reason) => group(`skip-${reason}`, `backlog.preview.skip.${reason}`, rows(p.skipped.filter((s) => s.reason === reason).map((s) => s.path)), { separate: true, open: false })),
      ...group("errors", "backlog.preview.errors", p.errors.map((e) => ({ key: `error:${e.path}`, label: e.path, note: t(`backlog.error.${e.reason}`) })), { separate: true, open: true }),
    ],
  };
}

/** `confirm()` liefert true nur bei „Pseudonymisieren“. Gibt es nichts zu tun, gibt es nur „Schliessen“. */
export class BacklogPreviewModal extends Modal {
  private settled = false;
  private resolveFn: (v: boolean) => void = () => undefined;

  constructor(app: App, private readonly preview: BacklogTally, private readonly names: BacklogPreviewNames) {
    super(app);
  }

  confirm(): Promise<boolean> {
    return new Promise((resolve) => {
      this.resolveFn = resolve;
      this.open();
    });
  }

  onOpen(): void {
    this.titleEl.setText(t("backlog.preview.title"));
    this.contentEl.addClass("mailstone-import-preview");
    renderPlanCard(this.contentEl.createDiv({ cls: "mailstone-import-body" }), backlogPreviewModel(this.preview, this.names), { moreText: (n) => t("import.preview.more", n) });
    const btns = this.contentEl.createDiv({ cls: "modal-button-container" });
    if (!backlogHasWork(this.preview)) {
      new ButtonComponent(btns).setButtonText(t("import.close")).onClick(() => { this.close(); });
      return;
    }
    new ButtonComponent(btns).setButtonText(t("form.cancel")).onClick(() => { this.close(); });
    new ButtonComponent(btns).setButtonText(t("backlog.preview.confirm")).setCta().onClick(() => { this.settle(true); this.close(); });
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

// vendored from obsidian-kit@0.169.0, src/obsidian/consent-modal.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Die Frage „Darf Plugin X das?“ mit Frist (Welle 48, D25). Vorlage: mailstone `send-consent-modal.ts`; Texte, Zeilen, Vorschau und Auswahl kommen vom Aufrufer.
// Fail-closed: nur ein Klick auf „einmal“ oder „immer“ innerhalb der Frist erlaubt. Frist, Esc, Schließen, Abbruch-Signal und jeder Fehler sind ein Nein.
// Das Merken selbst gehört dem Aufrufer (`pure/caller-grants`): hier wird nur gefragt.
import { App, ButtonComponent, DropdownComponent, Modal } from "obsidian";
import { withTimeout, type TimeoutTimers } from "../code-kit/timeout";
import { applyDestructive } from "./confirm";

export type ConsentOutcome =
  /** `choiceId` ist eine der angebotenen Optionen, ohne Auswahl `""`. `remember` = „immer erlauben“. */
  | { kind: "granted"; choiceId: string; remember: boolean }
  | { kind: "declined" }
  | { kind: "timeout" }
  /** Der Dialog konnte nicht gefragt werden (Fehler). Ein Nein, aber keines des Nutzers. */
  | { kind: "failed" };

/** Bidi- und unsichtbare Zeichen als `⟨U+XXXX⟩`: über diese Frage wird entschieden, also darf nichts umdrehen oder verschwinden. Ein ZWJ zwischen zwei
 *  Piktogrammen (Emoji-Familie) bleibt. */
const HIDDEN = /(\p{Extended_Pictographic}\uFE0F?)\u200D(?=\p{Extended_Pictographic})|[\p{Cf}\p{Zl}\p{Zp}\u115F\u1160\u2800\u3164\uFFA0]/gu;
const reveal = (text: string): string => text.replace(HIDDEN, (m, pictograph: string | undefined) => (pictograph !== undefined ? m : `⟨U+${(m.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`));

/** In die `styles.css` des Konsumenten kopieren: sonst laufen lange Adressen aus dem Dialog. */
export const CONSENT_MODAL_CSS = `
.okit-consent p, .okit-consent pre { overflow-wrap: anywhere; }
.okit-consent pre { white-space: pre-wrap; }
`;

export interface ConsentOptions {
  title: string;
  /** Absätze in dieser Reihenfolge; `warning` bekommt Obsidians `mod-warning`. */
  lines: readonly { text: string; cls?: string; warning?: boolean;
    /** Fremde Werte hinter `text`, jeder für sich isoliert (`<bdi>`), mit `, ` getrennt. */
    values?: readonly string[] }[];
  /** Vollständiger Inhalt, über den entschieden wird (`<pre>`). */
  preview?: { text: string; cls?: string };
  /** Auswahl, unter der erlaubt wird (etwa die Absender-Identität). Eine leere Liste ist ein Fehler (`failed`). */
  choice?: { label: string; options: readonly { id: string; label: string }[]; preselectId?: string; cls?: string };
  /** Ohne `remember` gibt es den Knopf „immer erlauben“ nicht. */
  labels: { cancel: string; once: string; remember?: string };
  /** Frist in Millisekunden, Pflicht und ohne Vorgabe: der Wert gehört zum Vertrag des Aufrufers. */
  timeoutMs: number;
  /** Abbruch (Entladen): schließt den Dialog als `declined`; ein schon abgebrochenes Signal öffnet keinen. */
  signal?: AbortSignal;
}

/** Offene Dialoge dieses Bundles. Ein Modal hängt an keinem Plugin-Lifecycle; `onunload` schließt sie hierüber. */
const openModals = new Set<{ close: () => void }>();

/** Schließt jeden offenen Zustimmungs-Dialog; sein Ergebnis ist `declined`. */
export function closeOpenConsents(): void {
  for (const m of [...openModals]) m.close();
}

class ConsentModal extends Modal {
  private done: ((o: ConsentOutcome) => void) | null = null;
  private chosen = "";
  private deadline = 0;
  private readonly abort = (): void => { this.finish({ kind: "declined" }); };

  constructor(app: App, private readonly opts: ConsentOptions) {
    super(app);
  }

  ask(): Promise<ConsentOutcome> {
    return new Promise((resolve) => {
      this.done = resolve;
      this.deadline = Date.now() + this.opts.timeoutMs;
      this.open();
    });
  }

  /** `done` vor `close()` nullen: `close()` löst `onClose()` aus, das wieder hier landet. */
  private finish(outcome: ConsentOutcome): void {
    const done = this.done;
    if (!done) return;
    this.done = null;
    this.opts.signal?.removeEventListener("abort", this.abort);
    this.close();
    done(outcome);
  }

  /** Gedrosselte Timer (Fenster im Hintergrund) dürfen die Frist nicht verlängern: ein Klick danach zählt als abgelaufen. */
  private grant(remember: boolean): void {
    if (!(Date.now() < this.deadline)) { this.finish({ kind: "timeout" }); return; }
    this.finish({ kind: "granted", choiceId: this.chosen, remember });
  }

  onOpen(): void {
    const { contentEl, opts } = this;
    contentEl.addClass("okit-consent");
    this.modalEl.addClass("okit-titled-modal");
    this.titleEl.setText(reveal(opts.title));
    for (const line of opts.lines) {
      const cls = [line.cls, line.warning ? "mod-warning" : undefined].filter((c): c is string => !!c);
      const p = contentEl.createEl("p", { text: reveal(line.text), ...(cls.length ? { cls: cls.join(" ") } : {}) });
      line.values?.forEach((value, i) => {
        p.createSpan({ text: i === 0 ? " " : ", " });
        p.createEl("bdi", { text: reveal(value) });
      });
    }
    const choice = opts.choice;
    if (choice) {
      const ids = choice.options.map((o) => o.id);
      this.chosen = choice.preselectId !== undefined && ids.includes(choice.preselectId) ? choice.preselectId : (ids[0] ?? "");
      const row = contentEl.createDiv(choice.cls ? { cls: choice.cls } : undefined);
      row.createSpan({ text: choice.label });
      const dropdown = new DropdownComponent(row);
      for (const o of choice.options) dropdown.addOption(o.id, o.label);
      dropdown.setValue(this.chosen);
      dropdown.onChange((v) => { if (ids.includes(v)) this.chosen = v; });
    }
    if (opts.preview) contentEl.createEl("pre", { text: reveal(opts.preview.text), ...(opts.preview.cls ? { cls: opts.preview.cls } : {}) });

    // Farben folgen der Tragweite: rot trägt nur die dauerhafte Freigabe, Abbrechen ist folgenlos.
    const buttons = contentEl.createDiv({ cls: "modal-button-container" });
    new ButtonComponent(buttons).setButtonText(opts.labels.cancel).onClick(() => { this.finish({ kind: "declined" }); });
    new ButtonComponent(buttons).setButtonText(opts.labels.once).setCta().onClick(() => { this.grant(false); });
    if (opts.labels.remember !== undefined) {
      applyDestructive(new ButtonComponent(buttons).setButtonText(opts.labels.remember).onClick(() => { this.grant(true); }));
    }
    opts.signal?.addEventListener("abort", this.abort);
  }

  onClose(): void {
    this.contentEl.empty();
    this.finish({ kind: "declined" });
  }
}

/** Fragt und wartet höchstens `timeoutMs`. Wirft nie. `timers` ist in Plugins `window`. */
export async function askConsent(app: App, opts: ConsentOptions, timers: TimeoutTimers): Promise<ConsentOutcome> {
  if (opts.signal?.aborted === true) return { kind: "declined" };
  if (opts.choice && opts.choice.options.length === 0) return { kind: "failed" };
  let modal: ConsentModal | null = null;
  try {
    modal = new ConsentModal(app, opts);
    openModals.add(modal);
    const r = await withTimeout(modal.ask(), opts.timeoutMs, timers);
    if (!r.timedOut) return r.value;
    modal.close();
    return { kind: "timeout" };
  } catch {
    try { modal?.close(); } catch { /* der Dialog ist schon kaputt */ }
    return { kind: "failed" };
  } finally {
    if (modal) openModals.delete(modal);
  }
}

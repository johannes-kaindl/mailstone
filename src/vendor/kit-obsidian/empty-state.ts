// vendored from obsidian-kit@0.178.0, src/obsidian/empty-state.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Der Leerzustand nach UI-STANDARD §8: Klasse `<präfix>-empty`, ein kurzer Text, optional genau ein `mod-cta` als nächster Schritt. Ein Absatz
 *  „Konfiguriere …“ ohne Knopf lässt den Nutzer stehen. Das CSS zur Klasse bleibt beim Plugin.
 *
 *  Träger: finance-ledger `obsidian/views/emptyState.ts` (Vorlage, samt „Nicht eingerichtet“ mit Knopf auf die Einstellungen), handgebaut u. a.
 *  epub-exporter `obsidian/sidebar-render.ts`. Das Klassenpräfix je Plugin ist Parameter. */
import { Notice, type App } from "obsidian";
import { openPluginSettings } from "./plugin-settings";

export interface EmptyStateStrings {
  openSettings: string;
  settingsUnavailable: string;
}

export const EMPTY_STATE_STRINGS_EN: EmptyStateStrings = {
  openSettings: "Open settings",
  settingsUnavailable: "Open the settings of the plugin under Settings → Community plugins.",
};

export const EMPTY_STATE_STRINGS_DE: EmptyStateStrings = {
  openSettings: "Einstellungen öffnen",
  settingsUnavailable: "Die Einstellungen des Plugins stehen unter Einstellungen → Externe Erweiterungen.",
};

export interface EmptyStateOptions {
  /** Ergibt die Klasse `<classPrefix>-empty`. */
  classPrefix: string;
  text: string;
  action?: { label: string; onClick: () => void };
}

export function renderEmptyState(parent: HTMLElement, options: EmptyStateOptions): HTMLElement {
  const box = parent.createDiv({ cls: `${options.classPrefix}-empty` });
  box.createEl("p", { text: options.text });
  const action = options.action;
  if (action) {
    const button = box.createEl("button", { text: action.label, cls: "mod-cta" });
    button.onclick = action.onClick;
  }
  return box;
}

/** Der Leerzustand „nicht eingerichtet“: Hinweis plus Knopf auf den Einstellungs-Tab von `pluginId`. */
export function renderNotConfigured(
  parent: HTMLElement,
  app: App,
  options: { classPrefix: string; text: string; pluginId: string; lang?: "en" | "de"; strings?: Partial<EmptyStateStrings> },
): HTMLElement {
  const strings = { ...(options.lang === "de" ? EMPTY_STATE_STRINGS_DE : EMPTY_STATE_STRINGS_EN), ...options.strings };
  return renderEmptyState(parent, {
    classPrefix: options.classPrefix,
    text: options.text,
    action: { label: strings.openSettings, onClick: () => { if (!openPluginSettings(app, options.pluginId)) new Notice(strings.settingsUnavailable); } },
  });
}

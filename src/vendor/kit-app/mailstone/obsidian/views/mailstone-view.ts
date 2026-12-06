// vendored from obsidian-kit@0.136.0, src/apps/mailstone/obsidian/views/mailstone-view.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { ItemView, Platform, type App, type WorkspaceLeaf } from "obsidian";
import { t } from "../../../../code-kit/i18n";
import { buildHubInto, type HubController } from "../../../../kit-obsidian/hub";
import { CockpitPanel, type CockpitHost } from "./cockpit-panel";
import { InboxPanel, type InboxHost } from "./inbox-panel";
import { openSidebarView } from "../../../../kit-obsidian/sidebar-view";

/** Der EINE registerView-Type dieses Plugins (UI-STANDARD §1). Cockpit und Posteingang sind
 *  zwei Tabs EINER View, kein zweiter Type — beide Panels erfuellen den HubPanel-Vertrag und
 *  bleiben nach dem Mount durchgaengig im DOM, der Tab-Wechsel blendet nur um. */
export const VIEW_TYPE_MAILSTONE = "mailstone-cockpit";

export class MailstoneView extends ItemView {
  private hub: HubController<"cockpit" | "inbox"> | null = null;

  constructor(
    leaf: WorkspaceLeaf,
    private readonly host: CockpitHost,
    private readonly inboxHost: InboxHost,
  ) {
    super(leaf);
  }

  getViewType(): string { return VIEW_TYPE_MAILSTONE; }
  getDisplayText(): string { return t("view.title"); }
  getIcon(): string { return "mail"; }

  onOpen(): Promise<void> {
    const cockpit = new CockpitPanel(this.host);
    // Der Posteingang liest live und unsynchronisiert aus der Mailbox — dieselbe Socket-Schicht
    // wie Sync/Versand, die auf Mobile nicht laedt (Welle 7). Ohne sie bliebe der Tab da und
    // jeder Versuch schiege als "Verbindungsfehler" fehl, was auf Mobile irrefuehrend waere.
    const panels = Platform.isMobile ? [cockpit] : [cockpit, new InboxPanel(this.inboxHost)];
    // Zwei Tabs, also traegt die Leiste jetzt eine Wahl — der Grund, aus dem sie beim
    // einzelnen Panel bewusst fehlte.
    this.hub = buildHubInto(this.contentEl, panels, "cockpit");
    return Promise.resolve();
  }

  onClose(): Promise<void> {
    this.hub?.destroy();
    this.hub = null;
    this.contentEl.empty();
    // Regression-Fix (I2-Re-Review): der Inbox-Host haengt sich fuer seine gesamte Lebensdauer
    // an einen plugin-lebenslangen Emitter (`syncEvents`). `hub.destroy()` raeumt nur die
    // Panels ab, nicht den Host dahinter — ohne diesen Aufruf ueberlebt der Listener das
    // Schliessen der Ansicht und kann bei jedem kuenftigen Sync erneut laden().
    this.inboxHost.destroy();
    return Promise.resolve();
  }
}

/** Oeffnet die View und macht sie SICHTBAR: Kit `openSidebarView` (Divergenz Welle 39) findet ein vorhandenes Blatt oder legt eins in der
 *  rechten Seitenleiste an und ruft immer `revealLeaf` (ohne entsteht die View bei eingeklappter Seitenleiste mit 0x0 Pixeln, REGISTRY §UI).
 *  Neu gegenueber der eigenen Fassung: liefert Obsidian kein Seitenleisten-Blatt, oeffnet sie als Tab statt gar nicht. */
export async function activateMailstoneView(app: App): Promise<void> {
  await openSidebarView(app.workspace, VIEW_TYPE_MAILSTONE);
}

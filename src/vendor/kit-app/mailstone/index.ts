// vendored from obsidian-kit@0.172.0, src/apps/mailstone/index.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Mailstone als App im Kit: Mail als Vault-Notiz (IMAP-Allowlist-Ordner, Sync, Posteingang, Kommandos, SMTP-Versand, Plugin-API v1, CLI-Aktionen).
 *  Das Plugin im Repo trägt nur Manifest, `main.ts` (Klasse `extends Plugin`, ruft `mountMailstone`) und `styles.css` (erzeugt aus `MAILSTONE_CSS` und den Kit-Konstanten).
 *  Netzwerkfunktionen laufen nur am Desktop: `tls`/`net` kommen per `desktopRequire` aus dem Kit-Baustein `obsidian/node-socket`.
 *  Kein Export über das Haupt-Barrel; vendort wird `src/apps/mailstone/` über `tools/kit-sync` nach `src/vendor/kit-app/mailstone/`. */
import type { Plugin } from "obsidian";
import type { MailstoneApi } from "./core/api/types";
import type { MailstoneSettings } from "./core/settings";
import type { RunState } from "./core/sync/run-state";
import type { SyncService } from "./core/sync/service";
import { MailstoneApp } from "./obsidian/app";
import type { BusyGuard } from "../../code-kit/busy-guard";
import { watchExternalSettings } from "../../kit-obsidian/external-settings";
import { START_OVER } from "./strings";

export { MailstoneApp } from "./obsidian/app";
export type { MailstoneApi } from "./core/api/types";
export { en as MAILSTONE_STRINGS_EN, de as MAILSTONE_STRINGS_DE } from "./strings";

/** Was `mountMailstone` am Plugin-Objekt bereitstellt: die Versand-API (`plugin.api`, Verbraucher wie calendar-notes) und die Naht für GUI-Smoke und Aufnahme-Treiber. */
export interface MailstoneSeam {
  api: MailstoneApi | null;
  settings: MailstoneSettings;
  saveSettings(): Promise<void>;
  readonly runState: RunState;
  readonly busy: BusyGuard;
  readonly syncService: SyncService;
}

/** Lädt Einstellungen und Zustand und registriert Einstellungs-Tab, Seitenleiste, Befehle, Wecker, calendar-notes-Brücke und CLI-Aktionen. Aufrufort: `onload`; das Entladen hängt an `plugin.register`. */
export async function mountMailstone(plugin: Plugin): Promise<MailstoneApp> {
  const app = new MailstoneApp(plugin);
  Object.defineProperties(plugin, {
    api: { get: () => app.api, configurable: true },
    settings: { get: () => app.settings, set: (v: MailstoneSettings) => { app.settings = v; }, configurable: true },
    saveSettings: { value: () => app.saveSettings(), configurable: true },
    runState: { get: () => app.runState, configurable: true },
    busy: { get: () => app.busy, configurable: true },
    syncService: { get: () => app.syncService, configurable: true },
  });
  // Vor dem ersten loadData: Sync vom anderen Gerät neu einlesen (Kit `external-settings`).
  const external = watchExternalSettings(plugin, () => app.settings, (data) => { app.reloadSettings(data); }, { startOver: START_OVER });
  external.onUnload(() => app.unload());
  await external.start(() => app.load());
  return app;
}

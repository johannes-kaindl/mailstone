// vendored from obsidian-kit@0.160.0, src/obsidian/plugin-host.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Schmaler Zugriff auf `app.plugins` (Welle 47, E4): installiert, aktiv, Manifest-Name, ab- und einschalten, neu laden. `app.plugins` steht nicht in `obsidian.d.ts` (undokumentiert, BRAT-erprobt):
// vor jedem Zugriff ein Formcheck, Register zählen nur mit EIGENEN Schlüsseln (`__proto__`, `constructor`, `toString` sind nie installiert), Methoden werden vorher auf `function` geprüft.
// Vorlage: settings-assistant `obsidian/plugin-host.ts` (selbst aus anysource-sideloader `installer.ts`). Weitere Leser: hypertext-exporter, diachronic, mailstone. Die `api` eines Plugins liest `readPluginApi`.
// Das zweite Exemplar `plugin-toggle` (Welle 47) ist hier aufgegangen; von dort stammen das Pflicht-`persist` und die Messung 2026-11-14 an 1.15.1 (`pilot/manager-wechsel.ts`):
// `enablePlugin` trägt die ID nicht in `enabledPlugins` ein, nur `enablePluginAndSave`.
// Benannte Unterschiede zu den Trägern:
//  - **Selbstschutz ist ein Pflicht-Parameter** der schaltenden Aufrufe (`self`: eigene ID, Liste oder Prüffunktion), ohne Angabe wird nichts geschaltet. Verglichen wird ohne Groß-/Kleinschreibung (`samePluginId`).
//    Die Leser filtern nichts: wer die eigene ID nicht anbieten will (settings-assistant), filtert selbst.
//  - **Ergebnis statt Wurf oder stillem Nichts** (settings-assistant warf bei `self`, beide schwiegen bei fehlender Funktion).
//  - **Schalten nur für Bekanntes:** einschalten und neu laden verlangen ein eigenes Manifest (nach dem Ablegen neuer Dateien zuerst `refreshPluginManifests`), abschalten ein Manifest oder „aktiv“.
//  - **`persist` ist Pflicht**, weil beides richtig sein kann: wer eine Entscheidung des Nutzers ausführt (anysource: ein installiertes Plugin einschalten), speichert (`*PluginAndSave`, `community-plugins.json`);
//    wer ein Plugin kurz entlädt, um seine Datei zu schreiben, und wieder lädt (settings-assistant), speichert nicht. Eine stille Vorgabe träfe einen der beiden.
//  - „aktiv“ = geladen ODER gespeichert (settings-assistant Spec § 12; anysource prüfte beim Neuladen nur „gespeichert“).
import { errorMessage } from "../code-kit/error-message";
import { samePluginId } from "../kit/plugin-id";

export interface InstalledPlugin { id: string; name: string; version: string }

/** Wer sich selbst nicht schalten darf: die eigene ID, mehrere IDs oder eine Prüffunktion (`true` = gesperrt). */
export type PluginSelfGuard = string | readonly string[] | ((id: string) => boolean);

export interface PluginSwitchOptions {
  self: PluginSelfGuard;
  /** `true`: den Zustand speichern (`enablePluginAndSave`/`disablePluginAndSave`); `false`: nur diese Sitzung laden oder entladen. */
  persist: boolean;
}

export type PluginSwitchErrorCode = "self" | "not-installed" | "not-enabled" | "unsupported" | "failed";
export type PluginSwitchResult = { ok: true } | { ok: false; code: PluginSwitchErrorCode; message: string };

type Bag = Record<string, unknown>;

function bag(x: unknown): Bag | null {
  return typeof x === "object" && x !== null ? (x as Bag) : null;
}

/** Der Wert unter einem EIGENEN Schlüssel, sonst `undefined`. */
function own(register: unknown, key: string): unknown {
  const b = bag(register);
  return b !== null && Object.prototype.hasOwnProperty.call(b, key) ? b[key] : undefined;
}

function manager(app: unknown): Bag | null {
  return bag(bag(app)?.plugins);
}

function manifest(app: unknown, id: string): Bag | null {
  return bag(own(manager(app)?.manifests, id));
}

const text = (x: unknown, fallback: string): string => (typeof x === "string" && x !== "" ? x : fallback);

export function installedPlugins(app: unknown): InstalledPlugin[] {
  const manifests = bag(manager(app)?.manifests);
  if (manifests === null) return [];
  const out: InstalledPlugin[] = [];
  for (const [id, value] of Object.entries(manifests)) {
    const m = bag(value);
    if (m !== null) out.push({ id, name: text(m.name, id), version: text(m.version, "") });
  }
  return out;
}

export function isPluginInstalled(app: unknown, id: string): boolean {
  return manifest(app, id) !== null;
}

/** Die gespeichert eingeschalteten IDs (`community-plugins.json`), ob geladen oder nicht. */
export function enabledPluginIds(app: unknown): string[] {
  const set = manager(app)?.enabledPlugins;
  return set instanceof Set ? [...set].filter((id): id is string => typeof id === "string") : [];
}

/** Geladen ODER gespeichert: ein Plugin, das gerade nicht läuft, aber eingeschaltet ist, zählt als aktiv. */
export function isPluginEnabled(app: unknown, id: string): boolean {
  const m = manager(app);
  if (m === null) return false;
  return own(m.plugins, id) !== undefined || (m.enabledPlugins instanceof Set && m.enabledPlugins.has(id));
}

/** Der Name aus dem Manifest, sonst die ID (eine unbekannte ID soll sichtbar bleiben). */
export function pluginManifestName(app: unknown, id: string): string {
  return text(manifest(app, id)?.name, id);
}

function refused(code: PluginSwitchErrorCode, message: string): PluginSwitchResult {
  return { ok: false, code, message };
}

function isSelf(guard: PluginSelfGuard, id: string): boolean {
  if (typeof guard === "function") return guard(id);
  if (typeof guard === "string") return samePluginId(guard, id);
  return !Array.isArray(guard) || guard.some((own) => typeof own === "string" && samePluginId(own, id));
}

type ManagerCall = (id?: string) => unknown;

/** Die Methode, an den Manager gebunden, oder `null`. */
function method(m: Bag | null, name: string): ManagerCall | null {
  const fn = m?.[name];
  return typeof fn === "function" ? (fn as ManagerCall).bind(m) : null;
}

async function guarded(job: () => Promise<PluginSwitchResult>): Promise<PluginSwitchResult> {
  try { return await job(); } catch (error) { return refused("failed", errorMessage(error)); }
}

function switchPlugin(app: unknown, id: string, enable: boolean, o: PluginSwitchOptions): Promise<PluginSwitchResult> {
  return guarded(async () => {
    if (isSelf(o.self, id)) return refused("self", `refusing to switch the calling plugin: ${id}`);
    if (manager(app) === null) return refused("unsupported", "app.plugins is not available");
    const active = isPluginEnabled(app, id);
    if (!isPluginInstalled(app, id) && (enable || !active)) return refused("not-installed", `not installed: ${id}`);
    if (!enable && !active) return { ok: true }; // schon aus
    const name = `${enable ? "enable" : "disable"}Plugin${o.persist ? "AndSave" : ""}`;
    const call = method(manager(app), name);
    if (call === null) return refused("unsupported", `app.plugins.${name} is not available`);
    await call(id);
    return { ok: true };
  });
}

export function enablePlugin(app: unknown, id: string, options: PluginSwitchOptions): Promise<PluginSwitchResult> {
  return switchPlugin(app, id, true, options);
}

export function disablePlugin(app: unknown, id: string, options: PluginSwitchOptions): Promise<PluginSwitchResult> {
  return switchPlugin(app, id, false, options);
}

/** Obsidian die Manifeste neu lesen lassen (nach neu abgelegten oder gelöschten Plugin-Dateien). */
export function refreshPluginManifests(app: unknown): Promise<PluginSwitchResult> {
  return guarded(async () => {
    const load = method(manager(app), "loadManifests");
    if (load === null) return refused("unsupported", "app.plugins.loadManifests is not available");
    await load();
    return { ok: true };
  });
}

/** Ein aktives Plugin aus- und wieder einschalten, ohne den gespeicherten Zustand zu ändern. Fehlt eine der beiden Funktionen, wird gar nicht erst abgeschaltet. */
export function reloadPlugin(app: unknown, id: string, options: Pick<PluginSwitchOptions, "self">): Promise<PluginSwitchResult> {
  return guarded(async () => {
    if (isSelf(options.self, id)) return refused("self", `refusing to reload the calling plugin: ${id}`);
    if (!isPluginInstalled(app, id)) return refused("not-installed", `not installed: ${id}`);
    if (!isPluginEnabled(app, id)) return refused("not-enabled", `not enabled: ${id}`);
    const m = manager(app);
    const disable = method(m, "disablePlugin");
    const enable = method(m, "enablePlugin");
    if (disable === null || enable === null) return refused("unsupported", "app.plugins cannot reload");
    await method(m, "loadManifests")?.();
    await disable(id);
    try {
      await enable(id);
    } catch (error) {
      return refused("failed", `${id} is now disabled: ${errorMessage(error)}`);
    }
    return { ok: true };
  });
}

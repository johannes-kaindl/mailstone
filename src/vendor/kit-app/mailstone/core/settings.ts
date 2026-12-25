// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/settings.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { fnv1a32Hex } from "../../../code-kit/fnv1a";
import { adoptRenamedKey, mergeSettings } from "../../../code-kit/settings";
import { secretIdFor as kitSecretIdFor } from "../../../code-kit/secrets";
import { isPseudonymizeMode } from "../../../kit/pseudonymize-mode";
import { defaultMailProfile, type FmVal, type MailProfile } from "./mirror/profile";
import type { TlsMode } from "../../../code-kit/socket-transport";
import type { TrustedSender } from "./api/types";
import { repairGrants } from "../../../kit/caller-grants";
import { isMailAddress } from "../../../code-kit/mail-headers";
import { isPlainObject } from "../../../code-kit/settings_schema";
import { boolOr, stringOr } from "../../../code-kit/read-value";

export interface Identity { id: string; address: string; name: string }
export interface Account {
  id: string; label: string;
  // smtp.tls erlaubt zusaetzlich "none": die Settings-UI bietet es nie an, aber data.json kann es
  // fuer einen lokalen Fake-SMTP-Server (127.0.0.1) tragen — siehe core/send/service.ts isLoopback.
  imap: { host: string; port: number; tls: "implicit" | "starttls" }; smtp: { host: string; port: number; tls: TlsMode };
  username: string; secretId: string;
  /** Die frueher verknuepfte Kennung, aus der der Eintrag uebernommen wurde (`adoptLinkedSecret`); gilt fuer weitere Geraete. */
  previousSecretId?: string;
  /** Name dieses Kontos im Schluesselbund, wenn er von `id` abweicht (`separateSharedIds`). */
  secretKey?: string;
  identities: Identity[]; defaultIdentityId: string;
  // sent traegt den Default "Sent": eine gesendete Mail, die im Webmail nirgends auftaucht,
  // ist ein Verlust, den man erst bemerkt, wenn man sie sucht. Ein leerer Wert schaltet die
  // Kopie ab — das ist die Opt-out-Form, absichtlich statt Opt-in (Spec § 3.3, praezisiert 2026-08-30).
  folders: { inbox: string; allowlist: string; archive: string; sent?: string }; sync: {
    enabled: boolean; intervalMin: number;
    /** Vorgang-Folgen (A1): der Sync KOPIERT Folge-Mails aktiver Vorgaenge per UID COPY aus Posteingang und Gesendet in den
     *  Allowlist-Ordner auf dem Server. Die erste Schreibstelle eines Sync-Laufs ohne Klick des Nutzers, deshalb Standard
     *  `false`, auch fuer bestehende Installationen (nur ein gespeichertes `true` gilt). */
    followThreads: boolean;
    /** Ordner unterhalb des Allowlist-Ordners mitspiegeln: ihre Mails landen im gleichnamigen Unterordner des Zielordners
     *  (Standard `true`, auch fuer bestehende Installationen; der Sync liest dort nur). */
    subfolders: boolean;
  };
}
// Die Zusatzfelder fuer neue Mail-Notizen stehen seit 0.16 in `profile.onCreate` (eine Liste fuer ein Ding, Entscheidung 2026-11-25,
// Teil 2 in Welle 39). Das fruehere `taskPreset` gibt es nur noch als Altwert in einer data.json: `loadSettings` mischt es in onCreate
// und laesst den Schluessel fallen (`migrateTaskPreset`).
export interface MailstoneSettings {
  /** Salz der Schluesselbund-Kennungen (`ensureVaultSalt`, beim Laden gefuellt); kein Geheimnis, wandert mit dem Vault. */
  vaultSalt: string; schemaVersion: 1; accounts: Account[]; profile: MailProfile; onCreateAllowedValues: string[]; debugLog: boolean; openSidebarOnStartup: boolean; trustedSenders: TrustedSender[];
  /** Eintrag in der Statusleiste (Standard an; UI-STANDARD § 8). */
  showStatusBar: boolean;
  /** Aufbau der Einstellungsseite (Kit `settings-overview`: „jump“ Sprungmenü, sonst Unterseiten). */
  settingsLayout: string }

/** Der Benutzername eines Kontos, wenn er eine Mailadresse ist (bei den meisten Anbietern ist er es), sonst `null`. */
function usernameAddress(a: Account): string | null {
  const u = a.username.trim();
  return isMailAddress(u) ? u : null;
}

/** Alle eigenen Adressen, aus denen `richtung` abgeleitet wird: die Identitaeten aller Konten und, wenn er eine Mailadresse ist,
 *  der Benutzername jedes Kontos. Ohne ihn kam eine selbst gesendete Mail eines Kontos ohne Identitaet als `eingehend` an
 *  (0.11.1). Keine Dubletten (Gross-/Kleinschreibung zaehlt nicht), Identitaeten zuerst. */
export function ownAddressesOf(accounts: readonly Account[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (addr: string): void => {
    const key = addr.trim().toLowerCase();
    if (key === "" || seen.has(key)) return;
    seen.add(key);
    out.push(addr);
  };
  for (const a of accounts) for (const i of a.identities) add(i.address);
  for (const a of accounts) {
    const u = usernameAddress(a);
    if (u !== null) add(u);
  }
  return out;
}

/** Ob ein Konto eine eigene Adresse kennt (Identitaet oder Adress-Benutzername). Ohne sie ist jede Mail `eingehend`; das Panel warnt. */
export function hasOwnAddress(a: Account): boolean {
  return a.identities.some((i) => i.address.trim() !== "") || usernameAddress(a) !== null;
}

export function secretIdFor(accountId: string): string { return kitSecretIdFor("mailstone", accountId); }

/** Loest Konten mit gleicher Kennung auf (bis 0.25.0 moeglich, wenn beim Anlegen ein anderes per Sync ankam). Das erste behaelt sie, weil sie in `mail_source` seiner
 *  Notizen steht; die weiteren bekommen eine aus den Kontodaten gerechnete, damit jedes Geraet auf dieselbe kommt. Das gemeinsame Passwort gilt danach fuer keines:
 *  zu welchem es gehoert, sagt die Datei nicht, und das falsche ginge an einen fremden Server. Das erste bekommt deshalb einen neuen Namen im Schluesselbund
 *  (`secretKey`): unter dem alten faende ein weiteres Geraet, das von der Trennung nur die fertige Datei sieht, dort sein altes Passwort wieder.
 *  `affected` sind alle, deren Passwort neu einzugeben ist. */
export function separateSharedIds(accounts: Account[]): { accounts: Account[]; affected: Account[] } {
  const shared = new Set(accounts.map((a) => a.id).filter((id, i, all) => all.indexOf(id) !== i));
  if (shared.size === 0) return { accounts, affected: [] };
  const taken = new Set(accounts.map((a) => a.id));
  const kept = new Set<string>();
  const affected: Account[] = [];
  const next = accounts.map((a) => {
    if (!shared.has(a.id)) return a;
    const data = [a.secretKey ?? a.id, a.imap.host, a.smtp.host, a.username];
    const first = !kept.has(a.id);
    let id = a.id;
    if (!first) {
      const base = `account-${fnv1a32Hex(data.join("\n"))}`;
      id = base;
      for (let n = 2; taken.has(id); n++) id = `${base}-${String(n)}`;
      taken.add(id);
    }
    kept.add(a.id);
    const { previousSecretId: _previous, secretKey: _key, ...rest } = a;
    // „secretKey“ im Text: zwei Konten mit gleichem Server und gleicher Anmeldung bekaemen sonst denselben Namen.
    const own: Account = { ...rest, id, secretId: "", ...(first ? { secretKey: `${id}-${fnv1a32Hex(["secretKey", ...data].join("\n"))}` } : {}) };
    affected.push(own);
    return own;
  });
  return { accounts: next, affected };
}

/** Wie ein Konto in der Oberflaeche heisst: die Bezeichnung, sonst die Anmeldung; die Kennung ist seit den zufaelligen nur der letzte Ausweg. */
export function accountName(a: Pick<Account, "id" | "label" | "username">): string {
  return a.label || a.username || a.id;
}

export function newAccount(id: string): Account {
  return { id, label: id, imap: { host: "", port: 993, tls: "implicit" }, smtp: { host: "", port: 465, tls: "implicit" }, username: "", secretId: secretIdFor(id),
    identities: [], defaultIdentityId: "", folders: { inbox: "INBOX", allowlist: "Vault", archive: "Archive", sent: "Sent" }, sync: { enabled: true, intervalMin: 5, followThreads: false, subfolders: true } };
}

const IMAP_TLS_VALUES = ["implicit", "starttls"] as const;
const SMTP_TLS_VALUES = ["implicit", "starttls", "none"] as const;

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && Number.isInteger(v) && v > 0;
}

/** Narrowt ein rohes verschachteltes host/port/tls-Objekt gegen Defaults — jedes Feld einzeln:
 *  ein unbrauchbarer Wert (falscher Typ, Tippfehler wie "starttls " mit Leerzeichen, "465" als
 *  String statt Number) faellt auf den jeweiligen Default zurueck statt die ganze Reparatur mit
 *  einem generischen Spread durchzuwinken. */
function repairHostPortTls<T extends string>(
  base: { host: string; port: number; tls: T },
  raw: Record<string, unknown>,
  tlsValues: readonly T[],
): { host: string; port: number; tls: T } {
  return {
    host: typeof raw.host === "string" ? raw.host : base.host,
    port: isPositiveInt(raw.port) ? raw.port : base.port,
    tls: typeof raw.tls === "string" && (tlsValues as readonly string[]).includes(raw.tls) ? (raw.tls as T) : base.tls,
  };
}

function repairAccount(raw: unknown): Account {
  const r = isPlainObject(raw) ? raw : {};
  const id = typeof r.id === "string" ? r.id : "account";
  const base = newAccount(id);
  return {
    ...base,
    label: typeof r.label === "string" ? r.label : base.label,
    imap: repairHostPortTls(base.imap, isPlainObject(r.imap) ? r.imap : {}, IMAP_TLS_VALUES),
    smtp: repairHostPortTls(base.smtp, isPlainObject(r.smtp) ? r.smtp : {}, SMTP_TLS_VALUES),
    username: typeof r.username === "string" ? r.username : base.username,
    secretId: typeof r.secretId === "string" ? r.secretId : base.secretId,
    ...(typeof r.previousSecretId === "string" && r.previousSecretId !== "" ? { previousSecretId: r.previousSecretId } : {}),
    ...(typeof r.secretKey === "string" && r.secretKey !== "" ? { secretKey: r.secretKey } : {}),
    identities: Array.isArray(r.identities) ? r.identities.filter((i): i is Identity => isPlainObject(i) && typeof i.id === "string" && typeof i.address === "string" && typeof i.name === "string") : base.identities,
    defaultIdentityId: typeof r.defaultIdentityId === "string" ? r.defaultIdentityId : base.defaultIdentityId,
    folders: { ...base.folders, ...(isPlainObject(r.folders) ? r.folders : {}) },
    sync: {
      ...base.sync, ...(isPlainObject(r.sync) ? r.sync : {}),
      // Nur ein Boolean true gilt; fehlt der Schluessel (alte data.json) oder ist er etwas anderes, bleibt es aus.
      followThreads: isPlainObject(r.sync) && r.sync.followThreads === true,
      subfolders: !(isPlainObject(r.sync) && r.sync.subfolders === false),
    },
  };
}

// openSidebarOnStartup (bis 0.x `openViewOnStartup`, `loadSettings` übernimmt den alten Wert): Default AUS — ein Plugin, das sich beim Start ungefragt in die
// Seitenleiste draengt, ist ein Aergernis (REGISTRY: Opt-in-Gate fuer Startup-Seiteneffekt,
// n=2 in vim-dojo und kuro-gamification).
export const DEFAULT_SETTINGS: MailstoneSettings = {
  vaultSalt: "", schemaVersion: 1, accounts: [], profile: defaultMailProfile(), onCreateAllowedValues: ["mail"], debugLog: false, openSidebarOnStartup: false, trustedSenders: [], showStatusBar: true, settingsLayout: "jump" };

/** Das Feld in `profile.onCreate`, das `onCreateAllowedValues` bewacht: die Kategorie der Notiz (`mail`, `task` …). Alle anderen
 *  Felder in onCreate sind Freitext des Nutzers (die Zusatzfelder aus dem Einstellungs-Tab) und werden nicht gegen die Liste geprueft;
 *  bis 0.15 galt die Pruefung fuer jeden Textwert, das haette die in onCreate aufgegangenen Zusatzfelder beim Laden geloescht. */
export const ONCREATE_CATEGORY_KEY = "type";

/** Reine Pruefung ohne Reparatur: steht in `onCreate.type` ein Text, der nicht in `allowed` steht? Liefert ihn (sonst `[]`).
 *  Nur das Kategorie-Feld (`ONCREATE_CATEGORY_KEY`) und nur ein Text-Wert ist ein Enum-Fall. Wiederverwendet in `loadSettings`
 *  (Reparatur) UND in main.ts (Notice-Entscheidung) — dieselbe Berechnung an beiden Stellen statt zweier Fassungen. */
export function onCreateInvalidValues(onCreate: Record<string, unknown> | undefined, allowed: readonly string[]): string[] {
  if (!onCreate) return [];
  const v = onCreate[ONCREATE_CATEGORY_KEY];
  return typeof v === "string" && !allowed.includes(v) ? [v] : [];
}

/** Extrahiert `raw.profile.onCreate` als Objekt, ohne es zu reparieren — main.ts (obsidian-Schicht)
 *  braucht dieselbe Extraktion fuer die Notice-Entscheidung, ohne core-interne `isObj`-Logik zu
 *  duplizieren. */
export function rawOnCreate(raw: unknown): Record<string, unknown> | undefined {
  if (!isPlainObject(raw) || !isPlainObject(raw.profile) || !isPlainObject(raw.profile.onCreate)) return undefined;
  return raw.profile.onCreate;
}

/** Eine Enum-Liste ohne Duplikate/Leerstrings; ein leeres oder fremdes `raw` faellt auf die
 *  heutigen onCreate-Werte zurueck (Default `["mail"]`) statt eine leere Liste zuzulassen — eine
 *  leere Allowlist wuerde JEDEN onCreate-Wert als ungueltig behandeln. */
function repairOnCreateAllowedValues(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_SETTINGS.onCreateAllowedValues];
  const werte = raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0).map((v) => v.trim());
  const eindeutig = [...new Set(werte)];
  return eindeutig.length > 0 ? eindeutig : [...DEFAULT_SETTINGS.onCreateAllowedValues];
}

/** Wirft nie: `inheritFields` aus einer alten oder von Hand bearbeiteten `data.json` (A2). Kein Array wird zur leeren Liste,
 *  Nicht-Texte und doppelte Eintraege fliegen raus, die Reihenfolge bleibt. Ob ein Name taugt, prueft `effectiveInheritFields`
 *  zur Laufzeit; ein unbrauchbarer Name bleibt stehen, damit die Einstellung ihn mit Hinweis zeigen kann. */
function repairInheritFields(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((v): v is string => typeof v === "string"))];
}

/** Wirft nie: die Zusatzfelder einer data.json bis 0.15 (`taskPreset`, nur Text oder Zahl) als onCreate-Werte. Fremdes (ein
 *  `boolean` aus einem Hand-Edit, Array, Objekt, `null`) faellt still weg wie bisher beim Laden; ein leerer Wert war eine noch nicht
 *  ausgefuellte Zeile und wurde nie geschrieben, er faellt ebenfalls weg. Ein Wert genau `true`/`false` (getrimmt) wurde beim Anlegen
 *  als Wahrheitswert geschrieben (W37) und wird jetzt einer. */
function presetAsOnCreate(raw: unknown): Record<string, FmVal> {
  if (!isPlainObject(raw)) return {};
  const out: Record<string, FmVal> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "number") out[k] = v;
    else if (typeof v === "string" && v !== "") out[k] = v.trim() === "true" ? true : v.trim() === "false" ? false : v;
  }
  return out;
}

/** Migration (Welle 39): die Zusatzfelder aus `taskPreset` gehen in `onCreate` auf. Bei gleichem Namen gewinnt onCreate, wie bisher
 *  beim Anlegen (`withTaskPreset` bis 0.15: das Profil traegt strukturelle Marker, das Preset ist Freitext). Ohne Altwert kommt
 *  `onCreate` unveraendert zurueck; ein zweiter Lauf auf dem gespeicherten Ergebnis findet keinen Altwert mehr (idempotent). */
function migrateTaskPreset(onCreate: Record<string, FmVal>, rawTaskPreset: unknown): Record<string, FmVal> {
  const preset = presetAsOnCreate(rawTaskPreset);
  return Object.keys(preset).length === 0 ? onCreate : { ...preset, ...onCreate };
}

/** Wirft nie: unbrauchbare Eintraege fallen still weg, je Plugin zaehlt der erste (Kit `repairGrants`). */
function repairTrustedSenders(raw: unknown): TrustedSender[] {
  return repairGrants<TrustedSender>(raw, ({ pluginId, transportId }) =>
    typeof pluginId === "string" && typeof transportId === "string" && transportId ? { pluginId, transportId } : null);
}

/** onCreate aus den Rohdaten: ohne Objekt die Vorgabe `{ type: "mail" }`; mit fremder Kategorie (`categoryInvalid`) nur `type` auf die
 *  Vorgabe zurueck, die uebrigen Felder bleiben (main.ts meldet es per Notice, CORE-DATA-01). */
function repairOnCreate(onCreateRoh: Record<string, unknown> | undefined, categoryInvalid: boolean): Record<string, FmVal> {
  if (!onCreateRoh) return { ...defaultMailProfile().onCreate };
  const out = { ...(onCreateRoh as Record<string, FmVal>) };
  if (categoryInvalid) {
    const fallback = defaultMailProfile().onCreate[ONCREATE_CATEGORY_KEY];
    if (fallback === undefined) delete out[ONCREATE_CATEGORY_KEY];
    else out[ONCREATE_CATEGORY_KEY] = fallback;
  }
  return out;
}

/** Trägt die gespeicherten Einstellungen noch Schlüssel aus der Zeit vor der Einstellungs-Angleichung (Runde 2): `openViewOnStartup` (heißt jetzt
 *  `openSidebarOnStartup`) oder die gespeicherte Sprache (D1: die Sprache folgt Obsidian)? Dann speichert der Aufrufer einmal. */
export function hasLegacySettings(raw: unknown): boolean {
  return isPlainObject(raw) && (Object.prototype.hasOwnProperty.call(raw, "openViewOnStartup") || Object.prototype.hasOwnProperty.call(raw, "language"));
}

export function loadSettings(rawStored: unknown): MailstoneSettings {
  // D2: `openViewOnStartup` → `openSidebarOnStartup` am ROHEN Bestand (Kopie, der Aufrufer-Wert bleibt unberührt); ein schon gespeicherter neuer Wert gewinnt.
  const raw = isPlainObject(rawStored) ? { ...rawStored } : rawStored;
  adoptRenamedKey(raw, "openViewOnStartup", "openSidebarOnStartup");
  const s = mergeSettings(DEFAULT_SETTINGS, raw && typeof raw === "object" ? raw : {});
  // D1: die gespeicherte Sprache fällt weg (mergeSettings übernähme jeden Rohschlüssel).
  Reflect.deleteProperty(s, "language");
  s.accounts = (Array.isArray(s.accounts) ? s.accounts : []).map((a) => repairAccount(a));
  s.vaultSalt = stringOr(s.vaultSalt, "");
  s.settingsLayout = stringOr(s.settingsLayout, DEFAULT_SETTINGS.settingsLayout);
  // Kein `validateSettings`: es verwürfe unbekannte Schlüssel (offene Welt, `mergeSettings`), und `profile`, `accounts` und die Migrationen haben eigene Prüfer.
  s.debugLog = boolOr(s.debugLog, DEFAULT_SETTINGS.debugLog);
  s.openSidebarOnStartup = boolOr(s.openSidebarOnStartup, DEFAULT_SETTINGS.openSidebarOnStartup);
  s.onCreateAllowedValues = repairOnCreateAllowedValues(isPlainObject(raw) ? raw.onCreateAllowedValues : undefined);
  s.trustedSenders = repairTrustedSenders(isPlainObject(raw) ? raw.trustedSenders : undefined);
  // Nur ein Boolean gilt; fehlt der Schluessel (alte data.json), startet das Plugin mit an — ein gespeichertes `false` bleibt aus.
  s.showStatusBar = isPlainObject(raw) && typeof raw.showStatusBar === "boolean" ? raw.showStatusBar : DEFAULT_SETTINGS.showStatusBar;
  const rawProfile = isPlainObject(raw) && isPlainObject(raw.profile) ? raw.profile : {};
  const onCreateRoh = rawOnCreate(raw);
  const onCreateUngueltig = onCreateInvalidValues(onCreateRoh, s.onCreateAllowedValues);
  s.profile = {
    ...defaultMailProfile(),
    ...s.profile,
    fields: { ...defaultMailProfile().fields, ...(isPlainObject(rawProfile.fields) ? rawProfile.fields : {}) },
    // Nur ein Boolean gilt; fehlt der Schluessel (alte data.json) oder ist er etwas anderes, bleibt die .eml (an).
    saveEml: typeof rawProfile.saveEml === "boolean" ? rawProfile.saveEml : true,
    // Nur ein Boolean gilt; fehlt der Schluessel (alte data.json) oder ist er etwas anderes, bleibt es aus (nichts wird ungefragt geschrieben).
    saveAttachments: typeof rawProfile.saveAttachments === "boolean" ? rawProfile.saveAttachments : false,
    attachmentNoteFolder: rawProfile.attachmentNoteFolder === true,
    serverMarkers: rawProfile.serverMarkers === true,
    keywordNames: typeof rawProfile.keywordNames === "string" ? rawProfile.keywordNames : "",
    // Nur eine der drei Stellungen gilt; fehlt der Schluessel (alte data.json) oder ist er etwas anderes, bleibt es aus.
    pseudonymize: isPseudonymizeMode(rawProfile.pseudonymize) ? rawProfile.pseudonymize : "off",
    // Nur Text gilt; fehlt der Schluessel (alte data.json), bleibt der Vorgang aus.
    threadField: typeof rawProfile.threadField === "string" ? rawProfile.threadField : defaultMailProfile().threadField,
    // Nur Text gilt; fehlt der Schluessel (alte data.json) oder ist er etwas anderes, gilt die Vorgabe. Ein bewusst leerer Text bleibt leer: die Regel ist aus.
    threadTokenPattern: typeof rawProfile.threadTokenPattern === "string" ? rawProfile.threadTokenPattern : defaultMailProfile().threadTokenPattern,
    // Nur Text gilt; fehlt der Schluessel (alte data.json) oder ist er etwas anderes, gilt mail_follow. Ein leerer Text schaltet die Markierung aus.
    followField: typeof rawProfile.followField === "string" ? rawProfile.followField : defaultMailProfile().followField,
    inheritFields: repairInheritFields(rawProfile.inheritFields),
    onCreate: migrateTaskPreset(repairOnCreate(onCreateRoh, onCreateUngueltig.length > 0), isPlainObject(raw) ? raw.taskPreset : undefined),
  };
  // mergeSettings uebernimmt jeden Schluessel der Rohdaten: ohne dieses delete schriebe das naechste Speichern den Altwert zurueck.
  Reflect.deleteProperty(s, "taskPreset");
  return s;
}

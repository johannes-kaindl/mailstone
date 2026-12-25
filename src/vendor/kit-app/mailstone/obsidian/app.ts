// vendored from obsidian-kit@0.171.1, src/apps/mailstone/obsidian/app.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { Notice, Platform, Plugin, TFile, parseYaml } from "obsidian";
import { accountName, hasLegacySettings, loadSettings, onCreateInvalidValues, ownAddressesOf, rawOnCreate, separateSharedIds, type Account, type MailstoneSettings } from "../core/settings";
import { STRINGS } from "../strings";
import { settingsFile } from "../../../kit-obsidian/external-settings";
import { ensureVaultSalt, vaultSaltMemory } from "../../../kit-obsidian/secret-link";
import { accountSecretId, adoptAccountSecrets } from "./account-secrets";
import { initPluginLanguage } from "../../../kit-obsidian/plugin-language";
import { getLang, t } from "../../../code-kit/i18n";
import { MailstoneSettingTab } from "./settings-tab";
import { createAttachmentResolver } from "./attachment-targets";
import { runEmlImport } from "./import-eml";
import { runImportUndo } from "./import-runs";
import { backupFolder, runBacklogDiscard, runBacklogUndo } from "./backlog-runs";
import { reviewPendingBacklog, runPseudonymizeBacklog, type BacklogDeps, type BacklogOutcome } from "./pseudonymize-backlog";
import { noticeProgress } from "./backlog-progress";
import { BacklogPreviewModal } from "./modals/backlog-preview-modal";
import { pseudonymizePort as batchPort } from "../../../kit-obsidian/pseudonymizer-batch";
import { confirmImportPlan } from "./modals/import-preview-modal";
import { noticeNotifier, type Notifier } from "./notifier";
import { safeFileName } from "../../../kit-obsidian/safe-file-name";
import { pickFolder, pickItem } from "../../../kit-obsidian/pick-note";
import { openPluginSettings } from "../../../kit-obsidian/plugin-settings";
import { obsidianSecretStore } from "../../../kit-obsidian/secrets";
import { nodeSocketTransport } from "../../../kit-obsidian/node-socket";
import { createStatusBarItem, statusBarEnabled, type StatusBarItemHandle } from "../../../kit-obsidian/status-bar-item";
import { createSendService, resolveSender, isLoopback, type SendService } from "../core/send/service";
import { transportAccounts, splitTransportId } from "../core/send/imip";
import type { SecretStore } from "../../../code-kit/secrets";
import { imapConnect, imapConnectWritable } from "../../../code-kit/imap-client";
import { fetchInbox as fetchInboxCore } from "../core/inbox/fetch";
import { adoptMessage, archiveMessage, type InboxActionCode } from "../core/inbox/actions";
import { createTaskFromInbox } from "../core/inbox/create-task-flow";
import { pollUntil } from "../../../code-kit/poll-until";
import { buildMailTransport, createCalendarNotesBridge, type CalendarNotesBridge } from "./calendar-notes-bridge";
import { DEFAULT_KEYWORD_NAMES } from "../core/mirror/markers";
import { createSyncService, type SyncService, type SyncRunResult } from "../core/sync/service";
import { dueAccounts, TICK_MS } from "../core/sync/schedule";
import { createBusyGuard, type BusyGuard } from "../../../code-kit/busy-guard";
import { createEmitter, type Emitter, type SyncEmitter } from "../core/sync/events";
import { createUidCache, type UidCacheStore, type UidCacheData } from "../core/sync/uid-cache";
import { recordRun, parseRunState, type RunState } from "../core/sync/run-state";
import { isPlainObject } from "../../../code-kit/settings_schema";
import { vaultRelinkDeps } from "./relink-run";
import { threadNotes } from "./thread-index";
import { registerThreadsBasesView } from "./threads-bases-view";
import { openFollowUps } from "./follow-ups";
import { followContext } from "./follow-context";
import { tokenPatternProblem } from "../core/thread/token";
import { findNotePathForMailId, mailIndex, trashEml, vaultPlanExecutor, writeAttachment, type ZoneHashStore } from "./vault-notes";
import { withNoteHeadings, withConfiguredOnCreate, withOwnAddresses, type MailProfile } from "../core/mirror/profile";
import type { PseudonymizeMode } from "../../../kit/pseudonymize-mode";
import { commandRegistry, ensureDefaultCommands } from "../core/commands/registry";
import { CREATE_TASK_COMMAND } from "../core/commands/create-task";
import type { CommandDescriptor } from "../core/commands/types";
import type { CommandExecuteDeps, CommandExecuteResult } from "../core/commands/execute";
import type { NotePlan } from "../core/mirror/plan";
import { runCommand, commandProbe, type CommandFlowDeps, type RunResult } from "./command-flow";
import { fetchOriginal, openOriginals, type FetchOriginalDeps } from "../core/originals/fetch-original";
import { pseudonymizeFor, restoreFor } from "../../../kit-obsidian/pseudonymizer-call";
import { TRANSFORM_CALLER, type TransformPort } from "../core/transform/transform-mail";
import type { RestorePort } from "../core/transform/restore";
import { noMailText } from "./transform-text";
import { readTaskNotesApi, createTaskViaBridge } from "./tasknotes-bridge";
import { errorKey, trTitle } from "./command-i18n";
import { createCockpitHost } from "./views/cockpit-host";
import { createHeldMoves, type HeldMoves } from "./held-moves";
import type { CockpitHost } from "./views/cockpit-panel";
import { createInboxHost, type CreateTaskOutcome } from "./views/inbox-host";
import type { InboxHost } from "./views/inbox-panel";
import { confirmAction } from "../../../kit-obsidian/confirm";
import { createMailstoneApi, pluginName } from "./plugin-api";
import { askSendConsent } from "./send-consent";
import { isPluginEnabled } from "../../../kit-obsidian/plugin-host";
import { closeOpenConsents } from "../../../kit-obsidian/consent-modal";
import { rememberGrant } from "../../../kit/caller-grants";
import type { MailstoneApi, TrustedSender } from "../core/api/types";
import { MailstoneView, VIEW_TYPE_MAILSTONE, activateMailstoneView } from "./views/mailstone-view";
import { registerCliActions } from "../../../kit-obsidian/cli-actions";
import { mailCliActions, mailCliState, type MailCliHost } from "./cli";
import { createCliSyncRun } from "./cli-sync-run";
import { quietNotesOnce } from "./quiet-notes";
import { useYamlReader } from "../../../kit/quiet-fields";
import { addOpenSidebarCommand } from "../../../kit-obsidian/sidebar-view";

// runState ist Laufzeitzustand wie zoneHashes und uidCache, keine Einstellung — s.
// Task-Brief M5: bewusst NICHT in MailstoneSettings.
interface PersistedState { settings: MailstoneSettings; zoneHashes: Record<string, string>; uidCache: UidCacheData; runState: RunState }

/** Text fuer die Statusleiste, wenn ein Sync-Lauf zuende ist, aber KEIN Konto erfolgreich war.
 *  Das `"synced"`-Event (das den Status im Normalfall auf `status.sync.idle` zurueckstellt)
 *  feuert nur auf dem Erfolgspfad eines Kontos (s. core/sync/service.ts) — ohne diesen Zweig
 *  bliebe die Anzeige bei "synchronisiert…" haengen, obwohl der Lauf laengst vorbei ist (Fund
 *  Fix-Runde 1: besonders sichtbar bei "no-secret", das der Passwort-Hinweis in der Kontenzeile
 *  jetzt haeufiger provoziert). `null`, wenn mindestens ein Konto erfolgreich war (das Event hat
 *  den Status dann schon aktuell gesetzt) oder `results` leer ist (keine aktivierten Konten).
 *  Reine Funktion (kein Obsidian-Zugriff) — direkt ohne Mock testbar. */
export function syncFailureStatus(results: readonly SyncRunResult[], silent = false): string | null {
  if (results.length === 0 || results.some((r) => r.ok)) return null;
  const failures = results.filter((r): r is Extract<SyncRunResult, { ok: false }> => !r.ok);
  // `busy` heisst: ein anderer Lauf arbeitet gerade — kein Fehler dieses Kontos. Im
  // unbeaufsichtigten Takt darf das die Statusleiste nicht uebernehmen, sonst zeigt sie
  // "Es laeuft bereits eine Synchronisation", WAEHREND der manuelle Lauf, der die Sperre haelt,
  // noch arbeitet und seinen eigenen Status dorthin schreiben will.
  const relevant = silent ? failures.filter((r) => r.code !== "busy") : failures;
  const failed = relevant[0];
  return failed ? `Mailstone: ${t(`error.sync.${failed.code}`)}` : null;
}

/** Sync, Versand und der live lesende Posteingang brauchen alle dieselbe Socket-Schicht
 *  (Kit `node-socket`, `desktopRequire`) — auf Mobile laedt sie nicht, also bleiben
 *  auch die zugehoerigen Befehle/Tabs aus (Welle 7, Owner-Task „Lesemodus auf Mobile": nur
 *  bereits synchronisierte Notizen sind auf Mobile lesbar). Reine Funktion, damit sie ohne
 *  Plugin-Instanz testbar ist — `onload()` selbst ist es laut AGENTS.md nicht. */
export function networkFeaturesAvailable(platform: Pick<typeof Platform, "isMobile"> = Platform): boolean {
  return !platform.isMobile;
}

export interface SyncNotice { key: string; args: (string | number)[] }

/** Welche Konten ein Lauf anfasst.
 *
 *  Der Punkt ist der `only`-Zweig: ein ausdruecklich angefordertes Konto wird NICHT nach
 *  `sync.enabled` gefiltert. „Jetzt synchronisieren" war sonst bei abgeschaltetem
 *  Auto-Abgleich wirkungslos — und zwar zustandsabhaengig, weil ein zweites, aktives Konto
 *  den Riegel passieren liess und derselbe Knopf sich je nach Nachbarkonto anders verhielt.
 *  Manuell heisst manuell; `sync.enabled` regelt den WECKER, nicht die Bedienbarkeit.
 *  `dueAccounts` filtert fuer den Takt ohnehin selbst, der stille Lauf verliert also nichts.
 *
 *  Reine Funktion, damit die Auswahl ohne Plugin-Instanz pruefbar ist — dieselbe Begruendung
 *  wie bei `syncNotices` und `syncFailureStatus`. */
export function syncTargets(accounts: readonly Account[], only?: readonly string[]): string[] {
  if (only) return [...only];
  return accounts.filter((a) => a.sync.enabled).map((a) => a.id);
}

/** Schreibt den Plugin-Zustand nur, wenn er sich seit dem letzten Schreibvorgang geaendert hat.
 *  Der Intervall-Lauf ruft `saveSettings()` in jedem Tick — ohne diesen Riegel entstuende alle
 *  fuenf Minuten eine Schreiboperation auf `data.json`, eine Datei, die Obsidian Sync und Git
 *  beobachten (M3-Nachlese).
 *
 *  Der Vergleich laeuft ueber die Serialisierung, nicht ueber ein Dirty-Flag an fuenf
 *  Mutationsstellen: `JSON.stringify` kostet hier nichts gegen die Datei-IO, und ein Flag, das
 *  irgendwo zu setzen vergessen wird, verliert Daten still. Der Stand gilt erst NACH erfolgreichem
 *  Schreiben als geschrieben — sonst wuerde eine Aenderung, deren Schreibvorgang scheiterte, beim
 *  naechsten Aufruf uebersprungen. Rueckgabe sagt, ob geschrieben wurde (fuer Tests). */
export function createPersister<T>(save: (state: T) => Promise<void>, rarely?: { without: (state: T) => unknown; everyMs: number }, comparable: (state: T) => T = (s) => s): ((state: T) => Promise<boolean>) & { adopt(onDisk: Partial<T>, unwritten: T): void } {
  // Schluessel sortiert: verglichen wird der Inhalt. Eine fremde Datei mit anderer Reihenfolge loeste sonst zwischen zwei Geraeten endloses Hin- und Herschreiben aus.
  const stable = (value: unknown): string => JSON.stringify(value, (_key, v: unknown) => (isPlainObject(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, v[k]])) : v));
  let lastAt = 0;
  let own: T | null = null;
  const persist = async (state: T): Promise<boolean> => {
    // Verglichen wird erst jetzt, nicht beim Schreiben davor: was `comparable` weglaesst, kann sich zwischendurch aendern.
    if (own !== null && stable(comparable(state)) === stable(comparable(own))) return false;
    // Hat sich nur geaendert, was `without` weglaesst, genuegt ein Schreiben je `everyMs`.
    if (own !== null && rarely && stable(rarely.without(comparable(state))) === stable(rarely.without(comparable(own))) && Date.now() - lastAt < rarely.everyMs) return false;
    const serialised = stable(state);
    await save(state);
    own = JSON.parse(serialised) as T;
    lastAt = Date.now();
    return true;
  };
  /** Die Datei wurde von aussen geschrieben: ihre Teile in `onDisk` sind ab jetzt Vergleichsstand, die uebrigen bleiben beim letzten eigenen Schreiben (`unwritten`: solange es keines gab).
   *  Die Schreibdrossel laeuft weiter. */
  return Object.assign(persist, {
    adopt(onDisk: Partial<T>, unwritten: T): void {
      own = JSON.parse(stable({ ...(own ?? unwritten), ...onDisk })) as T;
    },
  });
}

/** So selten schreibt ein Sync-Takt die data.json, wenn sich nur der Zeitpunkt des letzten Abgleichs geaendert hat (Entscheidung 2026-12-10): jedes
 *  Schreiben geht per Obsidian Sync an alle Geraete. Der Zeitpunkt bleibt in der Datei, weil das Mobilgeraet ihn dort liest. */
export const RUN_STAMP_WRITE_MS = 60 * 60_000;

/**
 * Faengt einen werfenden `runCommand()` ab. Der Aufrufer in `onload` startet ihn ueber
 * `void this.runMailCommand(...)` (Obsidians `checkCallback` ist synchron) — eine Rejection
 * dort ist unbeobachtet: kein Notice, kein Status, nichts. Reachable throws liegen VOR dem
 * try/catch in `executeCommandPlan` (das nur Fehler waehrend des Schreibens abfaengt): ein
 * verschwundenes/umbenanntes File beim `vault.read`/`readBinary`, `getAvailablePathForAttachment`,
 * ein werfendes `Modal.open()` (M3b-Nachlese, Fund 3). Eigene Exportfunktion statt inline im
 * `try`, damit sie ohne Obsidian-App testbar ist. */
export async function safeRunCommand(run: () => Promise<RunResult>): Promise<RunResult> {
  try {
    return await run();
  } catch {
    return { kind: "error", code: "unexpected" };
  }
}

/** Ob das Standard-Notice "Done: {0} note(s) written, {1} skipped." unterdrueckt wird.
 *  mail.replyExternal plant per Bauart keine Notizen — nur eine externe URL —, deshalb waere
 *  "Done: 0 note(s) written, 0 skipped." dort keine Information, sondern eine Verwirrung
 *  (M3b-Nachlese, Sammel-Review). mail.createTask ist derselbe Fall mit einer TaskNotes-
 *  Aufgabe statt einer URL (Fix-Runde 1, Task 5): ohne diese Erweiterung liefe die eigene
 *  "Aufgabe angelegt: …"-Notice neben einem irrefuehrenden "nichts geschrieben". Reine
 *  Funktion, damit die Bedingung ohne Obsidian-App pruefbar ist. */
export function suppressDoneNotice(r: Extract<CommandExecuteResult, { ok: true }>): boolean {
  const wroteNothing = r.created + r.updated === 0 && r.skipped.length === 0 && !r.attachmentPath;
  return wroteNothing && (r.openedUrl === true || r.taskPath !== undefined || r.trashed !== undefined);
}

/** Notice fuer eine angelegte Aufgabe — oder `null`, wenn keine angelegt wurde. `taskPath`
 *  ist bei einem erfolgreichen `mail.createTask` IMMER gesetzt (s. executeCommandPlan), kann
 *  aber ein leerer String sein: die TaskNotes-Bruecke liefert "" statt eines Pfads, wenn die
 *  fremde `tasks.create`-Antwort kein `path`-Feld traegt (Fix-Runde 2, Important 1 — die
 *  Bruecke ist ausdruecklich gegen eine fremde API gebaut, deren Form sich aendern darf).
 *  `if (r.taskPath)` allein wuerde diesen Fall verschlucken: die Aufgabe ist angelegt, aber
 *  weder die "Fertig"-Notice (unterdrueckt, s.o.) noch die eigene Notice sagt das. Reine
 *  Funktion, damit beide Zweige ohne Obsidian-App pruefbar sind. */
export function taskCreatedNotice(
  r: Extract<CommandExecuteResult, { ok: true }>,
): { key: "notice.command.taskCreated"; args: [string] } | { key: "notice.command.taskCreatedNoPath"; args: [] } | null {
  if (r.taskPath === undefined) return null;
  return r.taskPath
    ? { key: "notice.command.taskCreated", args: [r.taskPath] }
    : { key: "notice.command.taskCreatedNoPath", args: [] };
}

/** Wie viele uebersprungene Plaene an einem zwischenzeitlichen Schreibvorgang scheiterten
 *  (Fund 2, M3b-Nachlese: der Lost-Update-Schutz in vaultPlanExecutor). Der reine Zaehler in
 *  "Done: … skipped" sagt nicht, WARUM — ohne diese Zahl waere das nur im Log nachvollziehbar. */
export function staleSkipCount(skipped: readonly NotePlan[]): number {
  return skipped.filter((p) => p.kind === "skip" && p.reason === "content-changed").length;
}

/** Text der Statusleiste nach einem beendeten Lauf. `created + reattached` ist ein LAUF-Zaehler;
 *  in der Form "{0} Notizen" las er sich wie eine Bestandszahl, und nach einem Lauf ohne
 *  Aenderungen stand dort "0 Notizen" — als waere der Vault leer (M3-Nachlese). Der Nullfall
 *  bekommt deshalb einen eigenen Satz statt einer Null. */
export function syncIdleStatus(counts: { created: number; reattached: number }, time: string): string {
  const n = counts.created + counts.reattached;
  return n > 0 ? t("status.sync.idle", String(n), time) : t("status.sync.idleNoChange", time);
}

/** Steht der Befehl „Wartende Mails pruefen“ in der Palette? Nur wenn der Schalter nicht Aus ist (sonst wartet nie eine Mail) und die
 *  Netzfunktionen verfuegbar sind (Desktop). Wie bei den uebrigen netzabhaengigen Befehlen: fehlt er, statt ausgegraut zu stehen. */
export function waitingCheckAvailable(mode: PseudonymizeMode, platform: Pick<typeof Platform, "isMobile"> = Platform): boolean {
  return mode !== "off" && networkFeaturesAvailable(platform);
}

/** Welche Meldungen ein beendeter Sync-Lauf ausgibt. Reine Funktion (kein Obsidian-Zugriff),
 *  damit die Auswahl ohne Plugin-Mock pruefbar ist — dieselbe Begruendung wie bei
 *  `syncFailureStatus`.
 *
 *  Der Zuschnitt ist der eigentliche Punkt: die Zusammenfassung ("x neu, y verbunden…") gehoert
 *  dem beaufsichtigten Lauf, sonst poppte alle fuenf Minuten eine Meldung auf. **Ausgelassene
 *  Abloesungen gehoeren beiden.** Sie sind kein Zaehler des Normalfalls, sondern der Hinweis,
 *  dass der Detach-Zweig dieses Laufs stillgelegt war — und der Fall tritt gerade im
 *  unbeaufsichtigten Intervall-Lauf auf, wo ihn vorher niemand zu sehen bekam (M3-Nachlese). */
export function syncNotices(
  results: readonly SyncRunResult[],
  silent: boolean,
  prevDetachSkipped: number | null = null,
): { notices: SyncNotice[]; detachSkipped: number } {
  const ok = results.filter((r): r is Extract<SyncRunResult, { ok: true }> => r.ok);
  if (ok.length === 0) return { notices: [], detachSkipped: prevDetachSkipped ?? 0 };
  const sum = ok.reduce((acc, r) => ({
    created: acc.created + r.counts.created,
    reattached: acc.reattached + r.counts.reattached,
    detached: acc.detached + r.counts.detached,
    detachSkipped: acc.detachSkipped + r.counts.detachSkipped,
    waiting: acc.waiting + r.counts.waiting,
    errors: acc.errors + r.counts.errors,
  }), { created: 0, reattached: 0, detached: 0, detachSkipped: 0, waiting: 0, errors: 0 });
  const out: SyncNotice[] = [];
  // Wartende Mails (A5) sind ein eigener Satzteil derselben Notice, keine zweite: ohne sie bleibt der Text byte-gleich.
  if (!silent) {
    out.push(sum.waiting > 0
      ? { key: "notice.sync.doneWaiting", args: [sum.created, sum.reattached, sum.detached, sum.errors, sum.waiting] }
      : { key: "notice.sync.done", args: [sum.created, sum.reattached, sum.detached, sum.errors] });
  }
  // Im stillen Lauf nur bei VERAENDERTEM Stand: `undetermined > 0` haelt sich von Natur aus ueber
  // viele Laeufe (ein Erstbestand braucht Dutzende, eine Mail ohne bestimmbare ID bleibt es
  // dauerhaft). Bei einem Takt von einer Minute waere die Meldung sonst ein Popup pro Minute —
  // schlimmer als der Befund, der sie ueberhaupt in den stillen Lauf gebracht hat.
  const meldenswert = sum.detachSkipped > 0 && (!silent || sum.detachSkipped !== prevDetachSkipped);
  if (meldenswert) out.push({ key: "notice.sync.detachSkipped", args: [sum.detachSkipped] });
  return { notices: out, detachSkipped: sum.detachSkipped };
}

export class MailstoneApp {
  constructor(readonly plugin: Plugin) {}

  settings: MailstoneSettings = loadSettings(undefined);
  private settingTab: MailstoneSettingTab | null = null;
  zoneHashes: Record<string, string> = {};
  /** Je Notiz die juengste hier allein stehende Pruefsumme, gemerkt beim Einlesen fremder Staende (`reloadSettings`). */
  private readonly ownZoneHashes = new Map<string, string>();
  runState: RunState = {};
  private lastRun: Record<string, number> = {};
  /** Konten, deren Laufstand von einem anderen Geraet uebernommen wurde: er wird angezeigt, zaehlt aber nicht als eigene Aenderung
   *  (sonst schriebe ein ruhendes Geraet jeden fremden Lauf zurueck). Ein eigener Lauf nimmt das Konto wieder heraus. */
  private readonly adoptedRuns = new Set<string>();
  /** Sicherungslaeufe, die diese Sitzung beim Zuruecknehmen zurueckstellt (s. backlog-runs.ts). */
  private readonly skippedUndoRuns = new Set<string>();
  sendService!: SendService;
  bridge!: CalendarNotesBridge;
  syncService!: SyncService;
  uidCache!: UidCacheStore;
  status!: StatusBarItemHandle;
  readonly busy = createBusyGuard();
  /** Notizen, die beim Stapel ueber den Bestand auf das Pruefenster warten (nur diese Sitzung). */
  private readonly backlogPending = new Set<string>();
  /** Zuletzt gemeldeter Stand ausgelassener Abloesungen — Wiederholungssperre im stillen Lauf. */
  private lastDetachSkipped: number | null = null;
  private held!: HeldMoves;
  /** Zuletzt gemeldete Zahl wartender Umzuege: ein stiller Lauf meldet nur, wenn es mehr werden. */
  private lastHeld = 0;
  readonly syncEvents: SyncEmitter = createEmitter();
  /** Eigener Emitter statt eine Wiederverwendung von syncEvents: das ist die Flaeche, an der
   *  Fremdplugins per api.on(...) haengen — die Cockpit-View soll dort nicht mitlauschen. */
  private readonly cockpitChanged: Emitter<{ changed: undefined }> = createEmitter();
  /** Wie viele Sync-Laeufe gerade offen sind. Eigener Zustand NEBEN dem BusyGuard, nicht statt
   *  ihm: der Guard wird tief in `syncAccount` belegt und dort im `finally` sofort wieder
   *  freigegeben — zwischen zwei Konten und beim Render ist er frei. Fuer die Frage „laeuft das
   *  Cockpit gerade?" ist er damit unbrauchbar, obwohl er fuer seine eigene Frage
   *  („darf ich jetzt schreiben?") richtig ist. */
  private cockpitRuns = 0;
  /** Der vom Obsidian-CLI gestartete Sync (`mailstone:sync`). */
  private readonly cliSync = createCliSyncRun();

  /** Alle eigenen Adressen (Identitaeten aller Konten, dazu Adress-Benutzernamen): daraus leitet der Render `richtung` ab. */
  private ownAddresses(): string[] {
    return ownAddressesOf(this.settings.accounts);
  }
  /** Das Profil fuer Kommandos (Neu-Rendern): wie `settings.profile`, aber mit den eigenen Adressen, sonst schriebe es `richtung` immer als eingehend. */
  private commandProfile(): MailProfile {
    return withOwnAddresses(this.settings.profile, this.ownAddresses());
  }
  /** Das Profil fuer Schreibwege: onCreate ohne leere Zusatzfelder und die Notiz-Ueberschriften in der
   *  Oberflaechensprache (nur NEUE Notizen — Bestand behaelt seine, s. `blockHeadingOf`). Laufzeit,
   *  nie in den Settings gespeichert. */
  private writeProfile(): MailProfile {
    return withNoteHeadings(withOwnAddresses(withConfiguredOnCreate(this.settings.profile), this.ownAddresses()), { notes: t("note.heading.notes"), message: t("note.heading.message") });
  }
  /** Der Port zum Plugin pseudonymizer (A5): liest die Stellung des Schalters und die Plugin-API frisch je Aufruf. Aus ruft die API nie;
   *  Verlangt schreibt ohne bereites Plugin nichts (der Kit-Aufruf kapselt den Rueckfall, kein Verbraucher entscheidet ihn selbst). */
  private pseudonymizePort(): TransformPort {
    return (req) => pseudonymizeFor(this.plugin.app, this.settings.profile.pseudonymize, req, { strings: { lang: getLang() } });
  }

  /** Der Port der Rueckwandlung (A5, Schritt 5): synchron, liest Stellung und Plugin-API frisch je Aufruf. Bei Aus ohne bereites Plugin bleibt der Text
   *  unveraendert; mit bereitem Plugin loest auch Aus auf (Kit: eine alte Notiz kann Platzhalter tragen). */
  private restorePort(): RestorePort {
    return (text) => restoreFor(this.plugin.app, this.settings.profile.pseudonymize, text, TRANSFORM_CALLER, { strings: { lang: getLang() } });
  }
  api: MailstoneApi | null = null;
  private entladen = false;

  /** Lädt Einstellungen und Zustand, baut die Dienste und registriert Tab, Ansicht, Befehle und CLI-Aktionen. Aufrufort: `onload` (über `mountMailstone`). */
  async load(): Promise<void> {
    useYamlReader(parseYaml);
    const raw = (await this.plugin.loadData()) as Partial<PersistedState> | null;
    const rawSettings = raw?.settings ?? raw;
    this.settings = loadSettings(rawSettings);
    this.zoneHashes = raw?.zoneHashes ?? {};
    this.runState = parseRunState(raw?.runState);
    initPluginLanguage({ strings: STRINGS }); // D1: die Sprache folgt Obsidian, keine eigene Wahl mehr
    // loadSettings setzt bei einer Kategorie (`type`) ausserhalb von onCreateAllowedValues nur `type` still auf
    // den Default zurueck (CORE-DATA-01 verbietet ein STILLES Verwerfen) — dieselbe Pruefung
    // hier NOCHMAL auf denselben Rohwert, weil `core/settings.ts` obsidian-frei bleibt (AGENTS.md)
    // und deshalb selbst keine Notice werfen darf.
    const [ersterUngueltigerOnCreateWert] = onCreateInvalidValues(rawOnCreate(rawSettings), this.settings.onCreateAllowedValues);
    if (ersterUngueltigerOnCreateWert) {
      new Notice(t("notice.settings.onCreateInvalid", ersterUngueltigerOnCreateWert));
    }
    const secrets = obsidianSecretStore(this.plugin.app);
    // Objektreferenz statt Kopie: this.settings wird nach dieser Stelle im onload() nicht mehr
    // neu zugewiesen (nur Felder darin mutiert), der Tab sieht also stets den aktuellen Stand.
    this.settingTab = new MailstoneSettingTab(this.plugin.app, this.plugin, {
        settings: this.settings,
        saveSettings: () => this.saveSettings(),
        secrets,
        transport: () => nodeSocketTransport(),
        runState: () => this.runState,
        setStatusBarVisible: (on) => { this.status.setVisible(on); },
        // Ausdruecklich ohne Ziel-Notiz: der Knopf wirkt auf den Vault, nicht auf die zuletzt aktive Datei.
        runVaultCommand: (descriptor) => { void this.runMailCommand(descriptor, noticeNotifier(), null); },
      });
    this.plugin.addSettingTab(this.settingTab);
    const notify = noticeNotifier();

    this.sendService = createSendService({
      accounts: () => this.settings.accounts,
      secret: (id) => secrets.get(id),
      transport: () => nodeSocketTransport(),
      // Zweite Fabrik fuer die Ablage im Sent-Ordner: der SMTP-Transport ist nach dem Versand
      // verbraucht, die Kopie braucht eine eigene Verbindung.
      imapTransport: () => nodeSocketTransport(),
      timers: window,
      now: () => new Date(),
      randomId: () => crypto.randomUUID(),
      // Rueckwandlung (A5, Schritt 5): gilt fuer jeden Versand ueber den Dienst (iMIP-Bruecke, Testmail); die Plugin-API wandelt vor dem Modal selbst zurueck.
      restore: this.restorePort(),
      ...(this.settings.debugLog ? { log: (l: string) => console.debug("[mailstone smtp]", l) } : {}),
    });
    this.wireApi();

    this.uidCache = createUidCache(raw?.uidCache);
    // D1 und D2 (Einstellungs-Angleichung Runde 2): alte Schlüssel (`openViewOnStartup`, gespeicherte Sprache) sind beim Laden umgeschrieben, einmal speichern.
    // Vault-Salz vor der ersten Kennung, gespeichert BEVOR eine daraus entsteht (sonst waere der Eintrag beim naechsten Start verwaist).
    const salt = ensureVaultSalt(this.settings.vaultSalt, vaultSaltMemory(this.plugin.app, this.plugin.manifest.id, settingsFile(this.plugin)));
    this.settings.vaultSalt = salt.salt;
    if (salt.changed || hasLegacySettings(rawSettings)) await this.saveSettings();
    if (this.adoptSecrets(secrets, salt.restored)) await this.saveSettings();
    const hashes = { get: (k: string) => this.zoneHashes[k] ?? null, set: (k: string, v: string) => { this.zoneHashes[k] = v; } };
    this.held = createHeldMoves({
      app: this.plugin.app, busy: this.busy, profile: () => this.settings.profile, accounts: () => this.settings.accounts,
      executor: () => vaultPlanExecutor(this.plugin.app, hashes, undefined, { ask: true }),
      onMoved: (p) => { this.syncEvents.emit("changed", { path: p.to, kind: "relocate", mailId: p.mailId }); },
      onChange: () => { this.cockpitChanged.emit("changed", undefined); },
      stopped: () => this.entladen,
    });
    this.syncService = createSyncService({
      accounts: () => this.settings.accounts,
      // Die Zusatzfelder stehen in onCreate — planMailNote wendet onCreate ausschliesslich im create-Zweig an (M5 § 5).
      profile: () => this.writeProfile(),
      secret: (id) => secrets.get(id),
      transport: () => this.cliSync.track(nodeSocketTransport()),
      index: () => mailIndex(this.plugin.app, this.settings.profile),
      takenPaths: () => new Set(this.plugin.app.vault.getFiles().map((f) => f.path)),
      threadNotes: () => threadNotes(this.plugin.app, this.settings.profile),
      executor: () => vaultPlanExecutor(this.plugin.app, hashes),
      relink: vaultRelinkDeps(this.plugin.app, () => this.settings.profile, hashes),
      // Vorgang-Folgen (A1): nur gerufen, wenn das Konto die Einstellung eingeschaltet hat (Standard aus).
      follow: { context: () => followContext(this.plugin.app, this.settings.profile) },
      // Pseudonymisieren (A5): gerufen nur bei Schalter ungleich Aus, nach dem Logout, vor dem Planen.
      pseudonymize: this.pseudonymizePort(),
      // Anhaenge in den Anhangordner (A6): je Lauf ein Resolver, er merkt sich die in diesem Lauf vergebenen Pfade.
      attachmentResolver: () => createAttachmentResolver(this.plugin.app),
      // Ordnernamen der Unterordner des Postfachs: die Richtlinie des Plugins filename-sanitizer, sonst die der Bibliothek.
      folderName: (segment) => safeFileName(this.plugin.app, segment, { caller: "mailstone", kind: "folder" }).name,
      keywordDefaults: () => ({
        ...DEFAULT_KEYWORD_NAMES,
        $label1: t("keyword.label1"), $label2: t("keyword.label2"), $label3: t("keyword.label3"), $label4: t("keyword.label4"), $label5: t("keyword.label5"),
        $forwarded: t("keyword.forwarded"),
      }),
      uidCache: this.uidCache,
      heldMoves: (accountId, moves, complete) => { this.held.set(accountId, moves, complete); },
      busy: this.busy,
      events: this.syncEvents,
      // window statt nacktem setTimeout: `obsidianmd/prefer-window-timers` verlangt es, und
      // core/ darf `window` nicht selbst kennen (check:pure) — deshalb hier injiziert.
      timers: window,
      now: () => new Date(),
      ...(this.settings.debugLog ? { log: (l: string) => { console.debug("[mailstone imap]", l); } } : {}),
    });

    this.status = createStatusBarItem({ plugin: this.plugin, visible: statusBarEnabled(this.settings.showStatusBar) });
    this.syncEvents.on("synced", ({ counts }) => {
      this.status.set(syncIdleStatus(counts, new Date().toLocaleTimeString()));
    });

    if (networkFeaturesAvailable()) {
      this.plugin.addCommand({ id: "sync-mailbox", name: t("cmd.sync.name"), callback: () => void this.runSync(notify) });
      this.plugin.addCommand(this.waitingCommand(notify));
      this.plugin.addCommand(this.moveHeldCommand(notify));
      // Lesend, nur Desktop (A1): zeigt Mails in Posteingang und Gesendet, die zu einem Vorgang im Vault gehoeren.
      this.plugin.addCommand({
        id: "mail-showFollowUps",
        name: t("cmd.showFollowUps.name"),
        callback: () => {
          openFollowUps({
            app: this.plugin.app,
            busy: this.busy,
            profile: () => this.settings.profile,
            accounts: () => this.settings.accounts,
            secret: (id) => secrets.get(id),
          });
        },
      });
    }

    // Genau ein registerView-Type (UI-STANDARD §1): das Ribbon-Symbol OEFFNET die Ansicht,
    // es startet keinen Lauf mehr — "sync-mailbox" in der Befehlspalette bleibt der Weg fuer
    // einen direkten Sync ohne die Seitenleiste zu oeffnen.
    this.plugin.registerView(VIEW_TYPE_MAILSTONE, (leaf) => new MailstoneView(leaf, this.cockpitHost(notify), this.inboxHost(notify, secrets)));
    // Bases-Ansicht Vorgaenge (A4): liest nur den Metadata-Cache, deshalb auch mobil.
    registerThreadsBasesView(this.plugin, () => this.settings.profile);
    this.plugin.addRibbonIcon("mail", t("view.title"), () => { void activateMailstoneView(this.plugin.app); });
    // UI-STANDARD §11 Variante A (Entscheidung 2026-11-25): die Ansicht traegt den Gegenstand-Titel „Mail cockpit“, der Befehl
    // folgt ihm („Open mail cockpit“); Obsidian stellt den Plugin-Namen selbst voran.
    addOpenSidebarCommand(this.plugin, { id: "open-cockpit", lang: getLang(), open: () => { void activateMailstoneView(this.plugin.app); } });
    // Auto-Oeffnen ist Opt-in, Default aus (REGISTRY: Opt-in-Gate fuer Startup-Seiteneffekt).
    this.plugin.app.workspace.onLayoutReady(() => {
      void quietNotesOnce(this.plugin.app, this.plugin.manifest.id, this.settings.profile, () => this.entladen);
      if (this.settings.openSidebarOnStartup) void activateMailstoneView(this.plugin.app);
      // Auch ein laengst gespeicherter Ausdruck kann nach einem Update abgelehnt sein. Befehle und Folgen halten dann an, und das steht sonst nur in den Einstellungen.
      // Gefragt wird nur, wenn der Ausdruck etwas bewirkt: die Zeitprobe laeuft im Fenster, und an seltenen Ausdruecken haengt sie selbst.
      const { profile, accounts } = this.settings;
      const inUse = profile.threadField.trim() !== "" || accounts.some((a) => a.sync.followThreads);
      if (inUse && tokenPatternProblem(profile) !== null) new Notice(t("notice.threadToken.refused"), 10000);
    });

    // Ohne diesen Aufruf bliebe die Registry leer und jedes Kommando waere unauffindbar —
    // genau der Fehler, den calendar-notes erst im GUI-Smoke bemerkte.
    ensureDefaultCommands();
    for (const descriptor of commandRegistry()) {
      this.plugin.addCommand({
        // Obsidian-Kommando-IDs tragen keine Punkte; die Deskriptor-ID bleibt unberuehrt.
        id: descriptor.id.replace(/\./g, "-"),
        name: trTitle(descriptor),
        // checkCallback statt callback: ein Kommando, das zur geoeffneten Notiz nicht passt,
        // steht gar nicht erst in der Palette — statt dort zu stehen und eine Fehlermeldung
        // zu zeigen.
        checkCallback: (checking: boolean): boolean => {
          // Pruefstelle 1 (Spec § 3): mail.createTask nur anbieten, wenn TaskNotes da ist und
          // seine Form stimmt — src/core/** darf die fremde API nicht kennen, appliesTo() weiss
          // davon also nichts. Faellt die Pruefung durch, FEHLT das Kommando in der Palette,
          // statt ausgegraut zu erscheinen.
          if (descriptor.id === CREATE_TASK_COMMAND.id && readTaskNotesApi(this.plugin.app) === null) return false;
          const probe = commandProbe(this.plugin.app, this.settings.profile, descriptor);
          if (!probe || !descriptor.appliesTo(probe)) return false;
          if (!checking) void this.runMailCommand(descriptor, notify);
          return true;
        },
      });
    }

    // registerInterval statt setInterval: Obsidian raeumt den Timer beim Entladen selbst ab.
    // Fester Takt statt einer beim Laden berechneten Kadenz — welche Konten faellig sind,
    // entscheidet `dueAccounts` bei jedem Schlag neu (s. core/sync/schedule.ts).
    // Beim Laden gilt jedes vorhandene Konto als gerade gelaufen, sonst synchronisierte der erste
    // Takt unmittelbar nach dem Start. Ein spaeter angelegtes Konto hat keinen Eintrag und ist
    // damit sofort faellig — genau das erwartet man nach dem Einrichten.
    if (networkFeaturesAvailable()) {
      const startedAt = Date.now();
      for (const a of this.settings.accounts) this.lastRun[a.id] = startedAt;
      this.plugin.registerInterval(window.setInterval(() => { void this.runDueSyncs(notify, this.lastRun); }, TICK_MS));
    }

    this.bridge = createCalendarNotesBridge(
      this.plugin.app,
      buildMailTransport({ accounts: () => this.settings.accounts, sendService: this.sendService, label: "Mailstone" }),
    );
    // calendar-notes kann vor oder nach mailstone geladen werden (und zur Laufzeit entladen
    // werden) — deshalb hier, in onLayoutReady UND bei jedem "layout-change" versuchen, solange
    // noch nicht registriert (tryRegister() ist idempotent).
    this.bridge.tryRegister();
    this.plugin.app.workspace.onLayoutReady(() => {
      this.bridge.tryRegister();
    });
    this.plugin.registerEvent(
      this.plugin.app.workspace.on("layout-change", () => {
        if (!this.bridge.registered) this.bridge.tryRegister();
      }),
    );

    this.plugin.addCommand({
      id: "import-eml-folder",
      name: t("cmd.importEml.name"),
      callback: async () => {
        // Kit-Dialog (K12): nur vorhandene Ordner, ohne Vault-Wurzel; Abbruch ist `null`.
        const picked = await pickFolder(this.plugin.app, { strings: { lang: getLang(), placeholder: t("import.prompt.folder") } });
        if (!picked) return;
        const folder = picked.path;
        let ran = false;
        // finally: die Zone-Hashes der bereits geschriebenen Notizen muessen auch dann
        // persistiert werden, wenn der Lauf unterwegs wirft — sonst gilt beim naechsten Lauf
        // jede davon als fremd editiert (zone-edited) und wird nie wieder aktualisiert.
        try {
          const r = await runEmlImport(
            {
              app: this.plugin.app,
              profile: this.writeProfile(),
              hashes: { get: (k) => this.zoneHashes[k] ?? null, set: (k, v) => { this.zoneHashes[k] = v; } },
              now: () => new Date(),
              pseudonymize: this.pseudonymizePort(),
              attachments: () => createAttachmentResolver(this.plugin.app),
              busy: this.busy,
            },
            folder,
            // Vorschau und Rueckfrage (Spec W41 D, Entscheidung 6): geschrieben wird erst nach dem Bestaetigen, mit Sicherung davor.
            { pluginId: this.plugin.manifest.id, confirm: async (plan) => { ran = await confirmImportPlan(this.plugin.app, plan, t("cmd.undoImport.name")); return ran; } },
          );
          if (r.busy) { notify.error("error.command.busy"); return; }
          if (r.cancelled) return;
          if (r.snapshotError !== undefined) { notify.error("import.snapshotFailed", r.snapshotError); return; }
          notify.info(r.created === 1 ? "import.done.one" : "import.done", r.created, r.updated, r.skipped.length, r.errors.length);
          if (r.errors.length > 0) notify.error("import.errors", r.errors.length);
          const stale = r.skipped.filter((p) => p.kind === "skip" && (p.reason === "source-changed" || p.reason === "target-exists" || p.reason === "content-changed" || p.reason === "missing-target")).length;
          if (stale > 0) notify.error("import.stale", stale);
          if (r.added.length > 0) notify.info("import.added", r.added.length);
          // Eine Mail, die der Pseudonymizer zurueckstellt, wird nicht importiert (keine halbe Notiz); der Grund der ersten steht in der Meldung.
          if (r.held.length > 0) notify.error("import.held", r.held.length, noMailText(r.held[0]!));
          if (r.runId !== null) notify.info("import.undoHint", t("cmd.undoImport.name"));
        } finally {
          if (ran) await this.saveSettings();
        }
      },
    });
    // Der Bestand: nur bei eingeschaltetem Schalter in der Palette; das Zuruecknehmen steht immer da, auch nach dem Ausschalten.
    this.plugin.addCommand(this.backlogCommand(notify));
    this.plugin.addCommand({
      id: "undo-pseudonymize-existing-mails",
      name: t("cmd.undoBacklog.name"),
      callback: () => void runBacklogUndo({
        skippedRuns: this.skippedUndoRuns,
        app: this.plugin.app,
        pluginId: this.plugin.manifest.id,
        busy: this.busy,
        hashes: { set: (k, v) => { this.zoneHashes[k] = v; }, delete: (k) => { delete this.zoneHashes[k]; } },
        notify,
        save: () => this.saveSettings(),
      }),
    });
    this.plugin.addCommand({
      id: "discard-pseudonymize-backups",
      name: t("cmd.discardBacklog.name"),
      callback: () => void runBacklogDiscard({
        app: this.plugin.app,
        pluginId: this.plugin.manifest.id,
        busy: this.busy,
        confirm: (opts) => confirmAction(this.plugin.app, opts),
        notify,
      }),
    });
    this.plugin.addCommand({
      id: "undo-eml-import",
      name: t("cmd.undoImport.name"),
      callback: () => void runImportUndo({
        app: this.plugin.app,
        pluginId: this.plugin.manifest.id,
        busy: this.busy,
        hashes: { set: (k, v) => { this.zoneHashes[k] = v; }, delete: (k) => { delete this.zoneHashes[k]; } },
        confirm: (opts) => confirmAction(this.plugin.app, opts),
        notify,
        save: () => this.saveSettings(),
      }),
    });

    if (networkFeaturesAvailable()) {
      this.plugin.addCommand({
        id: "send-test-mail",
        name: t("cmd.sendTest.name"),
        callback: () => void this.sendTestMail(notify),
      });
    }

    // Die Befehle am Obsidian-CLI (`mailstone:status` und die Aktionen aus `obsidian/cli.ts`); ohne die API meldet die Kit-Hilfe nichts an.
    const cli = this.cliHost(notify);
    registerCliActions(this.plugin, mailCliActions(cli), { state: () => mailCliState(cli) });
  }

  private cliHost(notify: Notifier): MailCliHost {
    const secrets = obsidianSecretStore(this.plugin.app);
    return {
      busy: this.busy,
      secret: (id) => secrets.get(id),
      transport: () => nodeSocketTransport(),
      imap: imapConnect,
      timers: window,
      syncRun: this.cliSync,
      syncAccount: async (id) => (await this.runSync(notify, true, [id]))[0],
      app: this.plugin.app,
      settings: () => this.settings,
      commandDeps: () => this.commandFlowDeps(),
      runState: () => this.runState,
      syncRunning: () => this.busy.isBusy() || this.cockpitRuns > 0,
      networkFeatures: () => networkFeaturesAvailable(),
      sendReady: () => this.api?.status().ready === true,
      saveTrusted: async (list) => {
        this.settings.trustedSenders = list;
        await this.saveSettings();
      },
    };
  }

  /** Direkt nach dem SendService setzen: sobald das Plugin-Objekt in app.plugins.plugins
   *  auftaucht, soll `api` da sein — ein Konsument darf es nie halb initialisiert antreffen. */
  wireApi(): void {
    this.api = createMailstoneApi({
      unloaded: () => this.entladen,
      accounts: () => this.settings.accounts,
      trusted: () => this.settings.trustedSenders,
      remember: (eintrag: TrustedSender) => {
        // Die Ersetzungs-Regel liegt pur im Kit (`caller-grants`) und ist dort getestet —
        // hier steht nur noch der Seiteneffekt.
        this.settings.trustedSenders = rememberGrant(this.settings.trustedSenders, eintrag);
        void this.saveSettings();
      },
      known: (id) => isPluginEnabled(this.plugin.app, id),
      callerLabel: (id) => pluginName(this.plugin.app, id),
      consent: (opts) => askSendConsent(this.plugin.app, opts, window),
      send: (accountId, msg, opts) => (opts ? this.sendService.send(accountId, msg, opts) : this.sendService.send(accountId, msg)),
      restore: this.restorePort(),
    });
  }

  /** Beim Entladen des Plugins (von `mountMailstone` über `plugin.register` angehängt). */
  unload(): void {
    this.entladen = true;
    // Das Flag allein genuegt nicht: ein offenes Zustimmungs-Modal haengt an keinem
    // Lifecycle und stuende danach weiter da — der Nutzer klickte auf „Senden und immer
    // erlauben" eines Plugins, das es nicht mehr gibt. Der Adapter faengt das inzwischen
    // zwar auch ab (zweite `status()`-Pruefung), aber ein Dialog, der eine Frage stellt,
    // die niemand mehr beantworten kann, gehoert weg.
    closeOpenConsents();
    this.bridge?.unregister();
  }

  /** `data.json` wurde von aussen geschrieben (Obsidian Sync vom anderen Geraet; Kit `external-settings`, dort das Lesen). Gespeichert wird hier nicht. Ohne Neuladen schriebe der naechste
   *  Sync-Takt den Stand aus dem Speicher darueber, und die Aenderung vom anderen Geraet (Konto, Regel, vertrauter Absender) waere weg.
   *  Pruefsummen werden vereinigt (verschiedene Werte bleiben beide; eine dort fehlende bleibt, denn „dort geloescht“ und „dort nie angekommen“ sehen gleich aus, und
   *  eine zu Unrecht verworfene naehme der Zone den Schutz vor dem Ueberschreiben, eine zu Unrecht behaltene laesst sie nur stehen), je Konto gilt der juengere Lauf; der UID-Cache ist nur Beschleunigung und bleibt. Eine
   *  unlesbare oder halbe Datei aendert nichts. */
  reloadSettings(data: Record<string, unknown>): void {
    const raw = data as Partial<PersistedState>;
    if (!isPlainObject(raw.settings)) return;
    // Dieselben Objekte weiterverwenden: Einstellungs-Tab und Dienste halten die Referenz.
    const salt = this.settings.vaultSalt;
    const before = this.settings.accounts.map((a) => ({ id: a.id, hosts: [a.imap.host, a.smtp.host].join("\n") }));
    Object.assign(this.settings, loadSettings(raw.settings));
    // Eine aeltere data.json ohne Salz behaelt das laufende; ein neues entstuende sonst bei jedem Einlesen und verwaiste die Eintraege.
    const without = this.settings.vaultSalt === "";
    const next = ensureVaultSalt(this.settings.vaultSalt || salt, vaultSaltMemory(this.plugin.app, this.plugin.manifest.id, settingsFile(this.plugin)));
    this.settings.vaultSalt = next.salt;
    const secrets = obsidianSecretStore(this.plugin.app);
    this.adoptSecrets(secrets, without || next.restored);
    this.followForeignAccounts(before, salt, secrets);
    // Verschiedene Werte bleiben beide (fremde zuerst, damit zwei Geraete zur Ruhe kommen): welcher zur Notiz passt, haengt davon ab, ob sie
    // selbst schon angekommen ist. `mergeNote` nimmt jeden davon an. Die Liste schrumpft erst, wenn die Zone hier neu geschrieben wird, und das
    // muss nie geschehen; deshalb ist sie auf vier gedeckelt. Beim Kuerzen bleibt der juengste eigene Wert (der zuletzt allein stehende).
    for (const [key, foreign] of Object.entries(raw.zoneHashes ?? {})) {
      const own = this.zoneHashes[key];
      if (own === undefined) { this.zoneHashes[key] = foreign; continue; }
      if (!own.includes(" ")) this.ownZoneHashes.set(key, own);
      const merged = [...new Set([...foreign.split(" "), ...own.split(" ")])];
      const mine = this.ownZoneHashes.get(key);
      const kept = mine === undefined || merged.slice(0, 4).includes(mine) ? merged : [mine, ...merged];
      this.zoneHashes[key] = kept.slice(0, 4).join(" ");
    }
    const ownRuns = this.runState;
    const runs: RunState = { ...ownRuns };
    for (const [id, run] of Object.entries(parseRunState(raw.runState))) {
      if (run.at <= (runs[id]?.at ?? -Infinity)) continue;
      runs[id] = run;
      this.adoptedRuns.add(id);
    }
    this.runState = runs;
    // Der naechste Speicherlauf schreibt, was bei Einstellungen und Pruefsummen von der fremden Datei abweicht. Laufstand und UID-Cache sind je Geraet andere:
    // sie von aussen zu uebernehmen liesse zwei Geraete bei jedem Abgleich schreiben.
    const onDisk = { settings: raw.settings, zoneHashes: raw.zoneHashes ?? {} } as Partial<PersistedState>;
    this.persist.adopt(onDisk, { settings: this.settings, zoneHashes: this.zoneHashes, uidCache: this.uidCache.data(), runState: ownRuns });
    this.status.setVisible(this.settings.showStatusBar);
    this.cockpitChanged.emit("changed", undefined);
    this.settingTab?.update();
  }

  /** Doppelte Kontokennungen trennen und alte Passwort-Eintraege unter die feste Kennung je Konto und Vault legen; `true`, wenn sich die Konten geaendert haben. */
  private adoptSecrets(secrets: SecretStore, restored: boolean): boolean {
    const separated = separateSharedIds(this.settings.accounts);
    this.settings.accounts = separated.accounts;
    for (const account of separated.affected) new Notice(t("notice.sharedAccountId", accountName(account)), 10000);
    const result = adoptAccountSecrets(this.settings, secrets, restored);
    for (const account of result.conflicts) new Notice(t("notice.secretConflict", accountName(account)), 10000);
    return result.changed || separated.affected.length > 0;
  }

  /** Was ein anderes Geraet an den Konten getan hat, wirkt auf die Passwoerter dieses Geraets. Ein dort geloeschtes Konto mit einer alten Kennung (`account-2`) verliert
   *  sein Passwort, weil eine aeltere Fassung sie an das naechste Konto vergibt; eine zufaellige kommt nie wieder, dort bleibt es (Sync spielt auch kurz einen aelteren Stand
   *  ein). Eine Fassung ganz ohne Konten loescht nichts: so sieht eine zurueckgesetzte data.json aus. Wechselt ein Konto den Server, gilt hier noch das alte Passwort:
   *  nur ein Hinweis, denn ein blosser Umzug des Servers sieht genauso aus. */
  private followForeignAccounts(before: readonly { id: string; hosts: string }[], salt: string, secrets: SecretStore): void {
    if (this.settings.accounts.length === 0) return;
    for (const old of before) {
      const now = this.settings.accounts.find((a) => a.id === old.id);
      if (!now) {
        if (/^account-[0-9a-f]{8}$/.test(old.id)) continue;
        try { secrets.delete(accountSecretId({ vaultSalt: salt }, { id: old.id })); } catch { /* best effort, wie beim Loeschen im Einstellungs-Tab; ohne Salz gab es hier keinen eigenen Eintrag */ }
      } else if ([now.imap.host, now.smtp.host].join("\n") !== old.hosts && secrets.has(now.secretId)) {
        new Notice(t("notice.accountServerChanged", accountName(now), now.imap.host || now.smtp.host), 10000);
      }
    }
  }

  /** Schreibt nur bei tatsaechlicher Aenderung — s. createPersister. */
  private readonly persist = createPersister<PersistedState>((state) => this.plugin.saveData(state), {
    without: (s) => ({ ...s, runState: Object.fromEntries(Object.entries(s.runState).map(([id, run]) => [id, { ...run, at: 0 }])) }),
    everyMs: RUN_STAMP_WRITE_MS,
  }, (s) => ({ ...s, runState: Object.fromEntries(Object.entries(s.runState).filter(([id]) => !this.adoptedRuns.has(id))) }));

  async saveSettings(): Promise<void> {
    // uidCache.data() liefert die interne Referenz, keine Kopie — hier nur lesen, nie
    // hineinschreiben, sonst umgeht man die Verwerfungslogik des Caches bei UIDVALIDITY-Wechsel.
    await this.persist({ settings: this.settings, zoneHashes: this.zoneHashes, uidCache: this.uidCache.data(), runState: this.runState } satisfies PersistedState);
    // Hier und nicht nur am Ende von runSync: der Settings-Tab ruft ausschliesslich
    // saveSettings(). Ohne diesen Emit blieb eine offene Ansicht nach dem Anlegen des ersten
    // Kontos im Empty-State stehen — und weil dort auch „Alle synchronisieren" gesperrt ist,
    // gab es keinen Knopf mehr, der ein Re-Render haette ausloesen koennen. Dasselbe galt fuer
    // Umbenennen, Loeschen und den Sync-Schalter.
    // Unbedingt, nicht nur bei tatsaechlichem Schreiben: der Persister vergleicht die
    // Serialisierung von `data.json`, das Cockpit zeigt aber auch `lastRun` — Zustand, der
    // dort gar nicht vorkommt. Ein Re-Render zu viel ist unsichtbar, ein fehlendes nicht.
    this.cockpitChanged.emit("changed", undefined);
  }

  private cockpitHost(notify: Notifier): CockpitHost {
    return createCockpitHost({
      accounts: () => this.settings.accounts,
      runState: () => this.runState,
      lastRun: () => this.lastRun,
      // Beides: der Guard sperrt auch waehrend eines Kommandos (dann darf das Cockpit nicht
      // dazwischenfunken), der Zaehler ueberbrueckt die Luecken zwischen zwei Konten eines Laufs.
      isBusy: () => this.busy.isBusy() || this.cockpitRuns > 0,
      syncNow: (accountId) => { void this.runSync(notify, false, accountId ? [accountId] : undefined); },
      heldMoves: () => this.held.count(),
      moveHeld: () => { void this.moveHeld(notify); },
      // Kit `openPluginSettings` (Divergenz Welle 39): `open()` plus `openTabById`, sonst landete man auf dem ZULETZT benutzten Tab.
      // Ein `false` (kein `app.setting`) bleibt still wie bisher und wie der Kit-eigene Aufruf in `endpoint-source`.
      openSettings: () => { openPluginSettings(this.plugin.app, this.plugin.manifest.id); },
      onChange: (cb) => this.cockpitChanged.on("changed", cb),
    });
  }

  private inboxHost(notify: Notifier, secrets: SecretStore): InboxHost {
    const konto = (id: string): Account | undefined => this.settings.accounts.find((a) => a.id === id);

    // Kein-Geheimnis ist ein Konfigurationsfehler, keiner, den connect() melden kann: dessen
    // Rueckgabetyp ImapConnectResult/ImapConnectWritableResult kennt nur ImapErrorCode, und
    // "no-secret" gehoert nicht dazu (s. InboxActionCode) — deshalb hier abgefangen, BEVOR
    // eine Verbindung ueberhaupt versucht wird. Derselbe Riegel wie SyncService.syncAccount.
    function password(acc: Account): { ok: true; wert: string } | { ok: false; code: InboxActionCode } {
      const w = secrets.get(acc.secretId);
      return w === null ? { ok: false, code: "no-secret" } : { ok: true, wert: w };
    }

    const connectOpts = (acc: Account, pw: string) => ({
      host: acc.imap.host, port: acc.imap.port, tls: acc.imap.tls,
      username: acc.username, password: pw, timers: window,
      ...(isLoopback(acc.imap.host) ? { allowInsecureAuth: true } : {}),
    });

    return createInboxHost({
      accounts: () => this.settings.accounts,
      // Derselbe geteilte Guard wie beim Cockpit — ein zweiter Zaehler wuerde eine zweite,
      // moeglicherweise widerspruechliche Wahrheit ueber "laeuft gerade etwas" fuehren.
      isBusy: () => this.busy.isBusy() || this.cockpitRuns > 0,
      fetchInbox: async (accountId) => {
        const acc = konto(accountId);
        if (!acc) return { ok: false, code: "gone", detail: "Konto nicht mehr vorhanden" };
        const pw = password(acc);
        if (!pw.ok) return { ok: false, code: pw.code, detail: "kein Geheimnis hinterlegt" };
        return fetchInboxCore(
          {
            connect: () => imapConnect(nodeSocketTransport(), connectOpts(acc, pw.wert)),
            busy: this.busy,
            bekannteIds: () => new Set(mailIndex(this.plugin.app, this.settings.profile).keys()),
          },
          { folder: acc.folders.inbox },
        );
      },
      adopt: async (accountId, uid) => {
        const acc = konto(accountId);
        if (!acc) return { ok: false, code: "gone", detail: "Konto nicht mehr vorhanden" };
        const pw = password(acc);
        if (!pw.ok) return { ok: false, code: pw.code, detail: "kein Geheimnis hinterlegt" };
        return adoptMessage(
          // imapConnectWritable, nicht imapConnect: der Sync bleibt lesend, diese Aktion ist
          // der EINZIGE hier erlaubte Weg zu einer schreibfaehigen Sitzung (client.ts:264).
          { connect: () => imapConnectWritable(nodeSocketTransport(), connectOpts(acc, pw.wert)), busy: this.busy },
          { uid, sourceFolder: acc.folders.inbox, targetFolder: acc.folders.allowlist },
        );
      },
      archive: async (accountId, uid) => {
        const acc = konto(accountId);
        if (!acc) return { ok: false, code: "gone", detail: "Konto nicht mehr vorhanden" };
        const pw = password(acc);
        if (!pw.ok) return { ok: false, code: pw.code, detail: "kein Geheimnis hinterlegt" };
        return archiveMessage(
          { connect: () => imapConnectWritable(nodeSocketTransport(), connectOpts(acc, pw.wert)), busy: this.busy },
          { uid, sourceFolder: acc.folders.inbox, targetFolder: acc.folders.archive },
        );
      },
      confirmMove: (kind, zielordner) => confirmAction(this.plugin.app, { message: t(`inbox.confirm.${kind}`, zielordner) }),
      targetFolder: (accountId, kind) => {
        const acc = konto(accountId);
        if (!acc) return "";
        return kind === "adopt" ? acc.folders.allowlist : acc.folders.archive;
      },
      // Pruefstelle 1 (Spec § 4, dieselbe Logik wie beim Kommando in checkCallback oben):
      // die dritte Zeilen-Aktion fehlt ganz, statt ausgegraut dazustehen, wenn TaskNotes nicht
      // erreichbar ist.
      taskNotesAvailable: () => readTaskNotesApi(this.plugin.app) !== null,
      createTask: async (accountId, uid, mailId) => {
        const acc = konto(accountId);
        if (!acc) return { kind: "error", code: "gone", adopted: false };
        const pw = password(acc);
        if (!pw.ok) return { kind: "error", code: pw.code, adopted: false };
        const kette = await createTaskFromInbox(
          {
            // imapConnectWritable, nicht imapConnect: dieselbe Begruendung wie bei adopt oben —
            // schreibfaehige Sitzungen entstehen NUR ueber diesen Weg.
            connect: () => imapConnectWritable(nodeSocketTransport(), connectOpts(acc, pw.wert)),
            busy: this.busy,
            // Fix-Runde 1, Important 3: NICHT direkt `syncService.syncAccount` — nur `runSync`
            // persistiert Zone-Hashes/UID-Cache im `finally` (main.ts runSync-Kommentar). Ohne
            // diesen Weg blieben auf dem sync-timeout-Pfad geschriebene Notizen unpersistiert
            // und gaelten beim naechsten Lauf als fremd editiert. Nebengewinn: das Cockpit
            // zeigt die bis zu 30s laufende Kette als "laeuft" an (cockpitRuns).
            syncAccount: (id) => this.runSync(notify, false, [id]),
            // Fix-Runde 1, Minor 4+5: gezielte Suche mit Abbruch beim Treffer statt eines
            // vollen Index-Aufbaus pro Poll-Tick, und auf beiden Seiten normalisiert — sonst
            // triff eine von Hand mit spitzen Klammern geschriebene `mail_id` nie.
            notePathFor: (id) => findNotePathForMailId(this.plugin.app, this.settings.profile, id),
            pollUntil: pollUntil(window),
          },
          { uid, sourceFolder: acc.folders.inbox, targetFolder: acc.folders.allowlist, accountId, mailId },
        );
        if (!kette.ok) return { kind: "error", code: kette.code, adopted: kette.adopted };
        // Ab hier ist die Notiz da — derselbe Kommando-Weg wie im Notiz-Fall (Formular +
        // Vorschau), kein zweiter Formular- und Fehlerpfad (Task-Brief).
        return this.runCreateTaskForNote(kette.notePath, notify);
      },
      // Die Notiz entsteht im Sync, nicht in der Aktion (Spec § 4) — nach einem erfolgreichen
      // Uebernehmen also einen (nicht-stillen) Lauf fuer GENAU dieses Konto anstossen. Die
      // Zusage wird durchgereicht (nicht `void`): der Host wartet auf sie, bevor er selbst neu
      // laedt (I1) — `runSync` gibt sie ohnehin bereits zurueck.
      syncNow: (accountId) => this.runSync(notify, false, [accountId]).then(() => undefined),
      // Fix-Runde 1, Important 2: die dritte Zeilen-Aktion (Task 6) kann Codes aus dem
      // Kommando-Weg durchreichen (`error.command.*`), nicht nur InboxActionCode-Werte
      // (`inbox.error.*`) — ein Punkt im Code heisst "bereits vollstaendig qualifiziert".
      notifyError: (code) => notify.error(code.includes(".") ? code : `inbox.error.${code}`),
      openSettings: () => { openPluginSettings(this.plugin.app, this.plugin.manifest.id); },
      // "synced" UND "changed": ein Sync ohne inhaltliche Aenderung (synced) kann trotzdem
      // den imVault-Status einer Zeile veraendert haben (Notiz woanders geloescht+neu erkannt),
      // "changed" feuert dagegen nur bei tatsaechlich ausgefuehrten NotePlans (Spec § 8).
      onChange: (cb) => {
        const ab1 = this.syncEvents.on("synced", () => cb());
        const ab2 = this.syncEvents.on("changed", () => cb());
        return () => { ab1(); ab2(); };
      },
    });
  }

  private hashStore(): ZoneHashStore {
    return { get: (k) => this.zoneHashes[k] ?? null, set: (k, v) => { this.zoneHashes[k] = v; } };
  }

  /** Der Abruf von Originalen vom Server (A6) braucht die Socket-Schicht und steht deshalb nur am Desktop bereit (sonst `null`).
   *  Lesende Sitzung (`imapConnect`), nie schreibend. */
  private originalsDeps(busy: BusyGuard): FetchOriginalDeps | null {
    if (!networkFeaturesAvailable()) return null;
    const secrets = obsidianSecretStore(this.plugin.app);
    return {
      accounts: () => this.settings.accounts.map((a) => ({ id: a.id, label: accountName(a), folders: { allowlist: a.folders.allowlist, archive: a.folders.archive } })),
      connect: async (o) => {
        const acc = this.settings.accounts.find((a) => a.id === o.id);
        if (!acc) return { ok: false, code: "connect", detail: "Konto nicht mehr vorhanden" };
        const pw = secrets.get(acc.secretId);
        if (pw === null) return { ok: false, code: "no-secret", detail: "kein Geheimnis hinterlegt" };
        return imapConnect(nodeSocketTransport(), {
          host: acc.imap.host, port: acc.imap.port, tls: acc.imap.tls,
          username: acc.username, password: pw, timers: window,
          ...(isLoopback(acc.imap.host) ? { allowInsecureAuth: true } : {}),
        });
      },
      busy,
    };
  }

  /** Die Deps des Kommando-Ablaufs. Auf Mobile fehlt `fetchOriginal`, und buildContext meldet `original-desktop-only`. */
  private commandFlowDeps(): CommandFlowDeps {
    const originals = this.originalsDeps(this.busy);
    return {
      app: this.plugin.app,
      profile: () => this.commandProfile(),
      hashes: this.hashStore(),
      now: () => new Date(),
      pseudonymize: this.pseudonymizePort(),
      restore: this.restorePort(),
      ...(originals ? { fetchOriginal: (req) => fetchOriginal(originals, req) } : {}),
    };
  }

  private commandExecuteDeps(): CommandExecuteDeps {
    return {
      // Derselbe Guard wie der SyncService: ein laufender Sync und ein Kommando schliessen
      // einander aus.
      busy: this.busy,
      notes: vaultPlanExecutor(this.plugin.app, this.hashStore()),
      writeAttachment: writeAttachment(this.plugin.app),
      trash: trashEml(this.plugin.app),
      openExternal: (url: string) => { window.open(url); },
      createTask: (req) => createTaskViaBridge(this.plugin.app, req),
    };
  }

  /** Faehrt ein Kommando und meldet das Ergebnis. Ein Abbruch durch den Nutzer meldet
   *  nichts — er weiss, dass er abgebrochen hat. Die Zone-Hashes werden auch nach einem
   *  Fehlschlag persistiert (dieselbe Begruendung wie beim Import- und beim Sync-Kommando:
   *  sonst gilt eine geschriebene Notiz beim naechsten Lauf als fremd editiert). */
  /** `file`: fehlt er, gilt die aktive Notiz (Palette); `null` heisst „ohne Ziel-Notiz“ (vault-weiter Knopf in den Einstellungen). */
  private async runMailCommand(descriptor: CommandDescriptor, notify: Notifier, file?: TFile | null): Promise<void> {
    let outcome: RunResult;
    try {
      outcome = await safeRunCommand(() => runCommand(
        this.commandFlowDeps(),
        this.commandExecuteDeps(),
        descriptor,
        file, // undefined greift auf den Standard von runCommand zurueck (aktive Notiz)
      ));
    } finally {
      await this.saveSettings();
    }
    if (outcome.kind === "cancelled") return;
    if (outcome.kind === "error") { notify.error(errorKey(outcome.code), ...(outcome.detail !== undefined ? [outcome.detail] : [])); return; }
    const r = outcome.result;
    if (!r.ok) { notify.error(errorKey(r.code)); return; }
    if (!suppressDoneNotice(r)) notify.info("notice.command.done", r.created + r.updated, r.skipped.length);
    const staleSkips = staleSkipCount(r.skipped);
    if (staleSkips > 0) notify.info("notice.command.staleSkip", staleSkips);
    if (r.attachmentPath) notify.info("notice.command.attachment", r.attachmentPath);
    if (r.trashed !== undefined) notify.info("notice.command.trashed", r.trashed);
    const taskNotice = taskCreatedNotice(r);
    if (taskNotice) notify.info(taskNotice.key, ...taskNotice.args);
  }

  /** Task 6, letzter Schritt der Posteingangs-Kette: die Notiz ist jetzt da — ab hier ist der
   *  Weg identisch zum Notiz-Fall (`mail.createTask` aus der Befehlspalette), deshalb wird er
   *  nicht zweimal gebaut.
   *
   *  Fix-Runde 1, Important 1: die Notiz wird NICHT mehr geoeffnet — der Nutzer hat "Aufgabe
   *  erstellen" geklickt, nicht "Notiz oeffnen", und ein ungefragt umgeschalteter Hauptbereich
   *  ist eine Nebenwirkung, die niemand bestellt hat. Statt dessen bekommt `runCommand()` die
   *  Ziel-Notiz explizit als vierten Parameter: ohne den Parameter waere die aktive View beim
   *  Klick die `MailstoneView` selbst (keine FileView), und `getActiveFile()` griffe auf
   *  Obsidians "zuletzt aktive Datei"-Fallback zurueck — trifft der die falsche Notiz, entstuende
   *  eine Aufgabe mit `noteLink` auf die falsche Mail, ohne Fehlermeldung (appliesTo() ist fuer
   *  jede Mail-Notiz true). */
  private async runCreateTaskForNote(notePath: string, notify: Notifier): Promise<CreateTaskOutcome> {
    const file = this.plugin.app.vault.getFileByPath(notePath);
    if (!file) return { kind: "error", code: "error.command.not-applicable", adopted: true };
    let outcome: RunResult;
    try {
      outcome = await safeRunCommand(() => runCommand(
        this.commandFlowDeps(),
        this.commandExecuteDeps(),
        CREATE_TASK_COMMAND,
        file,
      ));
    } finally {
      await this.saveSettings();
    }
    if (outcome.kind === "cancelled") return { kind: "cancelled" };
    // Fix-Runde 1, Important 2: diese Codes sind CommandErrorCode/CommandExecuteResult-Werte,
    // keine InboxActionCode-Werte — `strings.ts` fuehrt sie unter `error.command.*`, nicht
    // unter `inbox.error.*`. Der volle, bereits qualifizierte Schluessel geht durch bis zum
    // Host, dessen `notifyError` einen Punkt im Code als "schon qualifiziert" erkennt.
    if (outcome.kind === "error") return { kind: "error", code: errorKey(outcome.code), adopted: true };
    const r = outcome.result;
    if (!r.ok) return { kind: "error", code: `error.command.${r.code}`, adopted: true };
    const taskNotice = taskCreatedNotice(r);
    if (taskNotice) notify.info(taskNotice.key, ...taskNotice.args);
    return { kind: "done" };
  }

  /** Ein Takt des Weckers: nur die faelligen Konten, und die Faelligkeit wird bei jedem Schlag
   *  frisch aus den Einstellungen bestimmt. Der Zeitstempel wird VOR dem Lauf gesetzt und auch
   *  dann, wenn das Konto scheitert — sonst versuchte ein dauerhaft unerreichbares Konto es bei
   *  jedem Takt erneut, statt in seinem eigenen Intervall zu bleiben. */
  private async runDueSyncs(notify: Notifier, lastRun: Record<string, number>): Promise<void> {
    const due = dueAccounts(this.settings.accounts, lastRun, Date.now());
    if (due.length === 0) return;
    const vorher = new Map(due.map((id) => [id, lastRun[id]]));
    const now = Date.now();
    for (const id of due) lastRun[id] = now;
    const results = await this.runSync(notify, true, due);
    // `busy` heisst, dass ein anderer Lauf die Sperre hielt — dieses Konto wurde also gar nicht
    // synchronisiert. Es als "gerade gelaufen" zu buchen kostete es ein volles Intervall, obwohl
    // nichts geschehen ist; der Stempel wird deshalb zurueckgenommen.
    for (const r of results) {
      if (r.ok || r.code !== "busy") continue;
      const alt = vorher.get(r.accountId);
      if (alt === undefined) delete lastRun[r.accountId];
      else lastRun[r.accountId] = alt;
    }
  }

  /** Die Deps des Stapels ueber den Bestand. Der Abruf der Originale bekommt einen eigenen Guard: den des Plugins haelt der Lauf selbst. */
  private backlogDeps(notify: Notifier): BacklogDeps {
    const originals = this.originalsDeps(createBusyGuard());
    return {
      app: this.plugin.app,
      pluginId: this.plugin.manifest.id,
      profile: () => this.commandProfile(),
      hashes: { ...this.hashStore(), delete: (k) => { delete this.zoneHashes[k]; } },
      now: () => new Date(),
      port: batchPort(this.plugin.app, this.settings.profile.pseudonymize, { strings: { lang: getLang() } }),
      ...(originals ? { openOriginals: () => openOriginals(originals) } : {}),
      busy: this.busy,
      pending: this.backlogPending,
      notify,
      confirmPreview: (preview) => new BacklogPreviewModal(this.plugin.app, preview, {
        removeEml: t("cmd.mail.removeEml.title"),
        undo: t("cmd.undoBacklog.name"),
        discard: t("cmd.discardBacklog.name"),
        folder: backupFolder(this.plugin.app, this.plugin.manifest.id),
      }).confirm(),
      confirmReview: (count) => confirmAction(this.plugin.app, { title: t("backlog.review.title"), message: t("backlog.review.ask", count), confirmLabel: t("backlog.review.now"), cancelLabel: t("backlog.review.later") }),
      progress: noticeProgress,
      save: () => this.saveSettings(),
      // „Wartende Mails pruefen“ gibt es nur am Desktop; mobil nimmt ein neuer Lauf die Wartenden wieder auf.
      laterCommand: t(networkFeaturesAvailable() ? "cmd.checkWaiting.name" : "cmd.pseudonymizeExisting.name"),
    };
  }

  /** Ein Durchgang ueber den Bestand; ein Wurf wird eine Meldung. Protokolliert wird nur die Art des Fehlers: sein Text kann Mailinhalt tragen. */
  private async runBacklog(run: () => Promise<BacklogOutcome>, notify: Notifier): Promise<void> {
    try {
      await run();
    } catch (e) {
      console.warn("[mailstone] pseudonymize backlog failed:", e instanceof Error ? e.constructor.name : typeof e);
      notify.error("backlog.failed", t("cmd.undoBacklog.name"));
    }
  }

  private backlogCommand(notify: Notifier): { id: string; name: string; checkCallback: (checking: boolean) => boolean } {
    return {
      id: "pseudonymize-existing-mails",
      name: t("cmd.pseudonymizeExisting.name"),
      checkCallback: (checking: boolean): boolean => {
        if (this.settings.profile.pseudonymize === "off") return false;
        if (!checking) void this.runBacklog(() => runPseudonymizeBacklog(this.backlogDeps(notify)), notify);
        return true;
      },
    };
  }

  /** „Wartende Mails pruefen“: erst die auf dem Server (Sync mit Prueffenster), dann die vorgemerkten Notizen des Bestands. */
  private async checkWaiting(notify: Notifier): Promise<void> {
    const synced = await this.runSync(notify, false, undefined, true);
    // Ist der Guard belegt, hat der Sync das schon gemeldet; der Bestand saehe denselben Guard und meldete es noch einmal.
    if (synced.some((r) => !r.ok && r.code === "busy")) return;
    if (this.backlogPending.size > 0) await this.runBacklog(() => reviewPendingBacklog(this.backlogDeps(notify)), notify);
  }

  /** Der Befehl „Wartende Mails pruefen“ (A5, Schritt 4b): derselbe Lauf wie „Synchronisieren“ (gleicher Busy-Guard, dieselbe Notice), aber
   *  mit `interactive: true`, damit der Pseudonymizer das Pruefenster fuer die wartenden Mails oeffnen darf. Der Wecker und der normale Befehl
   *  fragen nie. Als Methode statt im onload(), damit der Befehl testbar ist. */
  private waitingCommand(notify: Notifier): { id: string; name: string; checkCallback: (checking: boolean) => boolean } {
    return {
      id: "check-waiting-mails",
      name: t("cmd.checkWaiting.name"),
      checkCallback: (checking: boolean): boolean => {
        if (!waitingCheckAvailable(this.settings.profile.pseudonymize)) return false;
        if (!checking) void this.checkWaiting(notify);
        return true;
      },
    };
  }

  /** Knopf in der Seitenleiste und Befehl „Auf dem Server umgezogene Mails verschieben“: Obsidian fragt dabei je verlinkter Datei nach den Links. */
  private async moveHeld(notify: Notifier): Promise<void> {
    const r = await this.held.run();
    if (r === "busy") { notify.error("error.sync.busy"); return; }
    this.lastHeld = this.held.count();
    if (r.failed > 0) notify.error("notice.held.failed", r.moved, r.failed, r.file ?? "");
    else if (r.moved > 0) notify.info(`notice.held.done.${r.moved === 1 ? "one" : "many"}`, r.moved);
  }

  private moveHeldCommand(notify: Notifier): { id: string; name: string; checkCallback: (checking: boolean) => boolean } {
    return {
      id: "move-relocated-mails",
      name: t("cmd.moveHeld.name"),
      checkCallback: (checking: boolean): boolean => {
        if (this.held.count() === 0) return false;
        if (!checking) void this.moveHeld(notify);
        return true;
      },
    };
  }

  /** `silent` = Intervall-Lauf: kein Notice bei Erfolg, nur bei Fehlern — sonst poppt alle
   *  fuenf Minuten eine Meldung auf. Der Nutzer sieht das Ergebnis in der Statusleiste.
   *  `only` schraenkt auf bestimmte Konten ein (der Wecker uebergibt die faelligen, das Cockpit
   *  das angeklickte) und laeuft dann OHNE `sync.enabled`-Filter; ohne Angabe laufen alle
   *  aktivierten. Die Auswahl selbst trifft `syncTargets`, dort steht auch die Begruendung. */
  private async runSync(notify: Notifier, silent = false, only?: readonly string[], interactive = false): Promise<SyncRunResult[]> {
    const ziele = syncTargets(this.settings.accounts, only);
    if (ziele.length === 0) { if (!silent) notify.info("notice.sync.noAccounts"); return []; }
    this.status.set(t("status.sync.running"));
    // Der Lauf beginnt SICHTBAR: der BusyGuard wird erst in syncAccount belegt und im finally
    // dort wieder freigegeben — beim Render ist er darum immer frei, und der is-checking-
    // Indikator waere unerreichbar. Ein eigener Zaehler statt eines Bools, weil ein Takt des
    // Weckers und ein Handlauf sich ueberlappen koennen: das `finally` des inneren Laufs
    // loeschte sonst die Anzeige des aeusseren.
    this.cockpitRuns += 1;
    this.cockpitChanged.emit("changed", undefined);
    try {
      // Nacheinander, nie parallel gegen denselben Vault — dieselbe Zusage, die `syncAll` im
      // SyncService gibt. Eine Schleife fuer BEIDE Faelle statt syncAll() im einen Zweig: die
      // Auswahl der Konten trifft damit an EINER Stelle `syncTargets` und ist dort pruefbar,
      // statt sich auf zwei Filter in zwei Modulen zu verteilen — genau die Aufteilung, aus der
      // Befund 2 entstand.
      const results: SyncRunResult[] = [];
      // `interactive` (A5, „Wartende Mails pruefen“) erlaubt dem Pseudonymizer sein Pruefenster; ohne Angabe bleibt der Aufruf wie vor A5.
      for (const id of ziele) results.push(await (interactive ? this.syncService.syncAccount(id, { interactive: true }) : this.syncService.syncAccount(id)));
      for (const r of results) if (!r.ok && !(silent && r.code === "busy")) notify.error(`error.sync.${r.code}`);
      // Scheitern ALLE aktivierten Konten, feuert kein "synced"-Event — die Statusleiste
      // bliebe sonst dauerhaft bei "synchronisiert…" stehen (Fund Fix-Runde 1).
      const failureStatus = syncFailureStatus(results, silent);
      if (failureStatus) this.status.set(failureStatus);
      const { notices, detachSkipped } = syncNotices(results, silent, this.lastDetachSkipped);
      for (const n of notices) notify.info(n.key, ...n.args);
      this.lastDetachSkipped = detachSkipped;
      const held = this.held.count();
      if (held > (silent ? this.lastHeld : 0)) notify.info(`notice.held.waiting.${held === 1 ? "one" : "many"}`, held);
      this.lastHeld = held;
      this.runState = recordRun(this.runState, results, Date.now());
      for (const r of results) if (r.ok || r.code !== "busy") this.adoptedRuns.delete(r.accountId);
      return results;
    } finally {
      this.cockpitRuns -= 1;
      // Zone-Hashes und UID-Cache muessen auch nach einem Abbruch persistiert sein — sonst
      // gilt jede geschriebene Notiz beim naechsten Lauf als fremd editiert (dieselbe
      // Begruendung wie beim Import-Kommando aus M1). Der Emit fuers Cockpit steckt darin —
      // ein eigener waere ein zweites Re-Render fuer dieselbe Aenderung.
      await this.saveSettings();
    }
  }

  private async sendTestMail(notify: { info(key: string, ...a: (string | number)[]): void; error(key: string, ...a: (string | number)[]): void }): Promise<void> {
    const withIdentities = this.settings.accounts.filter((a) => a.identities.length > 0);
    if (withIdentities.length === 0) {
      new Notice(t("error.send.no-accounts"));
      return;
    }

    let accountId: string;
    let identityId: string;
    if (withIdentities.length === 1) {
      const acc = withIdentities[0];
      if (!acc) return; // unreachable (Laenge oben geprueft), macht noUncheckedIndexedAccess still.
      const identity = acc.identities.find((i) => i.id === acc.defaultIdentityId) ?? acc.identities[0];
      if (!identity) return; // unreachable: withIdentities filtert identities.length > 0.
      accountId = acc.id;
      identityId = identity.id;
    } else {
      const rows = transportAccounts(withIdentities);
      // Teilstring ueber Name und Adresse (eigener Filter statt unscharfer Suche); Abbruch = null.
      const picked = await pickItem(this.plugin.app, {
        items: (query) => {
          const q = query.toLowerCase();
          return rows.filter((r) => r.label.toLowerCase().includes(q) || r.address.toLowerCase().includes(q));
        },
        itemText: (row) => row.label,
        placeholder: t("sendTest.pick.placeholder"),
      });
      if (!picked) return;
      const split = splitTransportId(picked.id);
      if (!split) return;
      accountId = split.accountId;
      identityId = split.identityId;
    }

    const resolved = resolveSender(this.settings.accounts, accountId, identityId);
    if (!resolved.ok) {
      notify.error(`error.send.${resolved.code}`);
      return;
    }

    const result = await this.sendService.send(accountId, {
      from: identityId,
      to: [resolved.identity.address],
      subject: "Mailstone test",
      text: `Mailstone test ${new Date().toISOString()}`,
    });
    if (result.ok) notify.info("notice.sendTest.ok", result.messageId);
    else notify.error(`error.send.${result.code}`);
  }
}

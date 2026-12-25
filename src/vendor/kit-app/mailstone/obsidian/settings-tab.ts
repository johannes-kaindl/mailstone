// vendored from obsidian-kit@0.169.0, src/apps/mailstone/obsidian/settings-tab.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import {
  Notice,
  Platform,
  PluginSettingTab,
  type App,
  type Plugin,
  type Setting,
  type SettingDefinitionItem,
  type SettingDefinitionList,
  type SettingGroupItem,
  type TextComponent,
} from "obsidian";
import { getLang, t } from "../../../code-kit/i18n";
import { confirmAction, applyDestructive } from "../../../kit-obsidian/confirm";
import { accountName, newAccount, onCreateInvalidValues, type Account, type MailstoneSettings } from "../core/settings";
import type { SecretStore } from "../../../code-kit/secrets";
import type { SocketTransport } from "../../../code-kit/socket-transport";
import { effectiveFollowField, followFieldProblem, inheritFieldProblem, threadFieldProblem } from "../core/thread/field";
import { tokenPatternProblem } from "../core/thread/token";
import { transportAccounts } from "../core/send/imip";
import type { TrustedSender } from "../core/api/types";
import { latestSuccessfulSyncAt, type RunState } from "../core/sync/run-state";
import { accountSecretId } from "./account-secrets";
import { AccountModal } from "./modals/account-modal";
import { pluginName } from "./plugin-api";
import { githubHelpUrls } from "../../../kit-obsidian/help-setting";
import { installSettingsOverviewRefresh, settingsOverviewDefinitions, type SettingsArea } from "../../../kit-obsidian/settings-overview";
import { openSidebarOnStartupSettingDefinition } from "../../../kit-obsidian/sidebar-view";
import { buildSegmentedControl } from "../../../kit-obsidian/segmented-control";
import { effectiveSaveEml, isPseudonymizing, type FmVal } from "../core/mirror/profile";
import { isPseudonymizeMode, type PseudonymizeMode } from "../../../kit/pseudonymize-mode";
import { VAULT_TARGET, type CommandDescriptor } from "../core/commands/types";
import { RECOMPUTE_THREADS_COMMAND } from "../core/commands/recompute-threads";
import { REMOVE_EML_COMMAND } from "../core/commands/remove-eml";
import { trDescription, trTitle } from "./command-i18n";
import { statusBarEnabled, statusBarSettingDefinition } from "../../../kit-obsidian/status-bar-item";
import { forgetGrant } from "../../../kit/caller-grants";

/** So lange ruht die Eingabe im Feld der Kennung, bevor der Ausdruck geprueft und gespeichert wird. */
const TOKEN_PAUSE_MS = 400;

/** Was der Tab vom Plugin braucht — als Interface, damit Tests eine Attrappe geben können
 *  (Muster aus calendar-notes/src/obsidian/settings-tab.ts, dortiges `SettingsHost`). */
export interface SettingsHost {
  settings: MailstoneSettings;
  saveSettings(): Promise<void>;
  secrets: SecretStore;
  /** Fabrik statt Instanz: der Verbindungstest im Konto-Editor bekommt einen frischen Transport. */
  transport(): SocketTransport;
  /** Fuer den Sync-Stand-Hinweis auf Mobile (Welle 7) — Sync laeuft nur am Desktop. */
  runState(): RunState;
  /** Der Schalter „Statusleiste“: legt den Eintrag an oder haengt ihn ab (der Wert steht danach in `settings.showStatusBar`). */
  setStatusBarVisible(on: boolean): void;
  /** Fuehrt einen vault-weiten Befehl aus (Knopf unter seiner Einstellung): derselbe Weg wie aus der Palette, mit Vorschau. */
  runVaultCommand(descriptor: CommandDescriptor): void;
}

/** M1: Ordner, Jahr-Unterordner, Dateiname-Template, Sprache. M2: Konten (Accounts-Liste +
 *  `AccountModal`). Deklarativ (`getSettingDefinitions()`) — kein
 *  `display()`-Fallback, s. calendar-notes/src/obsidian/settings-tab.ts (Kopfkommentar dort): ein
 *  zusaetzliches `display()` neben `getSettingDefinitions()` waere selbst eine Scanner-Warnung
 *  (`obsidianmd/settings-tab/no-deprecated-display`). Der Ordner-Wert nutzt den nativen
 *  `folder`-Control-Typ (eigener Vault-Ordner-Suggester, seit 1.13.0) statt der vendorten
 *  `FolderSuggest` — die deklarative API bringt die Autocomplete-Fähigkeit bereits mit.
 *
 *  Die Konten-Liste selbst bleibt bewusst schlank (Label/Host/Identitaeten-Zahl + Bearbeiten/
 *  Entfernen) — alle Detailfelder (IMAP/SMTP, Identitaeten, Ordner, Sync, Passwort, SMTP-Test)
 *  leben im `AccountModal` (imperativ; die `settings-tab/prefer-setting-definitions`-Regel des
 *  Store-Scanners betrifft nur diesen Tab, nicht Modals). */
export class MailstoneSettingTab extends PluginSettingTab {
  /** Zaehlt die Eingaben in das Feld der Kennung: nur die letzte nach einer Tipp-Pause wird geprueft und gespeichert. */
  private tokenTurn = 0;

  constructor(
    app: App,
    plugin: Plugin,
    private readonly host: SettingsHost,
  ) {
    super(app, plugin);
    // Kurzwert und Warnzeichen der Unterseiten ziehen nach, wenn ein gespeicherter Wert sie ändert.
    installSettingsOverviewRefresh(this, () => this.areas(), plugin);
  }

  /** Text fuer den Sync-Stand-Hinweis: Sync/Versand/Posteingang laufen nur am Desktop
   *  (Welle 7), diese Zeile sagt auf Mobile, wie aktuell die angezeigten Notizen sind. */
  private lastSyncDesc(): string {
    const at = latestSuccessfulSyncAt(this.host.runState());
    return at === null ? t("settings.lastSync.never") : t("settings.lastSync.value", new Date(at).toLocaleString());
  }

  /** Beschreibung der Zeile „Anhänge im Anhangordner speichern“: wie `saveEmlDesc` mit dem Hinweis bei Pseudonymisieren (A5). */
  private saveAttachmentsDesc(): string {
    const base = t("settings.saveAttachments.desc");
    return isPseudonymizing(this.host.settings.profile) ? `${base} ${t("settings.saveAttachments.pseudonymized")}` : base;
  }

  /** Beschreibung der Zeile „Original als .eml speichern“: mit eingeschaltetem Pseudonymisieren kommt der Hinweis dazu, dass der Wert
   *  gespeichert bleibt und nicht wirkt (A5). */
  private saveEmlDesc(): string {
    const base = t("settings.saveEml.desc");
    return isPseudonymizing(this.host.settings.profile) ? `${base} ${t("settings.saveEml.pseudonymized")}` : base;
  }

  /** Der Schalter „Pseudonymisieren“ (A5): drei Stellungen als Segment-Schalter (UI-STANDARD §8). */
  private renderPseudonymize(setting: Setting): void {
    setting.setName(t("settings.pseudonymize")).setDesc(t("settings.pseudonymize.desc"));
    buildSegmentedControl<PseudonymizeMode>(setting.controlEl, {
      options: [
        { value: "off", label: t("settings.pseudonymize.off") },
        { value: "if-available", label: t("settings.pseudonymize.ifAvailable") },
        { value: "required", label: t("settings.pseudonymize.required") },
      ],
      value: this.host.settings.profile.pseudonymize,
      ariaLabel: t("settings.pseudonymize"),
      onChange: (v) => { void this.setControlValue("profile.pseudonymize", v); },
    });
  }

  // ── Die eine Wahrheit ────────────────────────────────────────────────────
  getSettingDefinitions(): SettingDefinitionItem[] {
    return settingsOverviewDefinitions({
      // UI-STANDARD §8: die Hilfe-Zeile steht vor jedem Bereich (die Übersicht setzt sie an den Anfang).
      help: {
        ...githubHelpUrls("mailstone"),
        texts: {
          name: t("settings.help.name"),
          desc: t("settings.help.desc"),
          openDocs: t("settings.help.openDocs"),
          reportIssue: t("settings.help.reportIssue"),
        },
      },
      areas: this.areas(),
      lang: getLang() === "de" ? "de" : "en",
      // Zeile „Aufbau der Einstellungen“ in der Darstellung; ein Wert des Settings Assistant geht vor.
      layout: {
        tab: this,
        value: () => this.host.settings.settingsLayout,
        onChange: async (value) => {
          const before = this.host.settings.settingsLayout;
          this.host.settings.settingsLayout = value;
          // Scheitert das Speichern, gilt weiter der gespeicherte Stand (der Baustein meldet den Fehler und zeichnet neu).
          try { await this.host.saveSettings(); } catch (e) { this.host.settings.settingsLayout = before; throw e; }
        },
      },
    });
  }

  /** Die Bereiche der Seite (Einstellungs-Angleichung Runde 2): Fachbereiche zuerst, dann fest Ablage · Darstellung · Verbindung · Erweitert. 25 Zeilen, also je Bereich eine Unterseite. */
  private areas(): SettingsArea[] {
    return [
      {
        kind: "fach", name: t("settings.area.threads"), desc: t("settings.area.threads.desc"),
        items: [
      {
        name: t("settings.threadField"),
        desc: t("settings.threadField.desc"),
        control: { type: "text", key: "profile.threadField" },
      },
      ...this.threadHint(this.threadFieldHint()),
      this.vaultCommandRow(RECOMPUTE_THREADS_COMMAND),
      {
        name: t("settings.threadTokenPattern"),
        desc: t("settings.threadTokenPattern.desc"),
        control: { type: "text", key: "profile.threadTokenPattern" },
      },
      ...this.threadHint(this.threadTokenHint()),
      {
        name: t("settings.followField"),
        desc: t("settings.followField.desc"),
        control: { type: "text", key: "profile.followField" },
      },
      ...this.threadHint(this.followFieldHint()),
      { name: t("settings.inheritFields"), desc: t("settings.inheritFields.desc") },
      this.inheritFieldsGroup(),
      ...this.inheritFieldHints().map((text) => ({ name: t("settings.threadHint"), desc: text })),
      // SettingDefinitionList kennt keinen eigenen `desc` (nur `heading`) — die Erklaerung
      // steht deshalb als eigene Info-Zeile direkt davor, die Liste selbst bleibt ohne Heading.
      { name: t("settings.taskPreset"), desc: t("settings.taskPreset.desc") },
      this.taskPresetGroup(),
      {
        name: t("settings.serverMarkers"),
        desc: t("settings.serverMarkers.desc"),
        control: { type: "toggle", key: "profile.serverMarkers" },
      },
      {
        name: t("settings.keywordNames"),
        desc: t("settings.keywordNames.desc"),
        control: { type: "textarea", key: "profile.keywordNames" },
      },
        ],
      },
      {
        kind: "fach", name: t("settings.area.privacy"), desc: t("settings.area.privacy.desc"),
        items: [
      {
        name: t("settings.pseudonymize"),
        desc: t("settings.pseudonymize.desc"),
        render: (setting: Setting) => { this.renderPseudonymize(setting); },
      },
      // SettingDefinitionList kennt keinen eigenen `desc` — dieselbe Loesung wie beim
      // taskPreset direkt darueber: die Erklaerung steht als eigene Info-Zeile davor.
      { name: t("settings.trusted"), desc: t("settings.trusted.desc") },
      this.trustedSendersGroup(),
        ],
      },
      {
        kind: "storage",
        items: [
      {
        name: t("settings.folder"),
        desc: t("settings.folder.desc"),
        control: { type: "folder", key: "profile.folder", includeRoot: true },
      },
      {
        name: t("settings.yearSubfolder"),
        control: { type: "toggle", key: "profile.yearSubfolder" },
      },
      {
        name: t("settings.filename"),
        desc: t("settings.filename.desc"),
        control: { type: "text", key: "profile.filename" },
      },
      {
        name: t("settings.saveEml"),
        desc: this.saveEmlDesc(),
        control: { type: "toggle", key: "profile.saveEml" },
      },
      // Wie in der Palette nur, solange keine .eml mehr entsteht (`appliesTo` des Befehls).
      ...(REMOVE_EML_COMMAND.appliesTo({ profile: this.host.settings.profile, target: VAULT_TARGET, frontmatter: {} }) ? [this.vaultCommandRow(REMOVE_EML_COMMAND)] : []),
      {
        name: t("settings.saveAttachments"),
        desc: this.saveAttachmentsDesc(),
        control: { type: "toggle", key: "profile.saveAttachments" },
      },
      {
        name: t("settings.attachmentNoteFolder"),
        desc: t("settings.attachmentNoteFolder.desc"),
        control: { type: "toggle", key: "profile.attachmentNoteFolder" },
      },
        ],
      },
      {
        kind: "appearance",
        items: [
      statusBarSettingDefinition({
        value: statusBarEnabled(this.host.settings.showStatusBar),
        strings: { lang: getLang() },
        onChange: async (v) => {
          this.host.settings.showStatusBar = v;
          this.host.setStatusBarVisible(v);
          await this.host.saveSettings();
        },
      }),
          // D2: die eine Zeile aus dem Kit; der Schlüssel `openViewOnStartup` heißt jetzt `openSidebarOnStartup` (Übernahme beim Laden, `loadSettings`).
          openSidebarOnStartupSettingDefinition({ lang: getLang() === "de" ? "de" : "en" }),
        ],
      },
      {
        kind: "connection",
        // Ohne Konto meldet das Plugin an anderer Stelle „nicht eingerichtet“ (Cockpit, Postfach): hier steht dasselbe Warnzeichen am Bereich.
        status: () => (this.host.settings.accounts.length === 0 ? "warning" : null),
        displayValue: () => (this.host.settings.accounts.length === 0 ? t("settings.connection.notSet") : ""),
        items: [
      // Nur auf Mobile: am Desktop zeigt das Cockpit den Sync-Stand je Konto schon live an
      // (CockpitPanel), diese Zeile waere dort eine zweite Wahrheit desselben Werts.
      ...(Platform.isMobile
        ? [{ name: t("settings.lastSync"), desc: `${t("settings.lastSync.desktopOnly")} ${this.lastSyncDesc()}` }]
        : []),
      this.accountsGroup(),
        ],
      },
      { kind: "advanced", items: [
      {
        name: t("settings.debugLog"),
        desc: t("settings.debugLog.desc"),
        control: { type: "toggle", key: "debugLog" },
      },
      ] },
    ];
  }

  // ── Konten ───────────────────────────────────────────────────────────────
  private accountsGroup(): SettingDefinitionList {
    const accounts = this.host.settings.accounts;
    const items: SettingGroupItem[] = accounts.map((acc) => {
      const base = t(acc.identities.length === 1 ? "settings.accounts.desc.one" : "settings.accounts.desc", acc.imap.host || acc.smtp.host || "–", acc.identities.length);
      // SecretStore.has() lag seit M2 ungenutzt herum — die Kontenzeile ist die einzige Stelle,
      // an der ein fehlendes Passwort sichtbar wird, bevor ein Sync-Lauf mit "no-secret" scheitert.
      const missing = !this.host.secrets.has(acc.secretId);
      return {
        name: accountName(acc),
        desc: missing ? `${base} · ${t("settings.account.noSecret")}` : base,
        render: (setting: Setting) => this.renderAccountRow(setting, acc),
      };
    });
    return {
      type: "list",
      heading: t("settings.accounts"),
      items,
      emptyState: t("settings.accounts.empty"),
      onDelete: (index) => { const acc = accounts[index]; if (acc) this.confirmRemoveAccount(acc); },
      addItem: { name: t("settings.accounts.add"), action: () => this.addAccount() },
    };
  }

  private renderAccountRow(setting: Setting, account: Account): void {
    setting.addButton((b) => b.setButtonText(t("settings.account.edit")).onClick(() => this.openEditModal(account.id)));
  }

  /** Das Konto kommt frisch aus den Einstellungen: die gezeichnete Zeile haelt noch das Objekt von vor einer Passwort-Eingabe, und Speichern setzte sonst
   *  die alte Verknuepfung wieder ein (Passwort getippt, Escape, erneut bearbeitet). */
  private openEditModal(id: string): void {
    const account = this.host.settings.accounts.find((a) => a.id === id);
    if (!account) { this.update(); return; }
    const onSecretId = (secretId: string): void => {
      this.host.settings.accounts = this.host.settings.accounts.map((a) => {
        if (a.id !== account.id) return a;
        const { previousSecretId: _dropped, ...rest } = a;
        return { ...rest, secretId };
      });
      void this.host.saveSettings();
    };
    new AccountModal(this.app, account, { secrets: this.host.secrets, secretId: accountSecretId(this.host.settings, account), transport: () => this.host.transport(), followFieldWorks: () => effectiveFollowField(this.host.settings.profile) !== "", onSecretId }, (updated) => {
      this.host.settings.accounts = this.host.settings.accounts.map((a) => (a.id === updated.id ? updated : a));
      void this.host.saveSettings();
      this.update();
    }).open();
  }

  // Der Entwurf steckt bewusst noch NICHT in this.host.settings.accounts — ein abgebrochenes
  // Modal (Cancel/Escape) darf keine leere Konto-Zeile hinterlassen (Review-Fund). Die id
  // wird schon hier vergeben, DAMIT das im Modal gesetzte Passwort beim Save nicht verwaist —
  // erst der Array-Push selbst (und damit das Sichtbarwerden des Kontos) wartet auf Save.
  //
  // Zufaellig, nie aus Name oder laufender Nummer: eine wiederverwendete Kennung faende auf einem
  // zweiten Geraet das Passwort des frueheren Kontos im Schluesselbund und schickte es an den neuen
  // Server; zwei Geraete, die getrennt ein Konto anlegen, braechten dieselbe mit. Kurz, weil sie in
  // `mail_source` jeder Notiz steht; eine doppelte trennt `separateSharedIds` beim Laden.
  private addAccount(): void {
    const id = `account-${crypto.randomUUID().slice(0, 8)}`;
    const draft = newAccount(id);
    draft.label = "";
    const secretId = accountSecretId(this.host.settings, draft);
    draft.secretId = secretId;
    // Ein abgebrochenes neues Konto hinterlaesst keinen Schluesselbund-Eintrag.
    const onDiscard = (): void => { this.dropSecret(secretId); };
    new AccountModal(this.app, draft, { secrets: this.host.secrets, secretId, onDiscard, transport: () => this.host.transport(), followFieldWorks: () => effectiveFollowField(this.host.settings.profile) !== "" }, (saved) => {
      this.host.settings.accounts = [...this.host.settings.accounts, saved];
      void this.host.saveSettings();
      this.update();
    }).open();
  }

  /** Best effort: ein Fehlschlag beim Aufraeumen verhindert weder das Entfernen noch das Schliessen. */
  private dropSecret(id: string): void {
    try {
      this.host.secrets.delete(id);
    } catch {
      /* best effort */
    }
  }

  private confirmRemoveAccount(account: Account): void {
    void (async () => {
      const ok = await confirmAction(this.app, {
        message: t("settings.account.remove.confirm"),
        confirmLabel: t("settings.account.remove"),
        cancelLabel: t("form.cancel"),
      });
      if (!ok) {
        // Der Renderer entfernt die Zeile optimistisch beim Klick auf den Papierkorb — solange
        // die Einstellungen unveraendert bleiben, stellt der naechste update() sie wieder her.
        this.update();
        return;
      }
      this.host.settings.accounts = this.host.settings.accounts.filter((a) => a.id !== account.id);
      // Geloescht werden nur die eigenen Eintraege (nach einer Trennung auch der alte unter der blossen Kennung); ein frueher verknuepfter fremder gehoert dem Nutzer und bleibt.
      for (const own of [account, { id: account.id }]) this.dropSecret(accountSecretId(this.host.settings, own));
      await this.host.saveSettings();
      this.update();
    })();
  }

  // ── Vertrauensliste (Versand-API) ───────────────────────────────────────
  // Widerruf einzeln je Eintrag (kein Add-Knopf hier: neue Eintraege entstehen nur ueber das
  // Zustimmungs-Modal beim ersten Sendeversuch eines Fremdplugins, nie von Hand in den
  // Einstellungen).
  private trustedSendersGroup(): SettingDefinitionList {
    const liste = this.host.settings.trustedSenders;
    // Die rohe transportId ("privat/mail") sind zwei interne Ids und sagen dem Nutzer nicht,
    // WORUEBER das fremde Plugin senden darf. Aufgeloest wird die Absenderadresse gezeigt.
    // Faellt die Aufloesung ins Leere (verwaister Eintrag, weil die Identitaet geloescht
    // wurde), bleibt die rohe Id stehen: eine Zeile, die man widerrufen koennen muss, darf
    // nicht verschwinden, nur weil ihr Ziel nicht mehr existiert.
    const moeglich = transportAccounts(this.host.settings.accounts);
    const items: SettingGroupItem[] = liste.map((eintrag) => ({
      name: pluginName(this.app, eintrag.pluginId),
      desc: moeglich.find((i) => i.id === eintrag.transportId)?.address ?? eintrag.transportId,
      render: (setting: Setting) => this.renderTrustedSenderRow(setting, eintrag),
    }));
    return {
      type: "list",
      items,
      emptyState: t("settings.trusted.empty"),
    };
  }

  private renderTrustedSenderRow(setting: Setting, eintrag: TrustedSender): void {
    setting.addButton((b) =>
      applyDestructive(
        b.setButtonText(t("settings.trusted.revoke")).onClick(async () => {
          this.host.settings.trustedSenders = forgetGrant(this.host.settings.trustedSenders, eintrag.pluginId);
          await this.host.saveSettings();
          this.update();
        }),
      ),
    );
  }

  // ── Zusatzfelder fuer neue Mail-Notizen = profile.onCreate (M5 § 5, "der Weg ohne TaskNotes") ──
  // Schlichter Schluessel/Wert-Editor statt eines Kit-Bausteins: der einzige verbindliche
  // Katalog-Eintrag dafuer (`buildEndpointList`, UI-STANDARD § 8) ist auf Provider-Endpunkte
  // zugeschnitten (URL + Schluessel + Modell-Dropdown + Probe + Presets) und in mailstone nicht
  // einmal vendort — ihn fuer zwei Textfelder zu importieren waere semantisch falsch (kein
  // Endpunkt) und zoege unbenutzten Ballast (Modell-Cache, Erreichbarkeitsprobe) mit. Die
  // Konten-Liste (`accountsGroup`) daneben ist naeher an der Form, delegiert Detailfelder aber
  // an ein `Modal` — hier reicht die Zeile selbst, ein Modal waere fuer zwei Textfelder
  // Overhead. Struktur ist trotzdem dieselbe native `SettingDefinitionList` (Add/Delete,
  // `emptyState`) wie bei den Konten, nicht neu erfunden.
  //
  // Die Zeilen bearbeiten `profile.onCreate` (seit Welle 39 die einzige Liste; das fruehere `taskPreset` geht beim Laden darin auf,
  // core/settings.ts `migrateTaskPreset`). Die UI verwaltet Text: ein Wert genau `true`/`false` wird beim Speichern ein Wahrheitswert
  // (`onCreateValue`). Zahlen, Wahrheitswerte und Listen aus der data.json werden als Text gezeigt und bleiben, was sie sind, solange
  // ihr Text nicht geaendert wird. Das Feld `type` (die Kategorie) nimmt nur Werte aus `onCreateAllowedValues` an.
  private taskPresetEntries(): [string, FmVal][] {
    return Object.entries(this.host.settings.profile.onCreate);
  }

  /** Eine neu hinzugefuegte Zeile, die noch keinen Feldnamen hat. Sie lebt nur im Tab, nicht in den Settings: ein Record kennt
   *  keinen leeren Schluessel, und ein vorbelegter Name (`field`, bis 0.14) landete beim Ausfuellen zweimal im Wertfeld. */
  private pendingPresetRow = false;

  private taskPresetGroup(): SettingDefinitionList {
    const entries = this.taskPresetEntries();
    // Kein Zeilenname: der Feldname steht schon im ersten Eingabefeld, eine Ueberschrift mit demselben Text verleitete dazu, ihn
    // ins Wertfeld zu tippen. Die zwei Felder tragen ihre aria-labels selbst.
    const items: SettingGroupItem[] = [...entries, ...(this.pendingPresetRow ? [["", ""] as [string, string]] : [])].map((_, index) => ({
      name: "",
      render: (setting: Setting) => this.renderTaskPresetRow(setting, index),
    }));
    return {
      type: "list",
      items,
      emptyState: t("settings.taskPreset.empty"),
      onDelete: (index) => { void this.removeTaskPresetEntry(index); },
      addItem: { name: t("settings.taskPreset.add"), action: () => { this.addTaskPresetEntry(); } },
    };
  }

  private renderTaskPresetRow(setting: Setting, index: number): void {
    const [key, raw] = this.taskPresetEntries()[index] ?? ["", ""];
    const value = onCreateText(raw);
    let valueField: TextComponent | null = null;
    setting.addText((tx) => {
      tx.setPlaceholder(t("settings.taskPreset.key.placeholder")).setValue(key);
      tx.inputEl.setAttribute("aria-label", t("settings.taskPreset.key.aria"));
      // Das Wertfeld wird erst bedienbar, wenn ein Name dasteht — sonst landet der Wert in einer Zeile ohne Feld.
      tx.inputEl.addEventListener("input", () => { valueField?.setDisabled(tx.getValue().trim() === ""); });
      tx.inputEl.addEventListener("blur", () => { void this.renameTaskPresetKey(index, tx.getValue()); });
    });
    setting.addText((tx) => {
      valueField = tx;
      tx.setPlaceholder(t("settings.taskPreset.value.placeholder")).setValue(value);
      tx.inputEl.setAttribute("aria-label", t("settings.taskPreset.value.aria"));
      tx.setDisabled(key === "");
      tx.inputEl.addEventListener("blur", () => { void this.setTaskPresetValue(index, tx.getValue()); });
    });
  }

  /** Ersetzt `profile.onCreate` aus der Zeilen-Liste — leere Schluessel fallen dabei weg (eine Zeile mit leerem Namen darf kein
   *  Frontmatter-Feld "" erzeugen). Kollisionen zwischen zwei Zeilen sind an dieser Stelle NICHT mehr moeglich: `renameTaskPresetKey`
   *  lehnt eine Umbenennung auf einen bestehenden Schluessel explizit ab (Fix-Runde 1, Important 2 — vorher gewann hier still der
   *  letzte Eintrag per Object.fromEntries, ohne Notice, mit Datenverlust). */
  private applyTaskPreset(entries: readonly [string, FmVal][]): void {
    this.host.settings.profile.onCreate = Object.fromEntries(entries.filter(([k]) => k.trim().length > 0));
  }

  private async renameTaskPresetKey(index: number, newKeyRaw: string): Promise<void> {
    const entries = this.taskPresetEntries();
    const newKey = newKeyRaw.trim();
    // Die neue Zeile bekommt ihren ersten Namen: erst jetzt entsteht der Eintrag. Kein update(), die Zeile steht schon mit demselben
    // Index da, und ein Neuzeichnen risse den Fokus aus dem Wertfeld, in das der Nutzer gerade wechselt.
    if (this.pendingPresetRow && index === entries.length) {
      if (newKey === "") return;
      if (entries.some((e) => e[0] === newKey)) {
        new Notice(t("settings.taskPreset.key.duplicate", newKey));
        return;
      }
      this.pendingPresetRow = false;
      this.applyTaskPreset([...entries, [newKey, ""]]);
      await this.host.saveSettings();
      return;
    }
    const current = entries[index];
    if (!current) return;
    if (newKey === current[0]) return;
    if (!newKey) { await this.removeTaskPresetEntry(index); return; }
    // Dieselbe Kollisionsvermeidung wie beim Hinzufuegen (addTaskPresetEntry): eine Umbenennung
    // auf einen bereits vorhandenen Schluessel wird abgelehnt, statt den Zielwert per
    // Object.fromEntries still zu ueberschreiben oder die Umbenennung spurlos verschwinden zu
    // lassen. this.update() rendert die Zeile mit dem alten Schluessel neu — sonst zeigte das
    // Eingabefeld weiter den abgelehnten (nicht uebernommenen) Wert.
    if (entries.some((e, i) => i !== index && e[0] === newKey)) {
      new Notice(t("settings.taskPreset.key.duplicate", newKey));
      this.update();
      return;
    }
    this.applyTaskPreset(entries.map((e, i) => (i === index ? [newKey, e[1]] : e)));
    await this.host.saveSettings();
    // Kein update(): die Zeile traegt keine Beschriftung mit dem Namen (mehr).
  }

  private async setTaskPresetValue(index: number, text: string): Promise<void> {
    const entries = this.taskPresetEntries();
    const current = entries[index];
    // Unveraenderter Text: der gespeicherte Wert bleibt, auch wenn er eine Zahl, ein Wahrheitswert oder eine Liste ist.
    if (!current || onCreateText(current[1]) === text) return;
    const value = onCreateValue(text);
    const [invalid] = onCreateInvalidValues({ [current[0]]: value }, this.host.settings.onCreateAllowedValues);
    if (invalid !== undefined) {
      new Notice(t("settings.taskPreset.type.invalid", invalid, this.host.settings.onCreateAllowedValues.join(", ")));
      this.update();
      return;
    }
    this.applyTaskPreset(entries.map((e, i) => (i === index ? [e[0], value] : e)));
    await this.host.saveSettings();
    // Kein update() noetig: der Wert traegt keine Zeilen-Beschriftung.
  }

  private async removeTaskPresetEntry(index: number): Promise<void> {
    if (this.pendingPresetRow && index === this.taskPresetEntries().length) {
      this.pendingPresetRow = false;
      this.update();
      return;
    }
    this.applyTaskPreset(this.taskPresetEntries().filter((_, i) => i !== index));
    await this.host.saveSettings();
    this.update();
  }

  /** Haengt eine leere Zeile an (nur im Tab, s. `pendingPresetRow`); gespeichert wird erst, wenn sie einen Namen bekommt. */
  private addTaskPresetEntry(): void {
    if (this.pendingPresetRow) return;
    this.pendingPresetRow = true;
    this.update();
  }

  // ── onCreateAllowedValues: keine Zeile im Tab (Entscheidung 2026-11-25, W38) ─────────────
  // Die Liste bewacht nur das Feld `type` in `profile.onCreate` (die Kategorie); die Zusatzfeld-Zeilen oben lehnen einen fremden Wert
  // dort ab, die Pruefung beim Laden bleibt (core/settings.ts, Notice in main.ts). Wer eine Kategorie ergaenzen will, pflegt die Liste
  // in der data.json.


  // ── Im Vorgang weitergegebene Felder (A2, E7) ────────────────────────────────────────────
  // Eine Zeile je Schluessel, dieselbe native `SettingDefinitionList` wie bei den erlaubten Werten. Ein Name, der nicht
  // taugt, bleibt in der Liste stehen (der Nutzer sieht, was er getippt hat) und wirkt nicht; darunter steht der Grund.
  private inheritFieldsGroup(): SettingDefinitionList {
    const items: SettingGroupItem[] = this.host.settings.profile.inheritFields.map((name, index) => ({
      name,
      render: (setting: Setting) => this.renderInheritFieldRow(setting, index),
    }));
    return {
      type: "list",
      items,
      emptyState: t("settings.inheritFields.empty"),
      onDelete: (index) => { void this.removeInheritField(index); },
      addItem: { name: t("settings.inheritFields.add"), action: () => { void this.addInheritField(); } },
    };
  }

  private renderInheritFieldRow(setting: Setting, index: number): void {
    const name = this.host.settings.profile.inheritFields[index] ?? "";
    setting.addText((tx) => {
      tx.setPlaceholder(t("settings.inheritFields.placeholder")).setValue(name);
      tx.inputEl.setAttribute("aria-label", t("settings.inheritFields.aria"));
      tx.inputEl.addEventListener("blur", () => { void this.renameInheritField(index, tx.getValue()); });
    });
  }

  /** Eine Umbenennung auf einen Namen, der schon in der Liste steht, wird abgelehnt (wie bei den erlaubten Werten); ein
   *  leerer Name entfernt die Zeile. */
  private async renameInheritField(index: number, newRaw: string): Promise<void> {
    const names = this.host.settings.profile.inheritFields;
    if (index < 0 || index >= names.length) return;
    const neu = newRaw.trim();
    if (neu === names[index]) return;
    if (!neu) { await this.removeInheritField(index); return; }
    if (names.some((n, i) => i !== index && n.trim() === neu)) {
      new Notice(t("settings.inheritFields.duplicate", neu));
      this.update();
      return;
    }
    this.host.settings.profile.inheritFields = names.map((n, i) => (i === index ? neu : n));
    await this.host.saveSettings();
    this.update(); // die Hinweise unter der Liste haengen am Namen
  }

  private async removeInheritField(index: number): Promise<void> {
    this.host.settings.profile.inheritFields = this.host.settings.profile.inheritFields.filter((_, i) => i !== index);
    await this.host.saveSettings();
    this.update();
  }

  private async addInheritField(): Promise<void> {
    this.host.settings.profile.inheritFields = [...this.host.settings.profile.inheritFields, ""];
    await this.host.saveSettings();
    this.update();
  }

  /** Je abgelehntem Eintrag ein Hinweis, in der Reihenfolge der Liste. */
  private inheritFieldHints(): string[] {
    const profile = this.host.settings.profile;
    const out: string[] = [];
    for (const name of profile.inheritFields) {
      const problem = inheritFieldProblem(profile, name);
      if (problem !== null) out.push(t(`settings.inheritFields.problem.${problem}`, name.trim()));
    }
    return out;
  }

  // ── Vorgang (A3, E7): Hinweis unter der Zeile ───────────────────────────────────────────
  // Ein Wert, der nicht taugt, wird gespeichert (der Nutzer sieht, was er getippt hat) und wirkt nicht:
  // `effectiveThreadField` schaltet den Vorgang dann ab. Die Zeile darunter sagt warum.
  private threadFieldHint(): string | null {
    const profile = this.host.settings.profile;
    const problem = threadFieldProblem(profile);
    return problem === null ? null : t(`settings.threadField.problem.${problem}`, profile.threadField.trim());
  }

  private threadTokenHint(): string | null {
    const problem = tokenPatternProblem(this.host.settings.profile);
    return problem === null ? null : t(`settings.threadTokenPattern.problem.${problem}`);
  }

  private followFieldHint(): string | null {
    const profile = this.host.settings.profile;
    const problem = followFieldProblem(profile);
    return problem === null ? null : t(`settings.followField.problem.${problem}`, profile.followField.trim());
  }

  /** Ein vault-weiter Befehl als Knopf unter seiner Einstellung: Name und Erklaerung sind die des Befehls (kein zweiter Text, §10),
   *  der Knopf oeffnet dieselbe Vorschau wie die Palette. */
  private vaultCommandRow(descriptor: CommandDescriptor): SettingDefinitionItem {
    return {
      name: trTitle(descriptor),
      desc: trDescription(descriptor),
      render: (setting: Setting) => {
        setting.addButton((b) => b.setButtonText(t("settings.vaultCommand.run")).onClick(() => { this.host.runVaultCommand(descriptor); }));
      },
    };
  }

  private threadHint(text: string | null): SettingDefinitionItem[] {
    return text === null ? [] : [{ name: t("settings.threadHint"), desc: text }];
  }

  // ── Kontroll-Werte für den nativen 1.13-Renderer ────────────────────────
  // Lookup-Tabelle statt if/else-Kette (Nachlese-Punkt aus der Task-Review): jeder Key traegt
  // seinen eigenen get/set, neu aufgebaut je Aufruf (billig, `s` bleibt dieselbe Objektreferenz
  // ueber die Plugin-Laufzeit — s. Kommentar am Konstruktor-Aufrufer in main.ts).
  private controls(): Record<string, { get: () => unknown; set: (value: unknown) => void }> {
    const s = this.host.settings;
    return {
      "profile.folder": {
        get: () => s.profile.folder,
        set: (value) => { s.profile.folder = typeof value === "string" ? value.trim() || "Mail" : "Mail"; },
      },
      "profile.yearSubfolder": {
        get: () => s.profile.yearSubfolder,
        set: (value) => { s.profile.yearSubfolder = Boolean(value); },
      },
      "profile.saveEml": {
        get: () => s.profile.saveEml,
        set: (value) => { s.profile.saveEml = Boolean(value); },
      },
      "profile.serverMarkers": {
        get: () => s.profile.serverMarkers,
        set: (value) => { s.profile.serverMarkers = Boolean(value); },
      },
      "profile.keywordNames": {
        get: () => s.profile.keywordNames,
        set: (value) => { s.profile.keywordNames = String(value); },
      },
      "profile.saveAttachments": {
        get: () => s.profile.saveAttachments,
        set: (value) => { s.profile.saveAttachments = Boolean(value); },
      },
      "profile.attachmentNoteFolder": {
        get: () => s.profile.attachmentNoteFolder,
        set: (value) => { s.profile.attachmentNoteFolder = Boolean(value); },
      },
      "profile.pseudonymize": {
        get: () => s.profile.pseudonymize,
        set: (value) => { s.profile.pseudonymize = isPseudonymizeMode(value) ? value : "off"; },
      },
      "profile.threadField": {
        get: () => s.profile.threadField,
        set: (value) => { s.profile.threadField = typeof value === "string" ? value.trim() : ""; },
      },
      "profile.threadTokenPattern": {
        get: () => s.profile.threadTokenPattern,
        // Leer ist erlaubt: die Regel ist dann aus. Kein Rueckfall auf die Vorgabe wie beim Dateinamen.
        set: (value) => { s.profile.threadTokenPattern = typeof value === "string" ? value.trim() : ""; },
      },
      "profile.followField": {
        get: () => s.profile.followField,
        set: (value) => { s.profile.followField = typeof value === "string" ? value.trim() : ""; },
      },
      "profile.filename": {
        get: () => s.profile.filename,
        set: (value) => {
          s.profile.filename = typeof value === "string" ? value.trim() || "{date}-{time}-{slug}" : "{date}-{time}-{slug}";
        },
      },
      openSidebarOnStartup: {
        get: () => s.openSidebarOnStartup,
        set: (value) => { s.openSidebarOnStartup = Boolean(value); },
      },
      debugLog: {
        get: () => s.debugLog,
        set: (value) => { s.debugLog = Boolean(value); },
      },
    };
  }

  getControlValue(key: string): unknown {
    return this.controls()[key]?.get();
  }

  async setControlValue(key: string, value: unknown): Promise<void> {
    const entry = this.controls()[key];
    if (!entry) return;
    // Nur wenn sich der Hinweis ein- oder ausblendet oder aendert, zeichnet der Tab neu: ein Neuzeichnen
    // bei jedem Tastendruck risse dem Nutzer den Fokus aus dem Textfeld.
    // Beide Feldnamen teilen sich die Kollisionsprobe: eine Aenderung des einen kann den Hinweis des anderen aendern.
    const hinweise = (): string => `${String(this.threadFieldHint())}|${String(this.followFieldHint())}|${String(this.threadTokenHint())}|${this.inheritFieldHints().join("|")}`;
    // Der Hinweis an „Original als .eml speichern“ haengt daran, ob ueberhaupt pseudonymisiert wird (Aus gegen die anderen zwei).
    const pseudoVorher = isPseudonymizing(this.host.settings.profile);
    // Der Knopf „.eml entfernen“ steht nur, solange keine .eml entsteht.
    const emlVorher = effectiveSaveEml(this.host.settings.profile);
    const hinweisVorher = key === "profile.threadField" || key === "profile.followField" || key === "profile.threadTokenPattern" ? hinweise() : null;
    if (key === "profile.threadTokenPattern") {
      // Die Zeitprobe haelt das Fenster an, solange sie laeuft: erst nach einer Tipp-Pause, nicht fuer jeden Zwischenstand.
      const turn = ++this.tokenTurn;
      await new Promise<void>((resolve) => { window.setTimeout(resolve, TOKEN_PAUSE_MS); });
      if (turn !== this.tokenTurn) return;
    }
    entry.set(value);
    // Vor dem Speichern: ein Ausdruck, an dem die Probe haengen bleibt, steht nach dem Neustart nicht in den Einstellungen.
    const hinweisNachher = hinweisVorher === null ? null : hinweise();
    await this.host.saveSettings();
    if (hinweisVorher !== hinweisNachher || (key === "profile.pseudonymize" && pseudoVorher !== isPseudonymizing(this.host.settings.profile))
      || emlVorher !== effectiveSaveEml(this.host.settings.profile)) this.update();
  }
}

/** Ein onCreate-Wert als Text fuer das Eingabefeld: eine Liste mit Komma, alles andere wie `String()`. */
function onCreateText(v: FmVal): string {
  return Array.isArray(v) ? v.join(", ") : String(v);
}

/** Der Text aus dem Eingabefeld als onCreate-Wert: genau `true`/`false` (getrimmt) ist ein Wahrheitswert, damit ein Bases-Filter auf
 *  die Checkbox greift (W37); alles andere bleibt Text. */
function onCreateValue(text: string): FmVal {
  const trimmed = text.trim();
  return trimmed === "true" ? true : trimmed === "false" ? false : text;
}

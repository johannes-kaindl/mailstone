// vendored from obsidian-kit@0.149.0, src/apps/mailstone/obsidian/modals/account-modal.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Konto-Editor: feste Felder statt Schema-Formular (Muster fuer das Layout, nicht fuer die
// Deklarativitaet: `SchemaFormModal` aus calendar-notes) — ein imperatives Modal ist hier zulaessig,
// die `settings-tab/prefer-setting-definitions`-Regel des Store-Scanners betrifft nur den Settings-
// TAB (getSettingDefinitions), nicht Modals.
import { ButtonComponent, Modal, Notice, SecretComponent, Setting, type App, Platform } from "obsidian";
import type { Account, Identity } from "../../core/settings";
import type { SecretStore } from "../../../../code-kit/secrets";
import { isAddress } from "../../core/send/outgoing";
import { smtpProbe, type SmtpProbeOptions } from "../../core/smtp/client";
import { imapProbe, IMAP_PROBE_TIMEOUT_MS, type ImapProbeResult } from "../../core/imap/probe";
import { buildStatus, paintStatus, type StatusPhase, type StatusParts } from "../../../../kit-obsidian/status-indicator";
import type { TimeoutTimers } from "../../../../code-kit/timeout";
import { isLoopback } from "../../core/send/service";
import type { SocketTransport, TlsMode } from "../../core/net/types";
import { t } from "../../../../code-kit/i18n";

// Als Funktion statt Modul-Konstante: `t()` liest das aktuell geladene Sprachwoerterbuch, das
// erst beim Plugin-`onload()` (initI18n) gesetzt wird — zum Zeitpunkt des Modul-Imports waere
// das Dict noch leer und der Wert wuerde beim Sprachwechsel nicht mehr nachziehen.
function tlsOptions(): Record<"implicit" | "starttls", string> {
  return { implicit: t("settings.account.tls.implicit"), starttls: t("settings.account.tls.starttls") };
}

export interface AccountModalDeps {
  secrets: SecretStore;
  /** Fabrik statt Instanz: der Verbindungstest bekommt einen frischen Transport. */
  transport: () => SocketTransport;
  /** uuid-artig — Eindeutigkeit reicht, kein bestimmtes Format vorausgesetzt. Default: crypto.randomUUID. */
  randomId?: () => string;
  /** Wirkt das Folgen-Feld des Profils (`effectiveFollowField(profile) !== ""`)? Sonst kopiert „Follow threads“ nichts (der Sync
   *  ueberspringt den Schritt), und das Modal sagt es unter dem Schalter. Ohne diese Dep erscheint kein Hinweis. */
  followFieldWorks?: () => boolean;
  /** Timer fuer die Fristen der IMAP-Probe. Default: `window`. */
  timers?: TimeoutTimers;
}

/** Die Ergebniszeilen des Verbindungstests: je Protokoll Phase und Text (Kit `status-indicator`). */
interface ProbeLine { phase: StatusPhase; text: string }
type Protocol = "imap" | "smtp";
const PROTOCOLS: readonly Protocol[] = ["imap", "smtp"];
const PROTOCOL_NAME: Record<Protocol, string> = { imap: "IMAP", smtp: "SMTP" };

/** Der Text zum Ergebnis der IMAP-Probe; Codes und Ordnernamen, nie die Meldung des Servers. */
export function imapProbeLine(r: ImapProbeResult): ProbeLine {
  if (!r.ok) return { phase: "error", text: t("settings.account.test.fail", PROTOCOL_NAME.imap, t(`error.sync.${r.code}`)) };
  const parts = [t("settings.account.test.imap.ok")];
  if (r.inboxCount !== null) parts.push(t("settings.account.test.imap.count", r.inbox, r.inboxCount));
  parts.push(r.missing.length === 0 ? t("settings.account.test.imap.found", r.found.join(", ")) : t("settings.account.test.imap.missing", r.missing.join(", ")));
  return { phase: r.missing.length === 0 ? "ok" : "warning", text: parts.join(" ") };
}

/** Bearbeitet eine LOKALE Kopie des Kontos; committet erst bei "Save" ueber `onSave`. Das
 *  Passwort landet nie in dieser Kopie (und damit nie in `data.json`) — `SecretComponent`
 *  schreibt direkt in den SecretStore, unabhaengig vom Save/Cancel-Ausgang der uebrigen Felder
 *  (dasselbe Verhalten wie beim Konto-Passwortfeld in calendar-notes). */
export class AccountModal extends Modal {
  private readonly draft: Account;
  private readonly randomId: () => string;
  /** Stand der Ergebniszeilen; ueberlebt ein Neuzeichnen. `null`: noch nie getestet. */
  private probe: Record<Protocol, ProbeLine> | null = null;
  private probeParts: Record<Protocol, StatusParts> | null = null;
  /** Zaehlt die Laeufe: ein ueberholter Lauf (zweiter Klick, geschlossener Dialog) schreibt nichts mehr. */
  private probeRun = 0;
  private probeHost: HTMLElement | null = null;

  constructor(
    app: App,
    account: Account,
    private readonly deps: AccountModalDeps,
    private readonly onSave: (account: Account) => void,
  ) {
    super(app);
    this.draft = structuredClone(account);
    this.randomId = deps.randomId ?? (() => crypto.randomUUID());
  }

  onOpen(): void {
    this.render();
  }

  onClose(): void {
    this.probeRun += 1;
    this.probeParts = null;
    this.contentEl.empty();
  }

  private render(): void {
    this.contentEl.empty();
    this.titleEl.setText(this.draft.label || t("settings.accounts.add"));

    new Setting(this.contentEl).setName(t("settings.account.label")).addText((c) =>
      c.setValue(this.draft.label).onChange((v) => { this.draft.label = v; }),
    );

    this.renderHeading(t("settings.account.imap"));
    this.renderHostPortTls(this.draft.imap);
    this.renderHeading(t("settings.account.smtp"));
    this.renderHostPortTls(this.draft.smtp);

    new Setting(this.contentEl).setName(t("settings.account.username")).addText((c) =>
      c.setValue(this.draft.username).onChange((v) => { this.draft.username = v; }),
    );

    const secretSetting = new Setting(this.contentEl).setName(t("settings.account.secret")).setDesc(t("settings.account.secret.desc"));
    // `SecretComponent` ist ein VERWEIS auf einen Schluesselbund-Eintrag, kein Passwortfeld:
    // `onChange` liefert die ID des im Dialog gewaehlten/neu angelegten Eintrags, NIE dessen Wert
    // (Obsidian schreibt den Wert selbst) -- oder `null`, wenn die Verknuepfung ueber das X geloest
    // wird (die .d.ts nennt das nicht, gemessen am Laufzeitverhalten, s. REGISTRY.md). Der Wert als
    // Passwort behandelt zu haben, war der eigentliche Bug: geaenderte Konto-Kennwoerter landeten
    // nie im Klartext-Feld, sondern die ID-Zeichenkette selbst wurde als "Passwort" gespeichert.
    new SecretComponent(this.app, secretSetting.controlEl).setValue(this.draft.secretId).onChange((v: string | null) => {
      if (v === null) return;
      this.draft.secretId = v;
      // Sofortiger Verbindungstest gibt dem Nutzer direkt eine sichtbare Rueckmeldung statt erst
      // beim naechsten Sendeversuch zu bemerken, dass die falsche/keine Identitaet hinterlegt ist.
      void this.testConnection();
    });

    this.renderIdentities();
    this.renderFolders();

    new Setting(this.contentEl).setName(t("settings.account.sync")).addToggle((c) =>
      c.setValue(this.draft.sync.enabled).onChange((v) => { this.draft.sync.enabled = v; }),
    );
    new Setting(this.contentEl).setName(t("settings.account.sync.interval")).addText((c) =>
      c.setValue(String(this.draft.sync.intervalMin)).onChange((v) => {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) this.draft.sync.intervalMin = n;
      }),
    );
    new Setting(this.contentEl).setName(t("settings.account.sync.subfolders")).setDesc(t("settings.account.sync.subfolders.desc")).addToggle((c) =>
      c.setValue(this.draft.sync.subfolders).onChange((v) => { this.draft.sync.subfolders = v; }),
    );
    // Vorgang-Folgen schreibt auf dem Server (UID COPY): Standard aus, der Text sagt es.
    new Setting(this.contentEl).setName(t("settings.account.sync.follow")).setDesc(t("settings.account.sync.follow.desc")).addToggle((c) =>
      c.setValue(this.draft.sync.followThreads).onChange((v) => { this.draft.sync.followThreads = v; }),
    );
    // Gleiches Hinweis-Muster wie `threadHint` im Settings-Tab: eine Zeile „Hinweis“ mit dem Grund, nur solange er gilt.
    if (this.deps.followFieldWorks && !this.deps.followFieldWorks()) {
      new Setting(this.contentEl).setName(t("settings.threadHint")).setDesc(t("settings.account.sync.follow.fieldOff"));
    }

    // Am Telefon gibt es keine Sockets: ein Knopf dort meldete bei jedem Konto „nicht erreichbar“.
    if (Platform.isMobile) new Setting(this.contentEl).setName(t("settings.account.test")).setDesc(t("settings.account.test.desktopOnly"));

    const probeHost = this.contentEl.createDiv({ cls: "mailstone-probe", attr: { role: "status", "aria-live": "polite" } });
    this.probeParts = null;
    if (this.probe) this.drawProbe(probeHost);
    this.probeHost = probeHost;

    const btns = this.contentEl.createDiv({ cls: "modal-button-container" });
    new ButtonComponent(btns).setButtonText(t("form.cancel")).onClick(() => this.close());
    if (!Platform.isMobile) new ButtonComponent(btns).setButtonText(t("settings.account.test")).onClick(() => void this.testConnection());
    new ButtonComponent(btns)
      .setButtonText(t("form.submit"))
      .setCta()
      .onClick(() => { this.onSave(this.draft); this.close(); });
  }

  private renderHeading(name: string): void {
    new Setting(this.contentEl).setName(name).setHeading();
  }

  private renderHostPortTls(target: { host: string; port: number; tls: TlsMode }): void {
    new Setting(this.contentEl).setName(t("settings.account.host")).addText((c) =>
      c.setValue(target.host).onChange((v) => { target.host = v; }),
    );
    new Setting(this.contentEl).setName(t("settings.account.port")).addText((c) =>
      c.setValue(String(target.port)).onChange((v) => {
        const n = Number(v);
        if (Number.isFinite(n) && n > 0) target.port = n;
      }),
    );
    new Setting(this.contentEl).setName(t("settings.account.tls")).addDropdown((c) => {
      c.addOptions(tlsOptions());
      // "none" (nur data.json, lokaler Fake-Server — s. core/send/service.ts isLoopback) bietet
      // die UI bewusst nie an; ein bestehendes "none" bleibt beim Speichern unberuehrt, solange
      // dieses Dropdown nicht angefasst wird (kein Re-Render der Optionsliste noetig).
      c.setValue(target.tls === "starttls" ? "starttls" : "implicit").onChange((v) => {
        target.tls = v === "starttls" ? "starttls" : "implicit";
      });
    });
  }

  private renderIdentities(): void {
    this.renderHeading(t("settings.account.identities"));
    new Setting(this.contentEl).setDesc(t("settings.account.identities.hint"));
    for (const identity of this.draft.identities) this.renderIdentityRow(identity);
    new Setting(this.contentEl).addButton((b) =>
      b.setButtonText(t("settings.account.identities.add")).onClick(() => {
        const identity: Identity = { id: this.randomId(), address: "", name: "" };
        this.draft.identities.push(identity);
        if (!this.draft.defaultIdentityId) this.draft.defaultIdentityId = identity.id;
        this.render();
      }),
    );
  }

  private renderIdentityRow(identity: Identity): void {
    const row = new Setting(this.contentEl);
    row.addText((c) =>
      c.setPlaceholder(t("settings.account.identity.name")).setValue(identity.name).onChange((v) => { identity.name = v; }),
    );
    row.addText((c) => {
      c.setPlaceholder(t("settings.account.identity.address")).setValue(identity.address).onChange((v) => {
        identity.address = v;
        if (v && !isAddress(v)) new Notice(t("settings.account.identity.address.invalid"));
      });
    });
    row.addToggle((c) =>
      c
        .setTooltip(t("settings.account.identity.default"))
        .setValue(this.draft.defaultIdentityId === identity.id)
        .onChange((v) => { if (v) this.draft.defaultIdentityId = identity.id; this.render(); }),
    );
    row.addExtraButton((b) =>
      b.setIcon("trash").setTooltip(t("settings.account.identity.remove")).onClick(() => {
        this.draft.identities = this.draft.identities.filter((i) => i.id !== identity.id);
        if (this.draft.defaultIdentityId === identity.id) this.draft.defaultIdentityId = this.draft.identities[0]?.id ?? "";
        this.render();
      }),
    );
  }

  private renderFolders(): void {
    this.renderHeading(t("settings.account.folders"));
    new Setting(this.contentEl).setDesc(t("settings.account.folders.desc"));
    new Setting(this.contentEl).setName(t("settings.account.folders.inbox")).addText((c) =>
      c.setValue(this.draft.folders.inbox).onChange((v) => { this.draft.folders.inbox = v; }),
    );
    new Setting(this.contentEl).setName(t("settings.account.folders.allowlist")).addText((c) =>
      c.setValue(this.draft.folders.allowlist).onChange((v) => { this.draft.folders.allowlist = v; }),
    );
    new Setting(this.contentEl).setName(t("settings.account.folders.archive")).addText((c) =>
      c.setValue(this.draft.folders.archive).onChange((v) => { this.draft.folders.archive = v; }),
    );
    new Setting(this.contentEl).setName(t("settings.account.folders.sent")).addText((c) =>
      c.setValue(this.draft.folders.sent ?? "").onChange((v) => { this.draft.folders.sent = v; }),
    );
  }

  /** Beide Protokolle gleichzeitig, jedes mit eigenem Transport; das Ergebnis steht in zwei Zeilen im Dialog statt in einer `Notice`. */
  private async testConnection(): Promise<void> {
    const run = ++this.probeRun;
    const password = this.deps.secrets.get(this.draft.secretId);
    if (!password) {
      for (const p of PROTOCOLS) this.setLine(run, p, { phase: "error", text: t("settings.account.test.fail", PROTOCOL_NAME[p], t("settings.account.test.noSecret")) });
      return;
    }
    for (const p of PROTOCOLS) this.setLine(run, p, { phase: "checking", text: t("settings.account.test.checking", PROTOCOL_NAME[p]) });
    await Promise.all([
      this.imapLine(password).then((line) => { this.setLine(run, "imap", line); }),
      this.smtpLine(password).then((line) => { this.setLine(run, "smtp", line); }),
    ]);
  }

  private async imapLine(password: string): Promise<ProbeLine> {
    try {
      return imapProbeLine(await imapProbe(this.deps.transport(), {
        host: this.draft.imap.host, port: this.draft.imap.port, tls: this.draft.imap.tls, username: this.draft.username, password,
        timers: this.deps.timers ?? window, timeoutMs: IMAP_PROBE_TIMEOUT_MS, folders: this.draft.folders,
      }));
    } catch {
      // `imapProbe` wirft nie; bleibt die Transport-Fabrik (etwa ohne Node auf dem Telefon).
      return imapProbeLine({ ok: false, code: "connect" });
    }
  }

  private async smtpLine(password: string): Promise<ProbeLine> {
    const fail = (code: string): ProbeLine => ({ phase: "error", text: t("settings.account.test.fail", PROTOCOL_NAME.smtp, t(`error.send.${code}`)) });
    // Symmetrisch zu core/send/service.ts: smtp.tls==="none" (nur ueber data.json erreichbar,
    // die UI bietet den Wert nie an) darf nur gegen Loopback verbinden — sonst gar nicht erst
    // versuchen, bevor irgendein Transport/Connect gebaut wird.
    if (this.draft.smtp.tls === "none" && !isLoopback(this.draft.smtp.host)) return fail("tls-required");
    const opts: SmtpProbeOptions = {
      host: this.draft.smtp.host,
      port: this.draft.smtp.port,
      tls: this.draft.smtp.tls,
      username: this.draft.username,
      password,
      timeoutMs: IMAP_PROBE_TIMEOUT_MS,
      // Nur fuer den lokalen Fake-SMTP-Server erreichbar (settings.account.tls Dropdown bietet
      // "none" nie an) — s. Doc-Kommentar an SmtpSendOptions.allowInsecureAuth.
      ...(this.draft.smtp.tls === "none" && isLoopback(this.draft.smtp.host) ? { allowInsecureAuth: true } : {}),
    };
    try {
      const result = await smtpProbe(this.deps.transport(), opts);
      return result.ok ? { phase: "ok", text: t("settings.account.test.smtp.ok") } : fail(result.code);
    } catch {
      return fail("connect");
    }
  }

  private setLine(run: number, protocol: Protocol, line: ProbeLine): void {
    if (run !== this.probeRun) return;
    this.probe ??= { imap: line, smtp: line };
    this.probe[protocol] = line;
    if (!this.probeHost) return;
    if (!this.probeParts) this.drawProbe(this.probeHost);
    else paintStatus(this.probeParts[protocol], line.phase, line.text);
  }

  private drawProbe(host: HTMLElement): void {
    host.empty();
    const probe = this.probe;
    if (!probe) return;
    const parts = {} as Record<Protocol, StatusParts>;
    for (const p of PROTOCOLS) {
      parts[p] = buildStatus(host, `mailstone-probe-${p}`);
      paintStatus(parts[p], probe[p].phase, probe[p].text);
    }
    this.probeParts = parts;
  }
}

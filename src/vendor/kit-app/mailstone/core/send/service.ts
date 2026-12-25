// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/send/service.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// SendService: bindet Identitaets-/Konto-Aufloesung, MIME-Bau (buildMime) und SMTP-Versand
// (smtpSend) zu einem einzigen Aufruf zusammen. Kein Node-/Obsidian-Import (siehe
// scripts/check-pure.mjs) — Secrets, Transport-Factory und Uhrzeit kommen als Deps von aussen.
import type { Account, Identity } from "../settings";
import { unquietValue } from "../../../../kit/quiet-marks";
import { buildMime, validateOutgoing, type OutgoingMessage } from "../../../../code-kit/mime-build";
import { smtpSend, type SmtpErrorCode } from "../../../../code-kit/smtp-client";
import type { SocketTransport } from "../../../../code-kit/socket-transport";
import { imapConnect } from "../../../../code-kit/imap-client";
import type { TimeoutTimers } from "../../../../code-kit/timeout";
import { isLoopbackHost } from "../../../../code-kit/loopback";
import { restoreMessage, unrestorablePlaceholders, type RestorePort } from "../transform/restore";
import { errorMessage } from "../../../../code-kit/error-message";

/** `pseudonym-unresolved` (A5): ein Platzhalter des Pseudonymizers liess sich nicht zurueckwandeln; nichts wurde gesendet. `detail` nennt die Art
 *  (`held`, `forgotten-address`, `address-unresolved`), nie einen Wert. */
export type SendErrorCode = "unknown-account" | "unknown-identity" | "no-secret" | "invalid" | "pseudonym-unresolved" | SmtpErrorCode;

export interface SendDeps {
  accounts: () => Account[];
  secret: (secretId: string) => string | null;
  /** Fabrik statt Instanz: jeder send()-Aufruf bekommt einen frischen Transport. */
  transport: () => SocketTransport;
  /** Zweite Fabrik fuer die Ablage im Sent-Ordner (IMAP). Fehlt sie, unterbleibt die Kopie —
   *  so bleiben Aufrufer, die nur versenden wollen, ohne IMAP-Abhaengigkeit. */
  imapTransport?: () => SocketTransport;
  /** Timer-Port fuer den IMAP-Schritt (withTimeout). Nur noetig, wenn imapTransport gesetzt ist. */
  timers?: TimeoutTimers;
  now: () => Date;
  /** uuid-artig — Eindeutigkeit reicht, kein bestimmtes Format vorausgesetzt. */
  randomId: () => string;
  log?: (line: string) => void;
  /** Rueckwandlung (A5, Schritt 5): ersetzt Platzhalter des Pseudonymizers in Empfaengern, Betreff, Text und HTML durch den Klartext, VOR dem
   *  Bauen der Nachricht. Fehlt der Port, geht die Nachricht unveraendert hinaus. Die obsidian-Schicht bindet ihn an `restoreFor`. */
  restore?: RestorePort;
}

/** Optionen eines Versands. */
export interface SendOptions {
  /** Die Nachricht ist schon zurueckgewandelt (die Plugin-API tut es vor dem Bestaetigungs-Modal, damit es zeigt, was hinausgeht). */
  restored?: boolean;
}

export interface SendService {
  send(
    accountId: string,
    msg: OutgoingMessage,
    opts?: SendOptions,
  ): Promise<{ ok: true; messageId: string; rejected?: string[]; sentCopy: SentCopyResult } | { ok: false; code: SendErrorCode; detail?: string; /** Nur bei `pseudonym-unresolved`/`unrestorable-part`: die Zahl der Platzhalter im ICS-Teil oder in Anhaengen. */ count?: number }>;
}

/** Was mit der Kopie im Sent-Ordner geschah. `skipped` heisst: nicht versucht (kein Ordner
 *  konfiguriert oder keine IMAP-Fabrik) — nicht etwa fehlgeschlagen. */
export type SentCopyResult = "ok" | "failed" | "skipped";

export type ResolveSenderResult =
  | { ok: true; account: Account; identity: Identity }
  | { ok: false; code: "unknown-account" | "unknown-identity" };

export function resolveSender(accounts: Account[], accountId: string, identityId: string): ResolveSenderResult {
  const account = accounts.find((a) => a.id === accountId);
  if (!account) return { ok: false, code: "unknown-account" };
  const identity = account.identities.find((i) => i.id === identityId);
  if (!identity) return { ok: false, code: "unknown-identity" };
  return { ok: true, account, identity };
}

/** Loopback-Adressen, fuer die ein Konto mit smtp.tls==="none" (nur ueber data.json erreichbar,
 *  die Settings-UI bietet den Wert nie an) unverschluesselt versenden darf — z. B. ein lokaler
 *  Fake-SMTP-Server fuer Tests/Debugging. Jeder andere Host wird mit "tls-required" abgewiesen,
 *  BEVOR ueberhaupt verbunden wird. */
export function isLoopback(host: string): boolean {
  // Der Kit-Vergleich (code-kit 0.73.0) kennt "::1" mit und ohne Klammern, ein Kontofeld traegt die Adresse unverklammert.
  return isLoopbackHost(host);
}

function domainOf(address: string): string {
  const at = address.indexOf("@");
  return at === -1 ? address : address.slice(at + 1);
}

export function createSendService(deps: SendDeps): SendService {
  return {
    async send(accountId, given, opts) {
      // Betreff, Namen und Text koennen aus einer Notiz stammen: das unsichtbare Zeichen bleibt im Vault. Anhaenge sind Dateien und bleiben, wie sie sind.
      const { attachments, ...fields } = given;
      const original: OutgoingMessage = { ...(unquietValue(fields) as Omit<OutgoingMessage, "attachments">), ...(attachments ? { attachments } : {}) };
      const resolved = resolveSender(deps.accounts(), accountId, original.from);
      if (!resolved.ok) return { ok: false, code: resolved.code };
      const { account, identity } = resolved;

      // A5: Platzhalter zurueckwandeln, bevor irgendetwas gebaut oder verbunden wird. Ein Fehler heisst: nichts geht hinaus.
      let msg = original;
      if (deps.restore && !opts?.restored) {
        const r = restoreMessage(original, deps.restore);
        if (!r.ok) return { ok: false, code: "pseudonym-unresolved", detail: r.failure.kind };
        msg = r.msg;
      }
      // P13: ICS-Teil und Anhaenge werden nicht zurueckgewandelt; traegt einer einen Platzhalter, geht nichts hinaus (auch nicht, wenn die API schon
      // zurueckgewandelt hat: sie kennt diese Teile nicht). Ohne Port (Pseudonymisieren nicht verdrahtet) und ohne Treffer bleibt alles wie bisher.
      if (deps.restore) {
        const held = unrestorablePlaceholders(msg);
        if (held) return { ok: false, code: "pseudonym-unresolved", detail: held.kind, count: held.count };
      }

      const validation = validateOutgoing(msg);
      if (!validation.ok) return { ok: false, code: "invalid", detail: validation.code };

      const password = deps.secret(account.secretId);
      if (password === null) return { ok: false, code: "no-secret" };

      const messageId = `${deps.randomId()}@${domainOf(identity.address)}`;
      let built: { bytes: Uint8Array; envelopeRecipients: string[] };
      try {
        built = buildMime(msg, { sender: identity, messageId, date: deps.now(), mailer: "mailstone (Obsidian)", boundaryTag: "mailstone" });
      } catch (e) {
        return { ok: false, code: "invalid", detail: String(e) };
      }

      if (account.smtp.tls === "none" && !isLoopback(account.smtp.host)) {
        return { ok: false, code: "tls-required" };
      }

      const result = await smtpSend(deps.transport(), {
        host: account.smtp.host,
        port: account.smtp.port,
        tls: account.smtp.tls,
        username: account.username,
        password,
        from: identity.address,
        recipients: built.envelopeRecipients,
        message: built.bytes,
        clientName: "mailstone.local",
        ...(deps.log ? { log: deps.log } : {}),
        ...(account.smtp.tls === "none" && isLoopback(account.smtp.host) ? { allowInsecureAuth: true } : {}),
      });

      if (!result.ok) return { ok: false, code: result.code, detail: result.detail };

      // Die Kopie ist ein eigener Vorgang: sie darf einen bereits zugestellten Versand nicht
      // nachtraeglich als Fehlschlag ausgeben. Ihr Ausgang steht deshalb im Ergebnis, nicht im ok.
      const sentCopy = await ablegenImSent(deps, account, built.bytes, password);
      return { ok: true, messageId, ...(result.rejected ? { rejected: result.rejected } : {}), sentCopy };
    },
  };
}

/** Legt die gerade versandte Nachricht im Sent-Ordner des Kontos ab. Jeder Fehlschlag bleibt
 *  hier — der Aufrufer erfaehrt ihn als Wert, nie als Ausnahme. */
async function ablegenImSent(
  deps: SendDeps,
  account: Account,
  bytes: Uint8Array,
  password: string,
): Promise<SentCopyResult> {
  const ordner = account.folders.sent;
  if (!ordner || !deps.imapTransport || !deps.timers) return "skipped";
  try {
    const verbunden = await imapConnect(deps.imapTransport(), {
      host: account.imap.host,
      port: account.imap.port,
      tls: account.imap.tls,
      username: account.username,
      password,
      timers: deps.timers,
      ...(isLoopback(account.imap.host) ? { allowInsecureAuth: true } : {}),
      ...(deps.log ? { log: deps.log } : {}),
    });
    if (!verbunden.ok) {
      deps.log?.(`Sent-Kopie: Verbindung fehlgeschlagen (${verbunden.code})`);
      return "failed";
    }
    try {
      // \Seen, weil der Nutzer die Mail selbst geschrieben hat — sie als ungelesen abzulegen
      // wuerde in jedem Mailclient einen falschen Zaehler erzeugen.
      const r = await verbunden.session.append(ordner, bytes, ["\\Seen"]);
      if (!r.ok) deps.log?.(`Sent-Kopie: APPEND abgelehnt (${r.code}) ${r.detail}`);
      return r.ok ? "ok" : "failed";
    } finally {
      await verbunden.session.logout();
    }
  } catch (e) {
    deps.log?.(`Sent-Kopie: ${errorMessage(e)}`);
    return "failed";
  }
}

// vendored from obsidian-kit@0.161.1, src/apps/mailstone/core/imap/probe.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Verbindungstest fuer den IMAP-Teil des Konto-Dialogs: anmelden, die eingestellten Ordner nur lesend oeffnen (EXAMINE), die Mails im
// Posteingang zaehlen, abmelden. Ueber `imapConnect`: die Sitzung kann gar nicht schreiben. Kein `log`, damit kein Zugangsdatum und kein
// Servertext (manche Server zitieren Anmeldedaten) irgendwo landet; zurueck kommen Codes und Ordnernamen, nie die Meldung des Servers.
import { isLoopbackHost } from "../../../../code-kit/loopback";
import type { SocketTransport } from "../../../../code-kit/socket-transport";
import { NetError } from "../../../../code-kit/socket-transport";
import type { Account } from "../settings";
import { imapConnect, type ImapConnectOptions, type ImapReadSession } from "../../../../code-kit/imap-client";
import type { ImapErrorCode } from "../../../../code-kit/imap-client";

/** Frist je Schritt (Verbindung, Anmeldung, jeder Ordner). Kuerzer als beim Sync (30 s): hier wartet ein Mensch vor dem Dialog. */
export const IMAP_PROBE_TIMEOUT_MS = 15000;

export type ImapProbeOptions = Omit<ImapConnectOptions, "log" | "allowInsecureAuth"> & { folders: Account["folders"] };

export type ImapProbeResult =
  | {
      ok: true;
      /** Name des eingestellten Posteingangs ("" = keiner eingestellt). */
      inbox: string;
      /** Zahl der Mails im Posteingang; `null`, wenn er fehlt oder keiner eingestellt ist. */
      inboxCount: number | null;
      found: string[];
      missing: string[];
    }
  | { ok: false; code: ImapErrorCode };

/** Die zu pruefenden Ordner: der Posteingang zuerst, dann Mailstone-Ordner, Archiv und Gesendet; leere weg, jeder Name einmal. */
export function probeFolders(folders: Account["folders"]): string[] {
  const all = [folders.inbox, folders.allowlist, folders.archive, folders.sent ?? ""].map((f) => f.trim()).filter((f) => f !== "");
  return [...new Set(all)];
}

async function checkFolders(session: ImapReadSession, folders: Account["folders"]): Promise<ImapProbeResult> {
  const inbox = folders.inbox.trim();
  const found: string[] = [];
  const missing: string[] = [];
  let inboxCount: number | null = null;
  for (const name of probeFolders(folders)) {
    const r = await session.examine(name);
    if (r.ok) {
      found.push(name);
      if (name === inbox) inboxCount = r.exists;
    } else if (r.code === "folder-missing") missing.push(name);
    else return { ok: false, code: r.code };
  }
  return { ok: true, inbox, inboxCount, found, missing };
}

/** Wirft nie. Die Verbindung wird auf jedem Weg geschlossen. */
export async function imapProbe(transport: SocketTransport, opts: ImapProbeOptions): Promise<ImapProbeResult> {
  const loopback = isLoopbackHost(opts.host);
  // "none" ist ausschliesslich fuer einen lokalen Fake-Server (wie bei smtpProbe): sonst gar nicht erst verbinden.
  if (opts.tls === "none" && !loopback) return { ok: false, code: "tls-required" };
  const { folders, ...connect } = opts;
  let session: ImapReadSession | null = null;
  try {
    const r = await imapConnect(transport, {
      host: connect.host, port: connect.port, tls: connect.tls, username: connect.username, password: connect.password, timers: connect.timers,
      timeoutMs: connect.timeoutMs ?? IMAP_PROBE_TIMEOUT_MS,
      ...(loopback ? { allowInsecureAuth: true } : {}),
    });
    if (!r.ok) return { ok: false, code: r.code };
    session = r.session;
    return await checkFolders(session, folders);
  } catch (e) {
    return { ok: false, code: e instanceof NetError ? e.code : "protocol" };
  } finally {
    // LOGOUT scheitert folgenlos und schliesst die Verbindung selbst; ohne Sitzung hat `imapConnect` schon geschlossen.
    await session?.logout().catch(() => undefined);
    if (!transport.closed) await transport.close().catch(() => undefined);
  }
}

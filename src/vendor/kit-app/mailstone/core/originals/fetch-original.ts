// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/originals/fetch-original.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Das Original einer Mail per Message-ID vom Server holen, wenn die .eml neben der Notiz fehlt
// (A6, Welle 36). Rein lesend: EXAMINE, UID SEARCH HEADER, BODY.PEEK[] (uidFetchBody), nie
// SELECT, nie ein Fetch ohne .PEEK (.claude/rules/imap-vertrag.md). Netz und Konten kommen als
// Deps aus der Obsidian-Schicht.
import type { ImapErrorCode } from "../../../../code-kit/imap-client";
import type { ImapReadSession } from "../../../../code-kit/imap-client";
import { isSearchableValue } from "../../../../code-kit/imap-wire";
import { NetError } from "../../../../code-kit/socket-transport";
import { verifyEml } from "../commands/eml";
import { parseEml } from "../mime/parse";
import type { BusyGuard } from "../../../../code-kit/busy-guard";
import { errorMessage } from "../../../../code-kit/error-message";

/** Wie viele Treffer je Ordner hoechstens geholt werden. Die Suche ist ein Teilstring-Treffer
 *  (`a@x` trifft auch `aa@x`); fuenf reichen fuer jede echte Mehrdeutigkeit und begrenzen, was
 *  ein Ordner voller Beinahe-Treffer kostet. */
export const MAX_CANDIDATES_PER_FOLDER = 5;

export interface OriginalAccount {
  id: string;
  /** Anzeigename fuer die Liste der durchsuchten Ordner. */
  label: string;
  folders: { allowlist: string; archive: string };
}

export type OriginalConnect =
  | { ok: true; session: ImapReadSession }
  | { ok: false; code: ImapErrorCode | "no-secret"; detail: string };

export interface FetchOriginalDeps {
  accounts(): readonly OriginalAccount[];
  /** Eine kurze eigene Verbindung je Konto, lesend (`imapConnect`, nie `imapConnectWritable`). */
  connect(account: OriginalAccount): Promise<OriginalConnect>;
  /** Derselbe Guard wie Sync und Posteingang (`fetch.ts`): ein Lauf zur Zeit. */
  busy: BusyGuard;
  /** Offene Sitzungen je Konto-ID, fuer mehrere Mails nacheinander (`openOriginals`). Fehlt sie, meldet sich jede Mail wieder ab. */
  keep?: Map<string, ImapReadSession>;
}

export interface FetchOriginalRequest {
  mailId: string;
  /** `mail_source` der Notiz: `<accountId>/<ordner>` oder `import/<ordner>`; leer, wenn unbekannt. */
  source: string;
}

export type FetchOriginalCode = "busy" | "original-not-found" | "original-unsearchable" | "no-secret" | ImapErrorCode;

export type FetchOriginalResult =
  | { ok: true; bytes: Uint8Array }
  | { ok: false; code: FetchOriginalCode; detail: string };

interface Target { account: OriginalAccount; folders: string[] }

interface Found { bytes: Uint8Array | null; searched: string[]; errors: { code: FetchOriginalCode; detail: string }[] }

/** Wen und wo: das Konto aus `source` (sonst alle Konten, auch bei `import/…`, das ein
 *  Vault-Ordner ist und kein Serverordner), je Konto die Ordnerfolge Quellordner, Allowlist,
 *  Archiv ohne leere und doppelte. */
function targetsFor(accounts: readonly OriginalAccount[], source: string): Target[] {
  const own = source.startsWith("import/")
    ? undefined
    : accounts.find((a) => source.startsWith(`${a.id}/`));
  const sourceFolder = own ? source.slice(own.id.length + 1) : "";
  const list = own ? [own] : accounts;
  return list.map((account) => {
    const folders: string[] = [];
    for (const f of [own ? sourceFolder : "", account.folders.allowlist, account.folders.archive]) {
      if (f !== "" && !folders.includes(f)) folders.push(f);
    }
    return { account, folders };
  });
}

/** Sucht die Mail in den Ordnern eines Kontos. Wirft nie: ein Abbruch der Verbindung steht in `errors`. */
async function searchFolders(session: ImapReadSession, { account, folders }: Target, mailId: string): Promise<Found> {
  const out: Found = { bytes: null, searched: [], errors: [] };
  try {
    for (const folder of folders) {
      const opened = await session.examine(folder);
      if (!opened.ok) {
        // Ein Ordner, den es nicht gibt, ist kein Fehler der Suche (das Archiv ist
        // konfiguriert, aber nie angelegt worden); jeder andere Fehler hindert sie.
        if (opened.code !== "folder-missing") out.errors.push({ code: opened.code, detail: opened.detail });
        continue;
      }
      out.searched.push(`${account.label}: ${folder}`);
      const uids = await session.uidSearchHeader("Message-ID", mailId);
      // Die neuesten zuerst: eine zurueckkopierte Mail liegt mit hoeherer UID erneut im Ordner.
      for (const uid of [...uids].sort((a, b) => b - a).slice(0, MAX_CANDIDATES_PER_FOLDER)) {
        const bytes = await session.uidFetchBody(uid);
        if (!bytes) continue;
        try {
          if (verifyEml(await parseEml(bytes), mailId).ok) return { ...out, bytes };
        } catch { /* nicht lesbar: kein Kandidat */ }
      }
    }
  } catch (e) {
    out.errors.push({ code: e instanceof NetError ? e.code : "protocol", detail: errorMessage(e) });
  }
  return out;
}

const logout = (session: ImapReadSession): Promise<void> => session.logout().catch(() => undefined);

/** Ein Konto, ueber die behaltene Sitzung oder eine neue. Behalten wird nur eine Sitzung, die ohne Fehler antwortet; eine behaltene kann der
 *  Server inzwischen geschlossen haben (Leerlauf), dann einmal mit einer neuen. */
async function searchAccount(deps: FetchOriginalDeps, target: Target, mailId: string): Promise<Found> {
  const { account } = target;
  const kept = deps.keep?.get(account.id);
  if (kept) {
    const found = await searchFolders(kept, target, mailId);
    if (found.errors.length === 0) return found;
    deps.keep?.delete(account.id);
    await logout(kept);
  }
  const opened = await deps.connect(account);
  if (!opened.ok) return { bytes: null, searched: [], errors: [{ code: opened.code, detail: opened.detail }] };
  const found = await searchFolders(opened.session, target, mailId);
  if (deps.keep && found.errors.length === 0) deps.keep.set(account.id, opened.session);
  else await logout(opened.session);
  return found;
}

export async function fetchOriginal(deps: FetchOriginalDeps, req: FetchOriginalRequest): Promise<FetchOriginalResult> {
  // Eine Ersatz-ID (`noid-…`, kein Message-ID-Header) und ein Wert, den SEARCH nicht tragen darf,
  // sind auf dem Server nicht auffindbar. Eigener Code, damit der Nutzer nicht liest, die Mail
  // sei "nicht gefunden", obwohl gar nicht gesucht wurde.
  if (req.mailId.startsWith("noid-") || !isSearchableValue(req.mailId)) {
    return { ok: false, code: "original-unsearchable", detail: req.mailId };
  }
  if (!deps.busy.tryAcquire()) return { ok: false, code: "busy", detail: "ein anderer Vorgang laeuft" };
  try {
    const all: Found[] = [];
    for (const target of targetsFor(deps.accounts(), req.source)) {
      if (target.folders.length === 0) continue;
      const found = await searchAccount(deps, target, req.mailId);
      if (found.bytes) return { ok: true, bytes: found.bytes };
      all.push(found);
    }
    // Ein Fehler vor "nicht gefunden": ein unerreichbares Konto kann das Original halten, "nicht
    // gefunden" wuerde das als Befund ausgeben.
    const erster = all.flatMap((f) => f.errors)[0];
    if (erster) return { ok: false, code: erster.code, detail: erster.detail };
    return { ok: false, code: "original-not-found", detail: all.flatMap((f) => f.searched).join(", ") || "–" };
  } finally {
    deps.busy.release();
  }
}

/** Originale fuer viele Mails nacheinander, mit einer Verbindung je Konto: Anbieter begrenzen Anmeldungen. Wer oeffnet, schliesst auch. */
export interface Originals {
  load(req: FetchOriginalRequest): Promise<FetchOriginalResult>;
  /** Meldet alle offenen Sitzungen ab; wirft nie. */
  close(): Promise<void>;
}

/** Verbindet erst bei der ersten Mail eines Kontos. */
export function openOriginals(deps: Omit<FetchOriginalDeps, "keep">): Originals {
  const keep = new Map<string, ImapReadSession>();
  return {
    load: (req) => fetchOriginal({ ...deps, keep }, req),
    async close() {
      const open = [...keep.values()];
      keep.clear();
      await Promise.all(open.map(logout));
    },
  };
}

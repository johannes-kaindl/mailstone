// vendored from obsidian-kit@0.164.6, src/apps/mailstone/core/sync/mirror-folders.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Welche Serverordner ein Konto spiegelt (Allowlist-Ordner und, mit `sync.subfolders`, alles darunter) und wo ihre Notizen liegen.
import type { ImapMailbox } from "../../../../code-kit/imap-client";
import type { Account } from "../settings";
import { isPseudonymizing, type MailProfile } from "../mirror/profile";
import { joinVaultPath } from "../../../../kit/vault-path";

/** `folders[0]` ist immer die Wurzel (der Allowlist-Ordner), die uebrigen nach Namen sortiert. `delimiter: null` = flach oder unbekannt. */
export interface MirrorTree { root: string; delimiter: string | null; folders: string[] }

const unselectable = (flags: readonly string[]): boolean => flags.some((f) => /^\\(noselect|nonexistent)$/i.test(f));

/** Unterordner zaehlen nur mit eingeschalteter Einstellung und nie bei Pseudonymisierung: ein Ordnername ist Klartext (oft ein
 *  Personenname) und stuende im Vault-Pfad und in `mail_source`. */
export const mirrorsSubfolders = (account: Pick<Account, "sync">, profile: Pick<MailProfile, "pseudonymize">): boolean =>
  account.sync.subfolders && !isPseudonymizing(profile);

export const rootOnly = (root: string): MirrorTree => ({ root, delimiter: null, folders: [root] });

/** Aus der LIST-Antwort unter dem Allowlist-Ordner. Posteingang, Archiv und Gesendet des Kontos (samt allem darunter) zaehlen
 *  nie als Spiegel-Unterordner: wer eine Mail dorthin legt, nimmt sie aus der Auswahl. */
export function mirrorTree(listed: readonly ImapMailbox[], folders: Account["folders"]): MirrorTree {
  const root = folders.allowlist;
  const delimiter = (listed.find((m) => m.name === root) ?? listed.find((m) => m.delimiter !== null && m.name.startsWith(`${root}${m.delimiter}`)))?.delimiter ?? null;
  if (delimiter === null) return rootOnly(root);
  const own = [folders.inbox, folders.archive, folders.sent ?? ""].filter((f) => f !== "" && f !== root && f.startsWith(`${root}${delimiter}`));
  const below = listed
    .filter((m) => m.name.startsWith(`${root}${delimiter}`) && m.name.length > root.length + delimiter.length && !unselectable(m.flags))
    .map((m) => m.name)
    .filter((name) => !own.some((f) => name === f || name.startsWith(`${f}${delimiter}`)));
  return { root, delimiter, folders: [root, ...[...new Set(below)].sort()] };
}

/** Gehoert eine Notiz mit dieser `mail_source` zu diesem Spiegel? Auch ein Unterordner, den es auf dem Server nicht mehr gibt,
 *  zaehlt: seine Notizen werden abgeloest. */
export function ownsSource(tree: MirrorTree, accountId: string, source: string): boolean {
  const root = `${accountId}/${tree.root}`;
  return source === root || (tree.delimiter !== null && source.startsWith(`${root}${tree.delimiter}`));
}

/** Vault-Basisordner eines Serverordners: der Zielordner des Profils, darunter je Ebene ein Ordnername. `safeName` wendet die
 *  Dateinamen-Richtlinie an; was danach leer ist oder nur aus Punkten besteht, wird `_`, damit nichts aus dem Zielordner fuehrt. */
export function vaultFolderOf(base: string, tree: MirrorTree, folder: string, safeName: (segment: string) => string): string {
  if (tree.delimiter === null || !folder.startsWith(`${tree.root}${tree.delimiter}`)) return base;
  const segments = folder.slice(tree.root.length + tree.delimiter.length).split(tree.delimiter).map((raw) => {
    const name = safeName(raw).replace(/[\\/]/g, "-").trim();
    return name === "" || /^\.+$/.test(name) ? "_" : name;
  });
  return joinVaultPath(base, segments.join("/"));
}

// vendored from obsidian-kit@0.171.1, src/pure/note-folder-plan.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** note-folder-plan — was nötig ist, damit eine Notiz samt Anhängen in einem Ordner liegt, der wie sie heißt (Welle 48, Note Encapsulator).
 *  Rein: die Lage im Vault kommt als `lookup`, nichts wird gelesen oder geschrieben. Ausführen: `src/obsidian/note-folder.ts`.
 *
 *  Vertrag:
 *  - Liegt die Notiz schon im gleichnamigen Ordner (`isFolderNote`), bleibt sie; ein Ordner im Ordner entsteht nicht.
 *  - Sonst zieht sie nach `<Eltern>/<Name>/`. Anhänge unterhalb des bisherigen Elternordners ziehen mit, ihr Unterpfad bleibt (`./assets`);
 *    Anhänge außerhalb davon bleiben liegen (ein fester Anhang-Ordner ist eine Einstellung des Nutzers).
 *  - Nichts wird überschrieben: ein belegtes Ziel, eine Datei am Ordnerpfad oder ein gleichnamiger Ordner mit Inhalt ergibt
 *    `target-exists` mit diesem Pfad, und der Plan ist leer. Ein leerer gleichnamiger Ordner wird genutzt.
 *  - Pfade werden so verglichen, wie `lookup` sie vergleicht (auf macOS ohne Groß- und Kleinschreibung). */

import { isFolderNote } from "./vault-path";

export type EntryKind = "file" | "folder" | null;

export interface NoteFolderLookup {
  kind(path: string): EntryKind;
  /** Nur für Ordner gefragt: ohne Inhalt. */
  isEmpty(path: string): boolean;
}

export interface MoveStep {
  from: string;
  to: string;
}

export type NoteFolderPlan =
  | { ok: true; folder: string; createFolders: string[]; steps: MoveStep[] }
  | { ok: false; reason: "target-exists"; path: string };

const dirOf = (path: string): string => path.slice(0, Math.max(path.lastIndexOf("/"), 0));
const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);
const join = (dir: string, rest: string): string => (dir === "" ? rest : `${dir}/${rest}`);

function baseName(path: string): string {
  const name = nameOf(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(0, dot) : name;
}

/** Der Anhang liegt in oder unter `dir` (`""` ist die Vault-Wurzel). */
function isBelow(path: string, dir: string): boolean {
  return dir === "" || path.startsWith(`${dir}/`);
}

/** `inOwnFolder`: die Notiz war beim Anhängen die Ordnernotiz und heißt inzwischen anders, ihr Ordner bleibt ihr eigener.
 *  `originDir`: der Ordner, in dem die Notiz lag, als die Anhänge entstanden (Vorgabe: ihr jetziger). Liegt sie inzwischen
 *  in ihrem Ordner, ziehen die Anhänge, die noch am alten Ort liegen, trotzdem mit. */
export function planNoteFolder(notePath: string, attachmentPaths: readonly string[], lookup: NoteFolderLookup, originDir?: string, inOwnFolder = false): NoteFolderPlan {
  const own = inOwnFolder || isFolderNote(notePath);
  const parent = dirOf(notePath);
  const folder = own ? parent : join(parent, baseName(notePath));
  const steps: MoveStep[] = [];
  const createFolders: string[] = [];
  const taken = new Set<string>();
  const origin = originDir ?? parent;

  if (!own) {
    const kind = lookup.kind(folder);
    if (kind === "file" || (kind === "folder" && !lookup.isEmpty(folder))) return { ok: false, reason: "target-exists", path: folder };
    if (kind === null) createFolders.push(folder);
    steps.push({ from: notePath, to: join(folder, nameOf(notePath)) });
  }

  for (const from of new Set(attachmentPaths)) {
    // Der tiefere der beiden Orte, unter dem der Anhang liegt: Notiz und Anhang können nach dem Anhängen zusammen umgezogen sein.
    const base = [origin, parent].filter((dir) => isBelow(from, dir)).sort((a, b) => b.length - a.length)[0];
    if (from === notePath || isBelow(from, folder) || base === undefined) continue;
    const rest = base === "" ? from : from.slice(base.length + 1);
    const to = join(folder, rest);
    if (lookup.kind(to) !== null || taken.has(to.toLowerCase())) return { ok: false, reason: "target-exists", path: to };
    taken.add(to.toLowerCase());
    const parts = rest.split("/").slice(0, -1);
    for (let i = 1; i <= parts.length; i++) {
      const sub = join(folder, parts.slice(0, i).join("/"));
      if (createFolders.includes(sub)) continue;
      const kind = lookup.kind(sub);
      if (kind === "file") return { ok: false, reason: "target-exists", path: sub };
      if (kind === null) createFolders.push(sub);
    }
    steps.push({ from, to });
  }
  return { ok: true, folder, createFolders, steps };
}

/** Endungen, die keine Anhänge sind, sondern selbst Inhalt des Vaults. */
const NOT_ATTACHMENTS = new Set(["md", "canvas", "base"]);

/** Die Anhänge einer Notiz, die neben ihr liegen (ihr Ordner, mit `subfolder` auch darunter): `own` nur von ihr verlinkt,
 *  `shared` auch von anderen Notizen (die bleiben liegen, der Aufrufer meldet sie). `links` hat die Form von
 *  `metadataCache.resolvedLinks`. */
export function looseAttachments(notePath: string, links: Record<string, Record<string, number>>, subfolder = "", home = dirOf(notePath)): { own: string[]; shared: string[] } {
  const allowed = new Set([home, subfolder === "" ? home : join(home, subfolder)]);
  const own: string[] = [];
  const shared: string[] = [];
  for (const target of Object.keys(links[notePath] ?? {})) {
    const name = nameOf(target);
    const dot = name.lastIndexOf(".");
    if (dot <= 0 || NOT_ATTACHMENTS.has(name.slice(dot + 1).toLowerCase()) || !allowed.has(dirOf(target))) continue;
    const others = Object.entries(links).some(([source, targets]) => source !== notePath && target in targets);
    (others ? shared : own).push(target);
  }
  return { own, shared };
}

export interface FollowUpRename {
  from: string;
  to: string;
}

/** Eine Ordnernotiz und ihr Ordner heißen gleich: wird eines umbenannt (nicht verschoben), welche zweite Umbenennung stellt das
 *  wieder her? `null`, wenn keine nötig ist. Ob `from` existiert und `to` frei ist, prüft der Aufrufer. */
export function folderNoteFollowUp(oldPath: string, newPath: string, isFolder: boolean): FollowUpRename | null {
  const dir = dirOf(newPath);
  if (dir !== dirOf(oldPath)) return null;
  if (isFolder) {
    const [before, after] = [nameOf(oldPath), nameOf(newPath)];
    return before === after ? null : { from: join(newPath, `${before}.md`), to: join(newPath, `${after}.md`) };
  }
  if (!isFolderNote(oldPath) || !newPath.toLowerCase().endsWith(".md")) return null;
  const after = baseName(newPath);
  return after === nameOf(dir) ? null : { from: dir, to: join(dirOf(dir), after) };
}

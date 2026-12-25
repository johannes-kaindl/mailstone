// vendored from obsidian-kit@0.171.1, src/obsidian/empty-folders.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { normalizePath, type App, type TFolder } from "obsidian";
import { trashOrThrow } from "./trash-path";

/** Legt die leeren Ordner aus `paths` in den Papierkorb, in der gegebenen Reihenfolge (Unterordner zuerst), und nennt sie. Ein Ordner mit Inhalt und ein
 *  fehlender bleiben, ohne Meldung. Lässt sich ein leerer nicht entfernen, bleibt er unter seinem Namen und geht an `onFailed`. Wirft nie.
 *
 *  Leer heißt auf der Platte leer, nicht nur im Index: Dateien mit Punkt am Anfang führt Obsidian nicht, und eine eben vom Sync abgelegte kennt es noch
 *  nicht. Nur `.DS_Store` zählt nicht. `trashFile` statt `adapter.rmdir`: ohne `recursive` wirft der Adapter auch auf einem leeren Ordner, mit löscht er
 *  endgültig. Welche Ordner das Plugin wegräumen darf (nur selbst angelegte), entscheidet der Aufrufer.
 *
 *  `list` und `trashFile` sind zwei Zugriffe, und `trashFile` nimmt den Inhalt mit: was dazwischen in den Ordner kommt, wäre weg. Deshalb heißt der Ordner
 *  zuerst anders („<Name> (empty)“), denn dorthin schreibt niemand; erst dann zählt die zweite Prüfung. Ist er nicht mehr leer, bekommt er seinen Namen
 *  zurück. `vault.rename` fragt nicht nach Links, meldet aber wie jedes Umbenennen `rename` an alle Plugins.
 *
 *  Herkunft: pseudonymizer `import-ports.ts` (`removeIfEmpty`), mailstone (Notizordner nach Umzug und Rücknahme), `note-folder`. */
export async function trashEmptyFolders(app: App, paths: readonly string[], onFailed: (path: string, error: unknown) => void = () => undefined): Promise<string[]> {
  const gone: string[] = [];
  for (const given of paths) {
    const folder = app.vault.getFolderByPath(normalizePath(given));
    if (folder === null || folder.path === "/") continue;
    const path = folder.path;
    try {
      if (!(await isEmpty(app, path))) continue;
      await app.vault.rename(folder, await freeName(app, path));
      if (await isEmpty(app, folder.path)) {
        await trashOrThrow(app, folder);
        gone.push(path);
        continue;
      }
      await putBack(app, folder, path);
    } catch (e) {
      try { await putBack(app, folder, path); } catch { /* bleibt unter dem anderen Namen, sichtbar und mit Inhalt */ }
      onFailed(path, e);
    }
  }
  return gone;
}

async function isEmpty(app: App, path: string): Promise<boolean> {
  const { files, folders } = await app.vault.adapter.list(path);
  return folders.length === 0 && files.every((file) => file.endsWith("/.DS_Store"));
}

/** Ein freier Name daneben. Gekürzt auf 60 Zeichen: höchstens 240 Byte, mit dem Zusatz noch unter den 255 eines Dateinamens. */
async function freeName(app: App, path: string): Promise<string> {
  const cut = path.lastIndexOf("/") + 1;
  const base = path.slice(0, cut) + [...path.slice(cut)].slice(0, 60).join("");
  for (let n = 1; ; n++) {
    const name = `${base} (empty${n === 1 ? "" : ` ${String(n)}`})`;
    if (!(await app.vault.adapter.exists(name))) return name;
  }
}

/** Gibt dem Ordner seinen Namen zurück. Steht dort inzwischen ein neuer (jemand hat eine Datei an den alten Pfad geschrieben), zieht der Inhalt einzeln dorthin;
 *  was dort schon so heißt, bleibt im umbenannten Ordner. */
async function putBack(app: App, folder: TFolder, path: string): Promise<void> {
  const aside = folder.path;
  const { adapter } = app.vault;
  if (aside === path || !(await adapter.exists(aside))) return;
  if (!(await adapter.exists(path))) { await app.vault.rename(folder, path); return; }
  const { files, folders } = await adapter.list(aside);
  for (const child of [...files, ...folders]) {
    const to = path + child.slice(aside.length);
    if (!(await adapter.exists(to))) await adapter.rename(child, to);
  }
  if (await isEmpty(app, aside)) await app.fileManager.trashFile(folder);
}

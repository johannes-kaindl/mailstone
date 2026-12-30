// vendored from obsidian-kit@0.172.0, src/obsidian/after-link-update.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// In eine Notiz schreiben, während Obsidian nach einem Umbenennen Links nachzieht.
//
// Obsidian merkt sich die Stellen der Links, verschiebt die Datei, fragt vielleicht nach und schreibt die neuen Links danach blind an diese Stellen. Ändert dazwischen jemand die Notiz, landet der neue Link mitten in ihrem Text
// (gemessen an 1.16.2, Welle 50). Diese Arbeiten stehen bei Obsidian in einer eigenen Schlange. Was darin läuft, beginnt nach allen offenen, auch nach einer offenen Frage, und vor der nächsten; und die nächste wartet,
// bis der Cache die Änderung kennt.
import type { App } from "obsidian";

/**
 * Führt `work` in dieser Schlange aus. `false`: Obsidian hat sie nicht (`fileManager.updateQueue` steht nicht in seinen Typen), `work` lief nicht. Ein Wurf von `work` kommt an und hält die Schlange nicht auf.
 * In `work` nie `fileManager.renameFile` abwarten: das stellt sich hinten an und käme nie an die Reihe.
 */
export async function afterLinkUpdates(app: App, work: () => Promise<void>): Promise<boolean> {
  const { updateQueue } = app.fileManager as unknown as { updateQueue?: { queue?: (work: () => Promise<void>) => Promise<void> } };
  if (typeof updateQueue?.queue !== "function") return false;
  await updateQueue.queue(work);
  return true;
}

// vendored from obsidian-kit@0.171.1, src/apps/mailstone/obsidian/quiet-notes.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Einmal je Geraet und Vault: vorhandene Mail-Notizen auf die heutige Schreibweise fuer fremden Text bringen (`core/merge/quiet-note`).
import { Notice, type App, type TFile } from "obsidian";
import { createDeviceStore, deviceFlag } from "../../../kit-obsidian/device-store";
import { editNote } from "../../../kit-obsidian/edit-note";
import { parseFrontmatter } from "../../../kit/frontmatter";
import { quietMarks } from "../../../kit/quiet-marks";
import { MAIL_EML_KEY } from "../core/commands/eml";
import { BLOCK_BEGIN, BLOCK_END } from "../core/merge/fences";
import { quietManagedNote } from "../../../kit/quiet-fields";
import { managedKeys, type MailProfile } from "../core/mirror/profile";
import { t } from "../../../code-kit/i18n";
import { mailFields } from "./mail-fields";

export interface QuietRun {
  /** Zahl der geaenderten Notizen. */
  changed: number;
  /** Gespeicherte `.md`-Anhaenge mit einer solchen Schreibweise. Sie bleiben, wie sie sind: von einer Notiz der Person sind sie nicht sicher zu unterscheiden. */
  attachments: string[];
  /** `false`: eine Notiz war gesperrt oder nicht lesbar, oder das Plugin ging aus; beim naechsten Start noch einmal. */
  complete: boolean;
}

/** mailstone verlinkt einen Anhang mit seiner Endung, Obsidian eine Notiz ohne. Aus dem Text gelesen: gleich nach dem Start kennt der Cache die Links noch nicht. */
const FILE_LINK = /\[\[([^\]|#\n]+\.md)(?=[\]|#])/gi;

/** Notizen, in denen sich nichts aendert, werden nur gelesen. */
export async function quietExistingNotes(app: App, profile: MailProfile, stopped: () => boolean): Promise<QuietRun> {
  const run: QuietRun = { changed: 0, attachments: [], complete: true };
  const keys = [...managedKeys(profile), MAIL_EML_KEY];
  const isMail = (file: TFile, text: string): boolean => typeof (mailFields(app, file) ?? parseFrontmatter(text).data)[profile.idField] === "string";
  const fix = (text: string): string => quietManagedNote(text, keys, { begin: BLOCK_BEGIN, end: BLOCK_END }, { end: "last" });
  const linked = new Set<TFile>();
  for (const file of app.vault.getMarkdownFiles()) {
    if (stopped()) return { ...run, complete: false };
    // Kennt der Cache die Datei schon und ist sie keine Mail-Notiz, wird sie gar nicht gelesen.
    if (app.metadataCache.getFileCache(file) !== null && !isMail(file, "")) continue;
    try {
      const text = await app.vault.cachedRead(file);
      if (!isMail(file, text)) continue;
      if (fix(text) !== text && (await editNote(app, file, fix)).changed) run.changed++;
      for (const [, link] of text.matchAll(FILE_LINK)) {
        const target = app.metadataCache.getFirstLinkpathDest(link!, file.path);
        if (target) linked.add(target);
      }
    } catch { run.complete = false; }
  }
  for (const file of linked) {
    try {
      const text = await app.vault.cachedRead(file);
      if (!isMail(file, text) && quietMarks(text) !== text) run.attachments.push(file.path);
    } catch { run.complete = false; }
  }
  run.attachments.sort();
  return run;
}

/** Nach dem Start, einmal. Der Merker liegt je Geraet und nicht in den synchronisierten Einstellungen: was ein zweites Geraet bis zu seinem Update noch in der alten Schreibweise anlegt, holt es danach selbst nach. */
export async function quietNotesOnce(app: App, pluginId: string, profile: MailProfile, stopped: () => boolean): Promise<void> {
  const done = createDeviceStore(app, pluginId).value("notes-quieted", deviceFlag(false));
  if (done.get()) return;
  const { changed, attachments, complete } = await quietExistingNotes(app, profile, stopped);
  if (stopped()) return;
  if (changed > 0) new Notice(t("notice.quietNotes", changed), 10000);
  // Bleibt stehen, bis sie jemand wegklickt: sonst erfaehrt niemand davon.
  if (attachments.length > 0) new Notice(t("notice.quietNotes.attachments", attachments.length, [...attachments.slice(0, 5), ...(attachments.length > 5 ? [t("import.preview.more", attachments.length - 5)] : [])].join("\n")), 0);
  if (complete) done.set(true);
}

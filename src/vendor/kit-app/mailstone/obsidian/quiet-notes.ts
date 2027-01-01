// vendored from obsidian-kit@0.178.0, src/apps/mailstone/obsidian/quiet-notes.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Einmal je Geraet und Vault: vorhandene Mail-Notizen auf die heutige Schreibweise fuer fremden Text bringen (`core/merge/quiet-note`).
import { Notice, TFile, type App, type EventRef } from "obsidian";
import { createDeviceStore, deviceFlag } from "../../../kit-obsidian/device-store";
import { afterLinkUpdates } from "../../../kit-obsidian/after-link-update";
import { editNote } from "../../../kit-obsidian/edit-note";
import { parseFrontmatter, splitFrontmatter } from "../../../kit/frontmatter";
import { quietLinks, recodeLinks } from "../../../kit/quiet-links";
import { quietMarks } from "../../../kit/quiet-marks";
import { MAIL_EML_KEY } from "../core/commands/eml";
import { BLOCK_BEGIN, BLOCK_END } from "../core/merge/fences";
import { quietManagedNote } from "../../../kit/quiet-fields";
import { fmKeyFor, managedKeys, type MailProfile } from "../core/mirror/profile";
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
const FILE_LINK = /\[\[((?:(?!\]\])[^|#\n])+\.md)(?=\]\]|[|#])|\]\(([^()\s#]+\.md)(?=[)#])/gi;
const decoded = (link: string): string => { try { return decodeURI(link); } catch { return link; } };

/** Die Links ausserhalb der Zone. Darin stehen die gespeicherten Anhaenge; ihre Dateien behalten den Namen, den sie haben. */
function freeLinks(text: string, change: (part: string) => string): string {
  const { head, body } = splitFrontmatter(text);
  const begin = body.indexOf(BLOCK_BEGIN), end = body.lastIndexOf(BLOCK_END);
  const from = begin < 0 ? body.length : begin, to = end < from ? body.length : end;
  return head + change(body.slice(0, from)) + body.slice(from, to) + change(body.slice(to));
}

const isMailNote = (app: App, profile: MailProfile, file: TFile, text: string): boolean => typeof (mailFields(app, file) ?? parseFrontmatter(text).data)[profile.idField] === "string";
const knownFrom = (app: App, note: TFile) => (target: string): boolean => app.metadataCache.getFirstLinkpathDest(target, note.path) !== null;

const bare = (name: string): string => name.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
/** Ob ein Ziel einer der Anhaenge ist, die der Kopf der Notiz nennt (`Name (Typ, Groesse)`, in jeder Fassung seit 0.1.0): seine Datei kann noch fehlen, wenn ein Abgleich laeuft. Beim Speichern wurden Zeichen
 *  ersetzt, und war der Name vergeben, kam eine Zahl dazu. Verglichen werden deshalb nur Buchstaben und Ziffern, mit und ohne diese Zahl. */
function attachedIn(profile: MailProfile, text: string): (target: string) => boolean {
  const key = fmKeyFor(profile, "attachments"), entries: unknown = key === null ? null : parseFrontmatter(text).data[key];
  const names = new Set((Array.isArray(entries) ? entries : []).map((entry) => bare(String(entry).replace(/ \([^()]*\)$/, ""))));
  names.delete("");
  return (target) => {
    const name = target.slice(target.lastIndexOf("/") + 1);
    return names.has(bare(name)) || names.has(bare(name.replace(/ \d+(?=\.[^.]*$|$)/, "")));
  };
}

/** Notizen, in denen sich nichts aendert, werden nur gelesen. */
export async function quietExistingNotes(app: App, profile: MailProfile, stopped: () => boolean): Promise<QuietRun> {
  const run: QuietRun = { changed: 0, attachments: [], complete: true };
  const keys = [...managedKeys(profile), MAIL_EML_KEY];
  const isMail = (file: TFile, text: string): boolean => isMailNote(app, profile, file, text);
  const fixIn = (file: TFile) => (text: string): string => {
    const known = knownFrom(app, file), attached = attachedIn(profile, text);
    return freeLinks(quietManagedNote(text, keys, { begin: BLOCK_BEGIN, end: BLOCK_END }, { end: "last" }), (part) => quietLinks(recodeLinks(part, known), (target) => known(target) || attached(target)));
  };
  const linked = new Set<TFile>();
  for (const file of app.vault.getMarkdownFiles()) {
    if (stopped()) return { ...run, complete: false };
    // Kennt der Cache die Datei schon und ist sie keine Mail-Notiz, wird sie gar nicht gelesen.
    if (app.metadataCache.getFileCache(file) !== null && !isMail(file, "")) continue;
    try {
      const text = await app.vault.cachedRead(file);
      if (!isMail(file, text)) continue;
      const fix = fixIn(file);
      if (fix(text) !== text && (await editNote(app, file, fix)).changed) run.changed++;
      for (const [, wiki, link] of text.matchAll(FILE_LINK)) {
        const target = app.metadataCache.getFirstLinkpathDest(wiki ?? decoded(link!), file.path);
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
  const store = createDeviceStore(app, pluginId);
  // Die zweite Durchsicht (0.171.2) gilt den Kopffeldern. Wer die erste schon hatte, kennt den Hinweis auf die Anhaenge.
  const first = store.value("notes-quieted", deviceFlag(false)), done = store.value("notes-quieted-2", deviceFlag(false));
  if (done.get()) return;
  const { changed, attachments, complete } = await quietExistingNotes(app, profile, stopped);
  if (stopped()) return;
  if (changed > 0) new Notice(t("notice.quietNotes", changed), 10000);
  // Bleibt stehen, bis sie jemand wegklickt: sonst erfaehrt niemand davon.
  if (attachments.length > 0 && !first.get()) new Notice(t("notice.quietNotes.attachments", attachments.length, [...attachments.slice(0, 5), ...(attachments.length > 5 ? [t("import.preview.more", attachments.length - 5)] : [])].join("\n")), 0);
  if (complete) { first.set(true); done.set(true); }
}

/** Verschiebt jemand einen gespeicherten Anhang in Obsidian, trifft der Link in der Mail-Notiz danach nichts mehr, wenn der Name so eine Stelle traegt (`recodeLinks`). Der Link wird wieder ganz kodiert, sonst aendert sich nichts.
 *  Kommt die Notiz ueber einen Abgleich vor ihrem Anhang an, holt das Anlegen des Anhangs es nach, und nach dem Start ein Blick in Obsidians Liste der toten Links. */
export function mendMovedLinks(app: App, profile: () => MailProfile, stopped: () => boolean): { events: EventRef[]; now: () => void } {
  const waiting = new Set<TFile>();
  const fixIn = (file: TFile) => (text: string): string => freeLinks(text, (part) => recodeLinks(part, knownFrom(app, file)));
  const mend = async (): Promise<void> => {
    const files = [...waiting];
    waiting.clear();
    for (const file of files) {
      if (stopped()) return;
      // Eine gesperrte oder geloeschte Notiz haelt die anderen nicht auf; sie kommt mit ihrer naechsten Aenderung wieder.
      try {
        const text = await app.vault.cachedRead(file), fix = fixIn(file);
        if (isMailNote(app, profile(), file, text) && fix(text) !== text) await editNote(app, file, fix);
      } catch (e) { console.warn(`mailstone: ${file.path}`, e); }
    }
  };
  const add = (files: TFile[]): void => {
    if (stopped() || files.length === 0) return;
    const first = waiting.size === 0;
    for (const file of files) waiting.add(file);
    if (first) void afterLinkUpdates(app, mend).then((ran) => { if (!ran) waiting.clear(); });
  };
  const now = (): void => add(Object.entries(app.metadataCache.unresolvedLinks)
    .filter(([, links]) => Object.keys(links).some((link) => quietMarks(link) !== link))
    .flatMap(([path]) => app.vault.getFileByPath(path) ?? []));
  const arrived = (file: unknown): void => { if (file instanceof TFile && quietMarks(file.path) !== file.path) now(); };
  return { now, events: [
    app.metadataCache.on("changed", (file, text) => { if (text.includes("](") && isMailNote(app, profile(), file, text) && fixIn(file)(text) !== text) add([file]); }),
    app.vault.on("create", arrived), app.vault.on("rename", arrived),
  ] };
}

// vendored from obsidian-kit@0.172.0, src/apps/mailstone/obsidian/vault-notes.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { MAIL_EML_KEY } from "../core/commands/eml";
import { splitFrontmatter, wikilinkOf } from "../../../kit/frontmatter";
import { MARKER_FIELDS } from "../core/mirror/markers";
import { getLinkpath, normalizePath, TFile, type App } from "obsidian";
import { createExclusive } from "../../../kit-obsidian/path-reservation";
import { linksFollowMoves } from "../../../kit-obsidian/link-update-setting";
import { resolveLinkTarget } from "../../../kit-obsidian/resolve-link";
import { MAIL_MOVING_KEY, type NotePlan, type RelocatePlan } from "../core/mirror/plan";
import type { PlanExecutionResult, PlanExecutor, ZoneHashStore } from "../core/mirror/execute";
import type { MailIndex, MailIndexEntry } from "../core/mirror/apply";
import type { MailProfile } from "../core/mirror/profile";
import { setFrontmatterField, setFrontmatterFields } from "../core/merge/merge";
import { normalizeMessageId } from "../../../code-kit/mail-headers";
import { editFrontmatter } from "../../../kit-obsidian/edit-frontmatter";
import { editNote, replaceNote } from "../../../kit-obsidian/edit-note";
import { obsidianWritePorts } from "../../../kit-obsidian/write-ports";
import { readNoteText, sameNoteText } from "../../../kit/note-edit";
import { ensureVaultFolder } from "../../../kit-obsidian/vault-folder";
import { trashEmptyFolders } from "../../../kit-obsidian/empty-folders";
import { vaultDirname } from "../../../kit/vault-path";
import { linkSourcesTo } from "../../../kit/link-sources";
import { linkDestination } from "../../../kit/quiet-links";
import { quietMarks } from "../../../kit/quiet-marks";
import { errorMessage } from "../../../code-kit/error-message";
import { resolveRelPath } from "../../../code-kit/rel-path";
import { mailFields } from "./mail-fields";

export type { PlanExecutionResult, PlanExecutor, ZoneHashStore };

/** Der Ordner und seine fehlenden Eltern ueber den Kit-Baustein `ensureVaultFolder` (K15, Welle 39): Wettlauf zwischen Sync und Kommandos,
 *  Eltern und `vault.createFolder` regelt das Kit (die fruehere Begruendung „erst nach dem Watcher“ fuer createFolder statt adapter.mkdir ist laut
 *  Kit-Messung an Obsidian 1.15.1 unbelegt). Der Baustein wirft nie; ein Fehlschlag (`not-a-folder`: eine Datei liegt am Ort) wird hier zum Wurf,
 *  damit der Plan wie bisher als Fehler der einzelnen Mail zaehlt. Geschrieben wird weiter in den geplanten Pfad, wie vorher: die Schreibung eines
 *  schon vorhandenen Ordners (`result.path`) uebernimmt mailstone nicht, weil `emlPath` und die Links der Notiz am geplanten Pfad haengen. */
async function ensureFolder(app: App, path: string): Promise<void> {
  const r = await ensureVaultFolder(app, path);
  if (!r.ok) throw new Error(r.message);
}

const dirOf = vaultDirname;

/** Ob eine andere Notiz als `own` so auf `path` zeigt, dass ihr Link nach dem Umzug nicht mehr stimmt. Ein Link nur aus dem Dateinamen
 *  (`[[Betreff]]`) findet die Datei auch am neuen Ort, solange sie dort so heisst und es den Namen im Vault nur einmal gibt: dafuer fragt Obsidian
 *  nicht (gemessen an 1.16.2). Kennt der Cache den Link nicht, zaehlt die Notiz mit. */
function linkedElsewhere(app: App, path: string, to: string, own: readonly string[]): boolean {
  const sources = [...linkSourcesTo(app.metadataCache.resolvedLinks, (target) => target === path, { skip: (source) => own.includes(source) }).keys()];
  if (sources.length === 0) return false;
  const nameOf = (p: string): string => p.slice(p.lastIndexOf("/") + 1).toLowerCase();
  const name = nameOf(path);
  if (nameOf(to) !== name) return true;
  if (app.vault.getFiles().filter((f) => f.name.toLowerCase() === name).length > 1) return true;
  return sources.some((source) => {
    const file = app.vault.getFileByPath(source);
    const cache = file ? app.metadataCache.getFileCache(file) : null;
    const links = [...(cache?.links ?? []), ...(cache?.embeds ?? []), ...(cache?.frontmatterLinks ?? [])].map((l) => getLinkpath(l.link))
      .filter((link) => app.metadataCache.getFirstLinkpathDest(link, source)?.path === path);
    return links.length === 0 || links.some((link) => link.includes("/"));
  });
}

/** Wie `linkedElsewhere`, dazu Canvas-Dateien, die den vollen Pfad nennen (der Link-Index kennt sie nicht). Der blosse Dateiname genuegt
 *  nicht: jede Mail kann ein `Bericht.pdf` haben. Ein unlesbares Canvas zaehlt als Verweis. */
async function usedElsewhere(app: App, path: string, to: string, own: readonly string[]): Promise<boolean> {
  if (linkedElsewhere(app, path, to, own)) return true;
  const names = [JSON.stringify(path).slice(1, -1), encodeURI(path), ...(path.endsWith(".md") ? [`[[${path.slice(0, -3)}`] : [])];
  for (const canvas of app.vault.getFiles().filter((x) => x.extension === "canvas")) {
    try {
      const text = await app.vault.cachedRead(canvas);
      if (names.some((n) => text.includes(n))) return true;
    } catch { return true; }
  }
  return false;
}

/** Mails, die nur mit ihren Feldern auf `p.path` zeigen (`mail_thread`, `in_reply_to`, `references`), und zwar in der Schreibweise, die `relinkHead` findet.
 *  Diese Links zieht der Abgleich selbst nach; sonst wartete jede Mail eines Threads auf den Knopf. Obsidian liest in Feldern mehr als Link: `[Text](Pfad)`,
 *  einen zerlegten Umlaut, einen Apostroph als `''`. Steht einer davon da, zaehlt die Notiz wie jede andere, die auf die Mail zeigt. */
async function threadMails(app: App, p: RelocatePlan): Promise<TFile[]> {
  const written = noteMoves(p.path, p.path).flatMap((m) => LINK_ENDS.map((end) => `[[${m.from}${end}`));
  const out: TFile[] = [];
  for (const source of linkSourcesTo(app.metadataCache.resolvedLinks, (target) => target === p.path, { skip: (from) => from === p.path }).keys()) {
    const file = app.vault.getFileByPath(source);
    const cache = file ? app.metadataCache.getFileCache(file) : null;
    if (!file || typeof cache?.frontmatter?.[p.sourceField] !== "string") continue;
    const toMail = (l: { link: string }): boolean => app.metadataCache.getFirstLinkpathDest(getLinkpath(l.link), source)?.path === p.path;
    const fields = (cache.frontmatterLinks ?? []).filter(toMail);
    if (fields.length === 0 || [...(cache.links ?? []), ...(cache.embeds ?? [])].some(toMail)) continue;
    if (!fields.every((l) => written.some((w) => l.original.startsWith(w)))) continue;
    // Der Cache kennt den Wert ohne die YAML-Zeichen: gezaehlt wird, ob jeder dieser Links so auch im Kopf der Datei steht.
    const { head } = splitFrontmatter(await app.vault.cachedRead(file));
    if (written.reduce((n, w) => n + head.split(w).length - 1, 0) >= fields.length) out.push(file);
  }
  return out;
}

/** Blieb ein Umzug stecken, bevor die Felder der anderen Mails nachgezogen waren (`was`), zeigen sie auf einen Ort, an dem nichts mehr liegt. */
function strandedMails(app: App, p: RelocatePlan): TFile[] {
  const dead = p.was === undefined ? [] : [p.was, p.was.replace(/\.md$/, "")];
  return Object.entries(app.metadataCache.unresolvedLinks).flatMap(([source, links]) => {
    if (!dead.some((path) => path in links)) return [];
    const file = app.vault.getFileByPath(source);
    return file && typeof mailFields(app, file)?.[p.sourceField] === "string" ? [file] : [];
  });
}

/** Eine Datei liess sich nicht verschieben; der Text ist der von Obsidian. */
class StuckFile extends Error {
  constructor(readonly file: string, reason: unknown) { super(errorMessage(reason)); }
}

interface Move { from: string; to: string }
const flip = (m: Move): Move => ({ from: m.to, to: m.from });
const filesOf = (p: RelocatePlan): Move[] => [...(p.eml ? [p.eml] : []), ...(p.files ?? [])];
/** Die Datei liegt schon am Ziel, aus einem Umzug, der unterwegs stecken blieb. */
export const isThere = (app: App, m: Move): boolean => app.vault.getFileByPath(normalizePath(m.from)) === null && app.vault.getFileByPath(normalizePath(m.to)) !== null;

/** Die Pfade dieses Umzugs, bei denen Obsidian Links nachziehen muesste: jemand anderes zeigt auf die Datei, oder die Notiz traegt relative
 *  Links (die zieht nur `renameFile` nach). Notizen, deren Links der Abgleich selbst nachzieht, zaehlen nicht: `fresh` aus demselben Lauf,
 *  und `thread` bei der Notiz (ihre Links auf eine Datei dieser Mail stehen im Text). */
async function linkedPaths(app: App, note: TFile, p: RelocatePlan, fresh: readonly string[], thread: readonly TFile[]): Promise<Set<string>> {
  const own = [p.path, normalizePath(p.to), ...fresh];
  const stays = p.to === p.path;
  const files = filesOf(p);
  if (stays && files.length === 0) return new Set();
  const out = new Set<string>();
  if (!stays && await usedElsewhere(app, normalizePath(p.path), p.to, [...own, ...thread.map((f) => f.path)])) out.add(p.path);
  for (const { from, to } of files) if (await usedElsewhere(app, normalizePath(from), to, own)) out.add(from);
  // Steht die Notiz schon am Ziel, sind es ihre relativen Links auf die Dateien, die noch folgen.
  if (/\]\(\.\.?\/|\[\[\.\.?\//.test(await app.vault.cachedRead(note))) for (const path of stays ? files.map((m) => m.from) : [p.path]) out.add(path);
  return out;
}

/** Zieht Notiz, `.eml` und die Dateien des Notizordners um; nur was in `linked` steht, mit `renameFile`. Das fragt ohne „Interne Links automatisch
 *  aktualisieren“ je Datei per Dialog, und gemessen (1.16.2) gilt: die Datei zieht VOR der Frage um, und wer bis zur Antwort in eine beteiligte
 *  Notiz schreibt, verliert Text, weil Obsidian den Link an die alte Stelle setzt. Deshalb liegt bei jeder Frage alles beisammen: erst die
 *  Dateien ohne Frage, dann die eigenen Links der Notiz, dann die Notiz, zuletzt die verlinkten Dateien. So findet auch ein Neustart mitten in
 *  der Frage eine heile Mail vor. Bleibt dabei eine Datei zurueck, plant der naechste Abgleich sie nach (`leftBehind`): die Notiz bleibt dann, wo sie
 *  ist, und jede Datei folgt fuer sich. */
async function relocateFiles(app: App, note: TFile, p: RelocatePlan, linked: ReadonlySet<string>): Promise<void> {
  const target = normalizePath(p.to);
  const fileAt = (path: string): TFile | null => app.vault.getFileByPath(normalizePath(path));
  const move = async (file: TFile, to: string, asking: boolean): Promise<void> => {
    const from = file.path;
    try {
      await ensureFolder(app, dirOf(to));
      if (asking) await app.fileManager.renameFile(file, to);
      else await app.vault.rename(file, to);
    } catch (e) {
      throw new StuckFile(from, e);
    }
  };
  // Verweise der Notiz auf sich selbst (`mail_thread` der Wurzel) schreibt sonst niemand um.
  const self = noteMoves(p.path, target);
  // `moved`: was am Ziel liegt; `own`: was davon dieser Lauf dorthin gebracht hat. Nur das geht zurueck, das uebrige holt der naechste Abgleich nach.
  const [moved, own]: [Move[], Move[]] = [[], []];
  const stays = note.path === target;
  const newFolder = !(await app.vault.adapter.exists(dirOf(target)));
  if (!stays) try {
    for (const m of filesOf(p).filter((x) => !linked.has(x.from))) {
      const file = fileAt(m.from);
      if (file) {
        await move(file, normalizePath(m.to), false);
        own.push(m);
      } else if (!isThere(app, m)) continue;
      moved.push(m);
    }
    await relinkOwn(app, note, [...moved, ...self]);
    await move(note, target, linked.has(p.path));
  } catch (e) {
    // Wirft erst der Link-Nachzug nach dem Verschieben der Notiz, liegt sie schon am Ziel: dann bleiben ihre Dateien auch dort.
    if (note.path !== target) {
      const back: Move[] = [];
      for (const m of [...own].reverse()) {
        const file = fileAt(m.to);
        try { if (file) await move(file, normalizePath(m.from), false); back.push(m); } catch { /* bleibt am Ziel */ }
      }
      await relinkOwn(app, note, [...moved.filter((m) => !back.includes(m)), ...[...back, ...self].map(flip)]);
      if (newFolder) await trashEmptyFolders(app, (p.ownFolders ?? []).map((x) => dirOf(target) + x.slice(dirOf(p.path).length)));
    }
    throw e;
  }
  let failed: Error | null = null;
  for (const m of filesOf(p).filter((x) => stays || linked.has(x.from))) {
    const file = fileAt(m.from);
    if (!file) continue;
    await relinkOwn(app, note, [m]);
    try {
      await move(file, normalizePath(m.to), linked.has(m.from));
    } catch (e) {
      if (fileAt(m.from)) await relinkOwn(app, note, [flip(m)]);
      failed ??= e instanceof Error ? e : new Error(errorMessage(e));
    }
  }
  if (failed) throw failed;
}

/** Was auf den Pfad eines Links folgen kann: Ende, Anzeigetext, Ueberschrift. */
const LINK_ENDS = ["]]", "|", "#"];

/** Links mit vollem Pfad (`attachmentLink`, auch mit `|…` oder `#…`) auf den neuen Ort umgeschrieben, auch in der Schreibweise von `quietLinks`. */
const retarget = (text: string, moved: readonly Move[]): string =>
  moved.reduce((out, m) => {
    const wiki = LINK_ENDS.reduce((acc, end) => acc.split(`[[${m.from}${end}`).join(`[[${m.to}${end}`), out);
    const from = quietMarks(m.from) === m.from ? null : linkDestination(m.from), to = linkDestination(m.to);
    return from === null || to === null ? wiki : [")", "#"].reduce((acc, end) => acc.split(`](${from}${end}`).join(`](${to}${end}`), wiki);
  }, text);

/** Die eigenen Links einer Notiz folgen ihren Dateien. */
async function relinkOwn(app: App, note: TFile, moved: readonly Move[]): Promise<void> {
  if (moved.length === 0) return;
  // Eine Notiz der Person im Mail-Ordner verlinkt Obsidian ohne `.md`.
  const both = moved.flatMap((m) => (m.from.endsWith(".md") ? noteMoves(m.from, m.to) : [m]));
  await editNote(app, note, (text) => retarget(text, both));
}

/** Nur die Felder einer Notiz; ihr Text (auch Code, der den alten Pfad nennt) bleibt. */
async function relinkHead(app: App, note: TFile, moved: readonly Move[]): Promise<void> {
  await editNote(app, note, (text) => {
    const { head, body } = splitFrontmatter(text);
    return retarget(head, moved) + body;
  });
}

/** Notiz und Notiz ohne `.md`: mailstone verlinkt ohne, von Hand steht beides da. */
const noteMoves = (from: string, to: string): Move[] => [{ from, to }, { from: from.replace(/\.md$/, ""), to: to.replace(/\.md$/, "") }];

/** Anlegen am geplanten Pfad, ohne je zu ueberschreiben (Kit `createExclusive`); belegt oder gerade von einem anderen Aufruf angelegt zaehlt als
 *  Fehler dieses Plans. Nicht `createNote`: `emlPath` und die Links der Notiz haengen am geplanten Pfad. */
async function createAt(app: App, path: string, data: string | ArrayBuffer): Promise<void> {
  if ((await createExclusive(app, path, data)) === null) throw new Error(`Datei existiert bereits: ${path}`);
}

export async function assertFree(app: App, path: string): Promise<void> {
  const target = normalizePath(path);
  // Bewusst `getAbstractFileByPath`: auch ein Ordner belegt den Namen.
  if (app.vault.getAbstractFileByPath(target) !== null || (await app.vault.adapter.exists(target))) throw new Error(`Datei existiert bereits: ${path}`);
}

/** Der Text einer Notiz aus der Quelle, ueber die auch geschrieben wird: dem offenen Editor samt Ungesichertem, sonst der Datei. Jeder Stand, der spaeter als
 *  `expectedContent` zurueckkommt, wird so gelesen; mit `vault.read` gaelte eine Notiz, in der jemand gerade getippt hat, immer als geaendert. */
export const noteText = (app: App, file: TFile): Promise<string> => readNoteText(obsidianWritePorts(app), file.path);

/** Die Frontmatter-Felder auf dem Stand im Augenblick des Schreibens setzen, Zeile fuer Zeile: `editFrontmatter` schreibt den ganzen Kopf neu, Kommentare und
 *  die Formatierung fremder Felder gingen verloren (an einem echten Postfach gemessen, M3-Nachlese 2026-08-30). Es ist nur der Rueckfall fuer das, was der
 *  zeilenweise Weg nicht kann (das Feld ist ein Block-Skalar): der Zustand einer Notiz darf nicht an ihrer Formatierung haengenbleiben. */
async function patchFields(app: App, file: TFile, patch: (existing: string) => { ok: true; content: string } | { ok: false }, values: Record<string, unknown>, remove: readonly string[] = []): Promise<void> {
  let done = true;
  await editNote(app, file, (existing) => {
    const set = patch(existing);
    done = set.ok;
    return set.ok ? set.content : null;
  });
  if (!done) await editFrontmatter(app, file, (fields) => {
    Object.assign(fields, values);
    for (const key of remove) delete fields[key];
  }, Object.keys(values));
}

/** Nimmt `mail_moving` aus der Notiz; ein fehlendes ist kein Fehler. */
const unmark = (app: App, file: TFile): Promise<void> => patchFields(app, file, (existing) => setFrontmatterFields({ existing, values: {}, remove: [MAIL_MOVING_KEY] }), {}, [MAIL_MOVING_KEY]);

/** Blieb ein Umzug vor dem Verschieben der Notiz stecken, zeigen ihre Verweise auf sich selbst schon auf das Ziel in `mail_moving`. Geht es nicht dorthin weiter
 *  (`next` ist ein anderer Ort, oder die Mail bleibt), zeigen sie wieder auf den Ort der Notiz. */
async function forgetTarget(app: App, note: TFile, next?: string): Promise<void> {
  const field: unknown = mailFields(app, note)?.[MAIL_MOVING_KEY];
  const target = typeof field === "string" ? normalizePath(field) : null;
  if (target === null || target === next || target === note.path) return;
  // Am Ziel kann inzwischen eine neue Mail gleichen Namens liegen. Dann nur die Felder: ein Link im Text kann ihr gelten.
  await (app.vault.getFileByPath(target) === null ? relinkOwn : relinkHead)(app, note, noteMoves(target, note.path));
}

/** Ein Plan, dessen Ziel nicht (mehr) als Datei aufzufinden ist — z. B. weil die Notiz
 *  zwischen Planung und Ausfuehrung umbenannt oder geloescht wurde. */
function missingTarget(p: NotePlan): NotePlan {
  return { kind: "skip", path: p.path, mailId: p.mailId, reason: "missing-target" };
}

/** Gerufen nach JEDEM gelungenen Schreiben eines `create`- oder `update`-Plans, mit dem Pfad des Plans (nicht normalisiert) und genau dem, was geschrieben
 *  wurde. Wirft ein Schreiben, bleibt der Ruf aus, es sei denn, der offene Editor traegt den neuen Text schon und nur das Sichern scheiterte. Fuer den Lauf-Schnappschuss (`import-eml.ts`): nur das ist das Ergebnis des Laufs, nie das, was
 *  danach zufaellig auf dem Pfad liegt (eine fremde Datei aus dem Sync). */
export type PlanWrote = (path: string, data: string | ArrayBuffer) => void;

/** `ask`: Umzuege, bei denen Obsidian nach den Links fragt, werden ausgefuehrt (der Nutzer sitzt davor, `held-moves`). Sonst bleiben sie liegen und
 *  stehen in `held`: ein Dialog, den niemand beantwortet, hielte den ganzen Abgleich an. */
export function vaultPlanExecutor(app: App, hashes: ZoneHashStore, wrote: PlanWrote = () => undefined, opts: { ask?: boolean } = {}): PlanExecutor {
  return {
    async execute(plans) {
      let created = 0;
      let updated = 0;
      let stateChanged = 0;
      const skipped: NotePlan[] = [];
      const errors: PlanExecutionResult["errors"] = [];
      // Im selben Lauf angelegte Antworten nennen den alten Pfad einer umziehenden Mail, der Link-Index kennt sie noch nicht.
      const fresh: NotePlan[] = [];
      const relocated: Move[] = [];
      const held: RelocatePlan[] = [];

      for (const p of plans) {
        try {
          if (p.kind === "create") {
            // Vor dem ersten Schreiben: an einem belegten Ziel bliebe der Anhang oder die .eml ohne Notiz liegen.
            // Der Wettlauf danach bleibt und zaehlt in `createAt`.
            for (const path of p.emlPath === null ? [p.path] : [p.emlPath, p.path]) await assertFree(app, path);
            // Die Anhaenge zuerst: scheitert die Notiz danach, liegt hoechstens eine Datei zu viel da. Bewusst wird nichts wieder
            // geloescht: auf demselben Pfad kann inzwischen die Datei des anderen Geraets liegen (Sync), oder eine zweite Mail verlinkt sie.
            for (const a of p.attachments ?? []) {
              await writeAttachment(app)(a.path, a.data);
              wrote(a.path, new Uint8Array(a.data).buffer);
            }
            await ensureFolder(app, dirOf(p.path));
            if (p.emlPath !== null) {
              await ensureFolder(app, dirOf(p.emlPath));
              await createAt(app, p.emlPath, new Uint8Array(p.eml).buffer);
              wrote(p.emlPath, new Uint8Array(p.eml).buffer);
            }
            await createAt(app, p.path, p.content);
            wrote(p.path, p.content);
            fresh.push(p);
            hashes.set(p.mailId, p.zoneHash);
            created++;
          } else if (p.kind === "update") {
            const f = app.vault.getFileByPath(normalizePath(p.path));
            if (!f) { skipped.push(missingTarget(p)); continue; }
            // Der Plan kann aelter sein als der Schreibvorgang — zwischen Lesen (buildContext)
            // und hier lag ein unbeschraenktes Formular-/Vorschau-Modal. Wenn der Aufrufer den
            // Inhalt mitgegeben hat, den der Plan voraussetzt, wird nur geschrieben, wenn die
            // Datei ihn noch genauso hat; sonst waere dies ein Lost Update (M3b-Nachlese, Fund 2). Verglichen wird im
            // selben Zug, in dem geschrieben wird, und am Text im offenen Editor.
            let done: "replaced" | "same" | "stale";
            try {
              done = p.expectedContent === undefined
                ? ((await editNote(app, f, () => p.content)).changed ? "replaced" : "same")
                : await replaceNote(app, f, p.expectedContent, p.content);
            } catch (e) {
              // Nur das Sichern scheiterte (Datei gesperrt): der offene Editor traegt den neuen Text schon, und er kommt spaeter noch auf die Platte. Der Lauf
              // muss ihn dann kennen, und die Notiz gilt in beiden Staenden nicht als von Hand geaendert.
              const now = await noteText(app, f).catch(() => null);
              if (now !== null && sameNoteText(now, p.content)) {
                wrote(p.path, p.content);
                const before = hashes.get(p.mailId);
                if (before !== null) hashes.set(p.mailId, [...new Set([...before.split(" "), p.zoneHash])].join(" "));
              }
              throw e;
            }
            if (done === "stale") {
              skipped.push({ kind: "skip", path: p.path, mailId: p.mailId, reason: "content-changed" });
              continue;
            }
            // Erst hier: kehrt das Schreiben nicht zurueck, steht vielleicht noch der alte Text da. `same`: die Notiz trug den Text schon, der Lauf hat nichts geaendert.
            if (done === "replaced") {
              // Der Lauf-Schnappschuss vergleicht Zeichen fuer Zeichen, die Notiz behaelt aber ihre eigenen Zeilenenden: gemeldet wird, was auf der Platte steht.
              const disk = await app.vault.read(f).catch(() => null);
              wrote(p.path, disk !== null && sameNoteText(disk, p.content) ? disk : p.content);
            }
            hashes.set(p.mailId, p.zoneHash);
            updated++;
          } else if (p.kind === "setState") {
            const f = app.vault.getFileByPath(normalizePath(p.path));
            if (!f) { skipped.push(missingTarget(p)); continue; }
            await patchFields(app, f, (existing) => setFrontmatterField({ existing, key: p.stateField, value: p.state }), { [p.stateField]: p.state });
            // Gezaehlt wird der ausgefuehrte Plan, nicht der Schreibvorgang: steht der Zustand
            // schon richtig, ist der Plan trotzdem erledigt.
            stateChanged++;
          } else if (p.kind === "setMarkers") {
            // Geplant ist der neue Ort; bleibt die Mail liegen, gehoeren die Markierungen an den alten.
            const f = app.vault.getFileByPath(normalizePath(held.find((h) => h.to === p.path)?.path ?? p.path));
            if (!f) { skipped.push(missingTarget(p)); continue; }
            // Wahrheitswerte als YAML-Literal: als Text („"true"“) griffe kein Bases-Filter auf die Checkbox.
            const flags = Object.entries(p.values).filter(([, v]) => typeof v === "boolean");
            await patchFields(app, f, (existing) => setFrontmatterFields({
              existing,
              values: Object.fromEntries(Object.entries(p.values).filter(([, v]) => typeof v !== "boolean")),
              literals: Object.fromEntries(flags.map(([k, v]) => [k, String(v)])),
            }), p.values);
            stateChanged++;
          } else if (p.kind === "endMove") {
            const f = app.vault.getFileByPath(normalizePath(p.path));
            if (f) {
              await forgetTarget(app, f);
              await unmark(app, f);
            }
          } else if (p.kind === "relocate") {
            const f = app.vault.getFileByPath(normalizePath(p.path));
            if (!f) { skipped.push(missingTarget(p)); continue; }
            const thread = p.to === p.path ? strandedMails(app, p) : await threadMails(app, p);
            const linked = await linkedPaths(app, f, p, fresh.map((x) => normalizePath(x.path)), thread);
            if (linked.size > 0 && opts.ask !== true && !linksFollowMoves(app)) { held.push(p); continue; }
            const values: Record<string, string> = { [p.sourceField]: p.source, [p.stateField]: "live" };
            const fields = mailFields(app, f);
            // Den Link auf die .eml selbst mitziehen: `renameFile` tut es nur mit „Interne Links automatisch aktualisieren“. Verglichen wird, wohin er fuehrt:
            // er kann auch relativ oder gekuerzt dastehen.
            const oldLink: unknown = fields?.[MAIL_EML_KEY];
            const shown = p.eml && typeof oldLink === "string" ? resolveLinkTarget(app, oldLink, f.path) : null;
            const follows = p.eml !== null && shown !== null && (shown.ok ? shown.file.path === normalizePath(p.eml.from) : isThere(app, p.eml));
            const newLink = p.eml !== null && follows ? wikilinkOf(p.eml.to) : null;
            if (newLink !== null) values[MAIL_EML_KEY] = newLink;
            // Erst umziehen, dann die Herkunft schreiben: scheitert der Umzug, geht das schon Verschobene zurueck, die alte Herkunft
            // bleibt stehen und der naechste Lauf versucht denselben Umzug wieder. Was sich nicht zuruecklegen laesst, bekommt seine Links.
            const target = normalizePath(p.to);
            // Auch wenn die Mail bleibt: die Marke faellt unten weg, danach wuesste niemand mehr, wohin ihre Verweise schon zeigen.
            await forgetTarget(app, f, target);
            if (p.to !== p.path || p.was !== undefined) {
              let stuck: { reason: unknown } | null = null;
              // Vor dem ersten Verschieben, nie danach: bei offener Link-Frage schreibt niemand in die Notiz.
              if (p.to !== p.path) await patchFields(app, f, (existing) => setFrontmatterField({ existing, key: MAIL_MOVING_KEY, value: target }), { [MAIL_MOVING_KEY]: target });
              // Liegt die Notiz trotz des Fehlers am Ziel, folgen ihr die Felder der anderen Mails jetzt; die alte Herkunft bleibt, damit der naechste Lauf den Rest holt.
              try { await relocateFiles(app, f, p, linked); } catch (e) {
                if (f.path !== target) {
                  // Liess sich eine Datei nicht zuruecklegen, bleibt die Marke: der naechste Abgleich zieht die Notiz ihr nach.
                  if (!filesOf(p).some((m) => isThere(app, m))) await unmark(app, f).catch(() => undefined);
                  throw e;
                }
                stuck = { reason: e };
              }
              const moves = noteMoves(p.was ?? p.path, target);
              relocated.push(...moves);
              // Erst nach einer Rueckfrage: Obsidian setzt seine Links danach an die Stellen von vorher. Scheitert eine, gilt die Mail trotzdem als umgezogen.
              for (const other of thread) {
                try { await relinkHead(app, other, moves); } catch (e) { errors.push({ plan: p, message: errorMessage(e) }); }
              }
              if (stuck !== null) throw stuck.reason;
            }
            await patchFields(app, f, (existing) => setFrontmatterFields({ existing, values, remove: [MAIL_MOVING_KEY] }), values, [MAIL_MOVING_KEY]);
            await trashEmptyFolders(app, p.ownFolders ?? [], (file, e) => { errors.push({ plan: p, message: errorMessage(e), file }); });
            stateChanged++;
          } else {
            skipped.push(p);
          }
        } catch (e) {
          errors.push({ plan: p, message: errorMessage(e), ...(e instanceof StuckFile ? { file: e.file } : {}) });
        }
      }
      for (const p of relocated.length > 0 ? fresh : []) {
        try {
          const f = app.vault.getFileByPath(normalizePath(p.path));
          if (f) await relinkOwn(app, f, relocated);
        } catch (e) {
          errors.push({ plan: p, message: errorMessage(e) });
        }
      }
      return { created, updated, skipped, stateChanged, errors, ...(held.length > 0 ? { held } : {}) };
    },
  };
}

/** Legt eine Anlage im Vault an und stellt den Zielordner sicher. Eigene Pfadzerlegung
 *  statt des modulinternen `dirOf`: ein Anhangordner auf Vault-Ebene liefert einen Pfad
 *  ohne "/", und `dirOf` schnitte dann das letzte Zeichen des Dateinamens ab. */
export function writeAttachment(app: App): (path: string, data: Uint8Array) => Promise<void> {
  return async (path, data) => {
    const p = normalizePath(path);
    const dir = vaultDirname(p);
    if (dir !== "") await ensureFolder(app, dir);
    await createAt(app, p, new Uint8Array(data).buffer);
  };
}

/** Legt eine .eml in den Papierkorb (`fileManager.trashFile` folgt der Einstellung des Vaults;
 *  je nach Einstellung loescht das endgueltig). Der einzige Weg, der eine
 *  Datei entfernt, und deshalb eng: nur eine `.eml`, nie eine Notiz oder ein Anhang. Eine Datei, die
 *  nicht mehr da ist, gilt als erledigt. */
export function trashEml(app: App): (path: string) => Promise<void> {
  return async (path) => {
    if (!path.toLowerCase().endsWith(".eml")) throw new Error(`trashEml: nur .eml-Dateien, nicht ${path}`);
    const f = app.vault.getFileByPath(normalizePath(path));
    if (f) await app.fileManager.trashFile(f);
  };
}

export function findMailNotes(app: App, idField: string): Map<string, TFile> {
  const out = new Map<string, TFile>();
  for (const f of app.vault.getMarkdownFiles()) {
    const id: unknown = mailFields(app, f)?.[idField];
    if (typeof id === "string" && id) out.set(id, f);
  }
  return out;
}

/** Wohin `mail_eml` fuehrt: `null` ins Leere, ohne Eintrag kein Feld oder kein Link darin. Ein blosser Pfad ohne Klammern ist keiner: beim Umzug schriebe ihn
 *  niemand um. */
function emlTarget(app: App, value: unknown, path: string): Pick<MailIndexEntry, "eml"> {
  if (typeof value !== "string") return {};
  const link = resolveLinkTarget(app, value, path);
  if (link.target === null || link.target.syntax === "bare") return {};
  return { eml: link.ok ? link.file.path : null };
}

/** Die Vault-Pfade, auf die Links der Notiz zeigen und an denen nichts liegt; ein Link mit `./` oder `../` zaehlt vom Ordner der Notiz aus. */
function deadLinks(app: App, path: string): Pick<MailIndexEntry, "dead"> {
  const dead = Object.keys(app.metadataCache.unresolvedLinks?.[path] ?? {}).flatMap((link) => {
    if (!/^\.\.?\//.test(link)) return [link];
    const full = resolveRelPath(vaultDirname(path), link);
    return full.ok ? [full.path] : [];
  });
  return dead.length > 0 ? { dead } : {};
}

/** Wie findMailNotes, liefert aber zusaetzlich Zustand und Herkunft — der Sync braucht beide,
 *  um fremde Notizen (anderes Konto, Import ohne mail_source) nicht anzufassen. */
export function mailIndex(app: App, profile: MailProfile): MailIndex {
  const out: MailIndex = new Map();
  for (const f of app.vault.getMarkdownFiles()) {
    const fm = mailFields(app, f);
    const id: unknown = fm?.[profile.idField];
    if (typeof id !== "string" || !id) continue;
    const state: unknown = fm?.[profile.stateField];
    const source: unknown = fm?.[profile.sourceField];
    const moving: unknown = fm?.[MAIL_MOVING_KEY];
    out.set(id, {
      path: f.path, state: typeof state === "string" ? state : null, source: typeof source === "string" ? source : null,
      links: Object.keys(app.metadataCache.resolvedLinks?.[f.path] ?? {}),
      ...emlTarget(app, fm?.[MAIL_EML_KEY], f.path),
      ...deadLinks(app, f.path),
      ...(typeof moving === "string" ? { moving } : {}),
      ...(profile.serverMarkers ? { markers: { flagged: fm?.[MARKER_FIELDS.flagged], answered: fm?.[MARKER_FIELDS.answered], keywords: fm?.[MARKER_FIELDS.keywords] } } : {}),
    });
  }
  return out;
}

/** Gezielte Suche fuer EINE Message-ID, mit Abbruch beim Treffer — anders als `mailIndex()`
 *  baut sie keinen vollstaendigen Index auf. Gedacht fuer Aufrufer wie das Polling in
 *  `create-task-flow.ts` (Task 6), das in kurzem Takt wiederholt nach genau einer ID sucht;
 *  ein voller `mailIndex()`-Aufbau pro Tick waere bei 1s-Takt und 30s-Frist bis zu 31 volle
 *  Vault-Scans auf dem UI-Thread (dasselbe Muster wie `fetch.ts:50`, dort schon einmal
 *  behoben). Normalisiert BEIDE Seiten (Fix-Runde 1, Minor 5): eine von Hand mit spitzen
 *  Klammern geschriebene `mail_id` im Frontmatter traf sonst nie, obwohl `imVault` im
 *  Posteingang (das denselben Weg ueber `normalizeKnownIds` geht) sie als vorhanden zeigt. */
export function findNotePathForMailId(app: App, profile: MailProfile, mailId: string): string | null {
  const gesucht = normalizeMessageId(mailId) ?? mailId;
  for (const f of app.vault.getMarkdownFiles()) {
    const id: unknown = mailFields(app, f)?.[profile.idField];
    if (typeof id !== "string" || !id) continue;
    if ((normalizeMessageId(id) ?? id) === gesucht) return f.path;
  }
  return null;
}

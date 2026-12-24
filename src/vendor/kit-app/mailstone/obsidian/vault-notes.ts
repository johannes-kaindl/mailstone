// vendored from obsidian-kit@0.164.6, src/apps/mailstone/obsidian/vault-notes.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { linkPointsTo } from "../../../kit/link-target";
import { MAIL_EML_KEY } from "../core/commands/eml";
import { wikilinkOf } from "../../../kit/frontmatter";
import { MARKER_FIELDS } from "../core/mirror/markers";
import { normalizePath, TFile, type App } from "obsidian";
import { createExclusive } from "../../../kit-obsidian/path-reservation";
import type { NotePlan } from "../core/mirror/plan";
import type { PlanExecutionResult, PlanExecutor, ZoneHashStore } from "../core/mirror/execute";
import type { MailIndex } from "../core/mirror/apply";
import type { MailProfile } from "../core/mirror/profile";
import { setFrontmatterField, setFrontmatterFields } from "../core/merge/merge";
import { normalizeMessageId } from "../../../code-kit/mail-headers";
import { ensureVaultFolder } from "../../../kit-obsidian/vault-folder";
import { vaultDirname } from "../../../kit/vault-path";
import { errorMessage } from "../../../code-kit/error-message";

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

/** Ob laut `metadataCache.resolvedLinks` eine andere Notiz als `own` auf `path` zeigt. */
function linkedElsewhere(app: App, path: string, own: readonly string[]): boolean {
  const index = app.metadataCache.resolvedLinks as Record<string, Record<string, number> | undefined> | undefined;
  return Object.entries(index ?? {}).some(([source, targets]) => !own.includes(source) && !!targets && Object.prototype.hasOwnProperty.call(targets, path));
}

/** Wie `linkedElsewhere`, dazu Canvas-Dateien, die den vollen Pfad nennen (der Link-Index kennt sie nicht). Der blosse Dateiname genuegt
 *  nicht: jede Mail kann ein `Bericht.pdf` haben. Ein unlesbares Canvas zaehlt als Verweis. */
async function usedElsewhere(app: App, path: string, own: readonly string[]): Promise<boolean> {
  if (linkedElsewhere(app, path, own)) return true;
  const names = [JSON.stringify(path).slice(1, -1), encodeURI(path), ...(path.endsWith(".md") ? [`[[${path.slice(0, -3)}`] : [])];
  for (const canvas of app.vault.getFiles().filter((x) => x.extension === "canvas")) {
    try {
      const text = await app.vault.cachedRead(canvas);
      if (names.some((n) => text.includes(n))) return true;
    } catch { return true; }
  }
  return false;
}

/** Zieht Notiz, `.eml` und die Dateien des Notizordners um (Reihenfolge: Notiz zuletzt). `renameFile` fragt ohne „Interne Links
 *  automatisch aktualisieren“ je Link-Ziel per Dialog und haelt den Lauf an; die eigenen Links schreibt der Aufrufer selbst, nur wenn
 *  jemand anderes auf eine Datei zeigt, zieht Obsidian dessen Verweis mit. */
async function relocateFiles(app: App, note: TFile, p: Extract<NotePlan, { kind: "relocate" }>): Promise<void> {
  const target = normalizePath(p.to);
  const own = [p.path, target];
  // `linked` sagt, ob mit Link-Nachzug verschoben wurde. Zurueck geht es auf demselben Weg: den neuen Ort kennt der Link-Index noch nicht.
  const move = async (from: string, to: string, linked?: boolean): Promise<boolean | null> => {
    const file = app.vault.getFileByPath(normalizePath(from));
    if (!file) return null;
    await ensureFolder(app, dirOf(normalizePath(to)));
    const withLinks = linked ?? (await usedElsewhere(app, file.path, own));
    if (withLinks) await app.fileManager.renameFile(file, normalizePath(to));
    else await app.vault.rename(file, normalizePath(to));
    return withLinks;
  };
  const moved: { from: string; to: string; linked: boolean }[] = [];
  // Verweise der Notiz auf sich selbst (`mail_thread` der Wurzel): ohne Link-Nachzug, auch nach einem abgelehnten, schreibt sie niemand um.
  const self = [{ from: p.path, to: target }, { from: p.path.replace(/\.md$/, ""), to: target.replace(/\.md$/, "") }];
  try {
    for (const m of [...(p.eml ? [p.eml] : []), ...(p.files ?? [])]) {
      const linked = await move(m.from, m.to);
      if (linked !== null) moved.push({ ...m, linked });
    }
    await ensureFolder(app, dirOf(target));
    // Relative Links in der Notiz zieht nur `renameFile` nach.
    if (/\]\(\.\.?\/|\[\[\.\.?\//.test(await app.vault.cachedRead(note)) || (await usedElsewhere(app, note.path, own))) await app.fileManager.renameFile(note, target);
    else await app.vault.rename(note, target);
  } catch (e) {
    // Wirft erst der Link-Nachzug nach dem Verschieben der Notiz, liegt sie schon am Ziel: dann bleiben ihre Dateien auch dort.
    const stuck: { from: string; to: string }[] = note.path === target ? [...moved] : [];
    for (const m of note.path === target ? [] : [...moved].reverse()) {
      try { await move(m.to, m.from, m.linked); } catch { stuck.push(m); }
    }
    const eml = stuck.find((m) => m.from === p.eml?.from);
    await relinkOwn(app, note, [...stuck.filter((m) => m !== eml), ...(note.path === target ? self : [])]);
    const link = eml ? wikilinkOf(eml.to) : null;
    if (link !== null) await patchFields(app, note, (existing) => setFrontmatterFields({ existing, values: { [MAIL_EML_KEY]: link } }));
    throw e;
  }
  await relinkOwn(app, note, [...moved.filter((m) => m.from !== p.eml?.from), ...self]);
}

/** Die eigenen Anhang-Links (voller Pfad, `attachmentLink`, auch mit `|…` oder `#…`) folgen ihren Dateien. */
async function relinkOwn(app: App, note: TFile, moved: readonly { from: string; to: string }[]): Promise<void> {
  if (moved.length === 0) return;
  await app.vault.process(note, (text) => moved.reduce((out, m) => ["]]", "|", "#"].reduce((acc, end) => acc.split(`[[${m.from}${end}`).join(`[[${m.to}${end}`), out), text));
}

/** Anlegen am geplanten Pfad, ohne je zu ueberschreiben (Kit `createExclusive`); belegt oder gerade von einem anderen Aufruf angelegt zaehlt als
 *  Fehler dieses Plans. Nicht `createNote`: `emlPath` und die Links der Notiz haengen am geplanten Pfad. */
async function createAt(app: App, path: string, data: string | ArrayBuffer): Promise<void> {
  if ((await createExclusive(app, path, data)) === null) throw new Error(`Datei existiert bereits: ${path}`);
}

async function assertFree(app: App, path: string): Promise<void> {
  const target = normalizePath(path);
  if (app.vault.getAbstractFileByPath(target) !== null || (await app.vault.adapter.exists(target))) throw new Error(`Datei existiert bereits: ${path}`);
}

/** `vault.process` gibt den BOM mit, `vault.read` (und damit jeder Plan und der Zeilenleser) nicht. */
const withoutBom = (text: string): string => text.replace(/^\uFEFF/, "");

/** Die Frontmatter-Felder auf dem Stand im Augenblick des Schreibens setzen. `false`: der zeilenweise Weg kann das Feld nicht. */
async function patchFields(app: App, file: TFile, patch: (existing: string) => { ok: true; content: string } | { ok: false }): Promise<boolean> {
  let done = true;
  await app.vault.process(file, (raw) => {
    const existing = withoutBom(raw);
    const set = patch(existing);
    done = set.ok;
    // Scheitert der zeilenweise Weg, geht der BOM trotzdem weg: sonst setzte der Rueckfall `processFrontMatter` einen zweiten Block davor.
    if (!set.ok) return existing;
    return set.content === existing ? raw : set.content;
  });
  return done;
}

/** Ein Plan, dessen Ziel nicht (mehr) als Datei aufzufinden ist — z. B. weil die Notiz
 *  zwischen Planung und Ausfuehrung umbenannt oder geloescht wurde. */
function missingTarget(p: NotePlan): NotePlan {
  return { kind: "skip", path: p.path, mailId: p.mailId, reason: "missing-target" };
}

/** Gerufen nach JEDEM gelungenen Schreiben eines `create`- oder `update`-Plans, mit dem Pfad des Plans (nicht normalisiert) und genau dem, was geschrieben
 *  wurde. Wirft ein Schreiben, bleibt der Ruf aus. Fuer den Lauf-Schnappschuss (`import-eml.ts`): nur das ist das Ergebnis des Laufs, nie das, was
 *  danach zufaellig auf dem Pfad liegt (eine fremde Datei aus dem Sync). */
export type PlanWrote = (path: string, data: string | ArrayBuffer) => void;

export function vaultPlanExecutor(app: App, hashes: ZoneHashStore, wrote: PlanWrote = () => undefined): PlanExecutor {
  return {
    async execute(plans) {
      let created = 0;
      let updated = 0;
      let stateChanged = 0;
      const skipped: NotePlan[] = [];
      const errors: { plan: NotePlan; message: string }[] = [];
      // Im selben Lauf angelegte Antworten nennen den alten Pfad einer umziehenden Mail, der Link-Index kennt sie noch nicht.
      const fresh: NotePlan[] = [];
      const relocated: { from: string; to: string }[] = [];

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
            // Datei ihn noch genauso hat; sonst waere dies ein Lost Update (M3b-Nachlese, Fund 2). Verglichen wird innerhalb von
            // `vault.process`, sonst faende eine Aenderung zwischen Vergleich und Schreiben keine Beachtung.
            let stale = false;
            await app.vault.process(f, (current) => {
              stale = p.expectedContent !== undefined && withoutBom(current) !== p.expectedContent;
              return stale ? current : p.content;
            });
            if (stale) {
              skipped.push({ kind: "skip", path: p.path, mailId: p.mailId, reason: "content-changed" });
              continue;
            }
            wrote(p.path, p.content);
            hashes.set(p.mailId, p.zoneHash);
            updated++;
          } else if (p.kind === "setState") {
            const f = app.vault.getFileByPath(normalizePath(p.path));
            if (!f) { skipped.push(missingTarget(p)); continue; }
            // Zeilenweise statt ueber `fileManager.processFrontMatter`: die API liest den Block
            // als YAML und schreibt ihn komplett neu — Kommentare gehen dabei verloren und die
            // Formatierung fremder Felder wird umgeschrieben (an einem echten Postfach gemessen,
            // M3-Nachlese 2026-08-30). Dieselbe Zurueckhaltung uebt der Rest des Moduls schon.
            if (!(await patchFields(app, f, (existing) => setFrontmatterField({ existing, key: p.stateField, value: p.state })))) {
              // Rueckfall fuer den einen Fall, den der zeilenweise Weg nicht kann: das Feld liegt
              // als Block-Skalar vor. Dann ist eine Re-Serialisierung besser als ein stiller
              // Nicht-Schreibvorgang — der Zustand einer Notiz darf nicht an ihrer Formatierung
              // haengenbleiben.
              await app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => {
                fm[p.stateField] = p.state;
              });
            }
            // Gezaehlt wird der ausgefuehrte Plan, nicht der Schreibvorgang: steht der Zustand
            // schon richtig, ist der Plan trotzdem erledigt.
            stateChanged++;
          } else if (p.kind === "setMarkers") {
            const f = app.vault.getFileByPath(normalizePath(p.path));
            if (!f) { skipped.push(missingTarget(p)); continue; }
            // Wahrheitswerte als YAML-Literal: als Text („"true"“) griffe kein Bases-Filter auf die Checkbox.
            const flags = Object.entries(p.values).filter(([, v]) => typeof v === "boolean");
            const patched = await patchFields(app, f, (existing) => setFrontmatterFields({
              existing,
              values: Object.fromEntries(Object.entries(p.values).filter(([, v]) => typeof v !== "boolean")),
              literals: Object.fromEntries(flags.map(([k, v]) => [k, String(v)])),
            }));
            if (!patched) {
              await app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => { Object.assign(fm, p.values); });
            }
            stateChanged++;
          } else if (p.kind === "relocate") {
            const f = app.vault.getFileByPath(normalizePath(p.path));
            if (!f) { skipped.push(missingTarget(p)); continue; }
            const values: Record<string, string> = { [p.sourceField]: p.source, [p.stateField]: "live" };
            // Den Link auf die .eml selbst mitziehen: `renameFile` tut es nur mit „Interne Links automatisch aktualisieren“.
            const oldLink: unknown = app.metadataCache.getFileCache(f)?.frontmatter?.[MAIL_EML_KEY];
            const newLink = p.eml && linkPointsTo(oldLink, p.eml.from) && app.vault.getFileByPath(normalizePath(p.eml.from)) ? wikilinkOf(p.eml.to) : null;
            if (newLink !== null) values[MAIL_EML_KEY] = newLink;
            // Erst umziehen, dann schreiben, die Notiz zuletzt: scheitert eine Datei, geht das schon Verschobene zurueck, die alte Herkunft
            // bleibt stehen und der naechste Lauf versucht denselben Umzug wieder. Was sich nicht zuruecklegen laesst, bekommt seine Links.
            if (p.to !== p.path) {
              await relocateFiles(app, f, p);
              const to = normalizePath(p.to);
              relocated.push({ from: p.path, to }, { from: p.path.replace(/\.md$/, ""), to: to.replace(/\.md$/, "") });
            }
            if (!(await patchFields(app, f, (existing) => setFrontmatterFields({ existing, values })))) {
              await app.fileManager.processFrontMatter(f, (fm: Record<string, unknown>) => { Object.assign(fm, values); });
            }
            stateChanged++;
          } else {
            skipped.push(p);
          }
        } catch (e) {
          errors.push({ plan: p, message: errorMessage(e) });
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
      return { created, updated, skipped, stateChanged, errors };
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
    const id: unknown = app.metadataCache.getFileCache(f)?.frontmatter?.[idField];
    if (typeof id === "string" && id) out.set(id, f);
  }
  return out;
}

/** Wie findMailNotes, liefert aber zusaetzlich Zustand und Herkunft — der Sync braucht beide,
 *  um fremde Notizen (anderes Konto, Import ohne mail_source) nicht anzufassen. */
export function mailIndex(app: App, profile: MailProfile): MailIndex {
  const out: MailIndex = new Map();
  for (const f of app.vault.getMarkdownFiles()) {
    const fm = app.metadataCache.getFileCache(f)?.frontmatter;
    const id: unknown = fm?.[profile.idField];
    if (typeof id !== "string" || !id) continue;
    const state: unknown = fm?.[profile.stateField];
    const source: unknown = fm?.[profile.sourceField];
    out.set(id, {
      path: f.path, state: typeof state === "string" ? state : null, source: typeof source === "string" ? source : null,
      ...(profile.attachmentNoteFolder ? { links: Object.keys(app.metadataCache.resolvedLinks?.[f.path] ?? {}) } : {}),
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
    const id: unknown = app.metadataCache.getFileCache(f)?.frontmatter?.[profile.idField];
    if (typeof id !== "string" || !id) continue;
    if ((normalizeMessageId(id) ?? id) === gesucht) return f.path;
  }
  return null;
}

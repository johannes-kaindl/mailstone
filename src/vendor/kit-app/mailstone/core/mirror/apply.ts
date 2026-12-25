// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/mirror/apply.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Server-Stand x Vault-Stand -> NotePlan[]. Der Sync legt Neues an und setzt mail_state; er
// rendert nie eine bestehende Notiz neu (Spec § 2.2, Merge-Regel 5) — deshalb geht hier
// ausnahmslos allowUpdate: false an planMailNote.
import type { ParsedMail } from "../../../../code-kit/eml-parse";
import { assignRunPaths, pathsFor, planMailNote, type NotePlan } from "./plan";
import { emlPathFor } from "../commands/eml";
import { isFolderNote, vaultDirname } from "../../../../kit/vault-path";
import type { MailProfile } from "./profile";
import { markerPatch, type MarkerValues, type Markers } from "./markers";
import type { OriginalFacts } from "../transform/original-facts";
import type { KnownThreadNote } from "../thread/create-links";
import { threadExtrasForRun } from "../thread/for-run";
import type { AttachmentTargets } from "./attachments";

/** Ein Eintrag des Vault-Index. `state: null` heisst "Notiz ohne Zustandsfeld" — zusammen mit
 *  einer zu diesem Lauf passenden `source` ergibt das einen detach-Plan, sobald die Mail nicht
 *  mehr auf dem Server liegt: der Zweig prueft auf `!== "detached"`, nicht auf `=== "live"`.
 *  Eine fremde `source` schuetzt die Notiz dagegen unabhaengig vom Zustand. */
export interface MailIndexEntry { path: string; state: string | null; source: string | null; /** `mail_moving`: ihr Pfad am Ziel, solange sie umzieht. */ moving?: string; markers?: MarkerValues; /** Verlinkte Ziele der Notiz. */ links?: string[];
  /** Wohin `mail_eml` fuehrt; `null`: ins Leere. Fehlt ohne Feld oder wenn kein Link darin steht. */ eml?: string | null;
  /** Vault-Pfade, auf die Links der Notiz zeigen und an denen nichts liegt. */ dead?: string[] }
export type MailIndex = Map<string, MailIndexEntry>;

/** Wo eine Mail liegt: `source` = "<accountId>/<serverordner>", `folder` = der Vault-Basisordner dazu (vor dem Jahr). */
export interface Placement { source: string; folder: string }

export interface ApplyInput {
  profile: MailProfile;
  /** "<accountId>/<ordner>" — identifiziert die Notizen, fuer die DIESER Lauf zustaendig ist. */
  source: string;
  syncedAt: Date;
  index: MailIndex;
  /** Alle im Vault schon belegten Pfade — MUSS vorbesetzt uebergeben werden, nicht leer.
   *  `planSync` traegt neu vergebene Pfade hier nach, um Kollisionen innerhalb EINES Laufs zu
   *  vermeiden; ein leeres Set laesst den Lauf Pfade vergeben, die es bereits gibt. */
  takenPaths: Set<string>;
  /** Frisch geholte Mails, die im Vault noch fehlen. */
  fetched: { mail: ParsedMail; eml: Uint8Array }[];
  /** Alle mailIds, die JETZT im Allowlist-Ordner liegen (auch die laengst bekannten). */
  onServer: Set<string>;
  linkFor?: (id: string) => string | null;
  /** Die Notizen im Vault fuer den Vorgangswert (A3). Wird nur gerufen, wenn `threadField` gilt und der
   *  Lauf neue Mails hat. */
  threadNotes?: () => readonly KnownThreadNote[];
  /** Mail-ID -> Werte aus der Original-Mail, vor einem Transformer berechnet (A5, Schritt 1). Fehlt eine Mail darin,
   *  gilt fuer sie die Ableitung aus der Mail selbst. */
  facts?: ReadonlyMap<string, OriginalFacts>;
  /** Mail-ID -> Ziele der Anhaenge (A6), vorab von der Obsidian-Schicht aufgeloest. Fehlt eine Mail darin, bekommt ihre Notiz keine Anhangdateien. */
  attachmentTargets?: ReadonlyMap<string, AttachmentTargets>;
  /** Unterordner des Postfachs: Mail-ID -> Fundort der neuen Mails. Fehlt ein Eintrag, gelten `source` und der Zielordner. */
  placement?: ReadonlyMap<string, Placement>;
  /** Fuer welche `mail_source` dieser Lauf zustaendig ist. Fehlt es: genau `source`. */
  owns?: (source: string) => boolean;
  /** Mail-ID -> alle Fundorte auf dem Server, Wurzel zuerst. NUR bei einem vollstaendigen Lauf: aus „liegt nicht mehr am alten
   *  Ort“ folgt ein Umzug. Ohne das Feld wird nie umgezogen. */
  locations?: ReadonlyMap<string, readonly Placement[]>;
  /** Vault-Basisordner zu einer eigenen `mail_source`; nur zusammen mit `locations`. */
  baseFolderOf?: (source: string) => string;
  /** Alle gespiegelten Ordner; nur zusammen mit `locations`. */
  mirrors?: readonly Placement[];
  /** Mail-ID -> Markierungen auf dem Server (Vereinigung aller Fundorte). Fehlt es, bleiben die Felder unberuehrt. */
  markers?: ReadonlyMap<string, Markers>;
  /** Duerfen bestehende Notizen nachgezogen werden? Nur bei vollstaendigem Lauf: sonst saehe ein ungelesener Ordner wie ein
   *  entfernter Stern aus. */
  updateMarkers?: boolean;
}

/** Wo unter dem Basisordner `base` eine Notiz liegt: direkt, bei `yearSubfolder` im Jahr, oder darunter in einem Ordner ihres Namens (`nested`; ob der von
 *  Mailstone ist, sagt `ownFolder`). `null`: der Nutzer hat sie selbst einsortiert. */
function placeUnder(profile: MailProfile, path: string, base: string): { year: string; nested: boolean } | null {
  const yearOf = (dir: string): string | null => {
    if (dir === base) return "";
    return profile.yearSubfolder && dir.startsWith(`${base}/`) && /^\d{4}$/.test(dir.slice(base.length + 1)) ? dir.slice(base.length) : null;
  };
  const dir = vaultDirname(path);
  const flat = yearOf(dir);
  if (flat !== null) return { year: flat, nested: false };
  const own = isFolderNote(path) ? yearOf(vaultDirname(dir)) : null;
  return own === null ? null : { year: own, nested: true };
}

/** Ob der Ordner einer Notiz mit ihr umzieht: mit eingeschaltetem „Ordner je Notiz“ immer, sonst nur, wenn ihre `.eml` darin liegt, denn die legt nur Mailstone
 *  dorthin (Johannes 2026-12-25), auch wenn die Person Notiz und Ordner umbenannt hat und nur noch der Link auf sie zeigt. Der Eintrag in `attachments` taugt
 *  nicht dafuer: er steht auch in Notizen, deren Anhaenge nie gespeichert wurden, und trifft dann einen von Hand oder von note-encapsulator angelegten Ordner. */
const ownFolder = (profile: MailProfile, owner: string, taken: ReadonlySet<string>, mailNotes: MailNotes, ...notes: string[]): boolean =>
  profile.attachmentNoteFolder || notes.some((note) => emlOf(profile, owner, note, taken, mailNotes) !== null);

/** Die Mail-Notizen des Vaults mit dem, was sie verlinken. */
type MailNotes = ReadonlyMap<string, Pick<MailIndexEntry, "links" | "eml" | "dead">>;
const linksOf = (mailNotes: MailNotes, note: string): readonly string[] => mailNotes.get(note)?.links ?? [];
/** Welche `.eml` eine Notiz fuer ihre haelt: was `mail_eml` sagt; ohne das Feld (alte Notiz) zaehlen die Links im Text. */
const emlLinks = (mailNotes: MailNotes, note: string): readonly string[] => {
  const eml = mailNotes.get(note)?.eml;
  return eml === undefined ? linksOf(mailNotes, note).filter((l) => l.endsWith(".eml")) : eml === null ? [] : [eml];
};

/** Der Ordner einer Notiz und sein `.eml`-Ordner, der zuerst. */
const foldersOf = (profile: MailProfile, note: string): string[] => [`${vaultDirname(note)}/${profile.emlSubfolder}`, vaultDirname(note)];

/** Die `.eml` zur Notiz am Ort `path`: die mit ihrem Namen, sonst die eine im `.eml`-Ordner daneben, auf die nur ihre Links zeigen (die Person hat die Notiz
 *  umbenannt, oder sie bekam am Ziel eine Nummer dazu). Der Name zaehlt nicht, wenn nur eine andere Mail auf diese `.eml` zeigt: dann
 *  traegt die Notiz den frueheren Namen dieser Mail. `owner`: wo die Notiz jetzt liegt. */
function emlOf(profile: MailProfile, owner: string, path: string, taken: ReadonlySet<string>, mailNotes: MailNotes): string | null {
  const own = emlPathFor(profile, path);
  const dir = vaultDirname(own);
  const linked = emlLinks(mailNotes, owner).filter((l) => vaultDirname(l) === dir && taken.has(l));
  const claimed = (l: string): boolean => [...mailNotes.keys()].some((note) => note !== owner && emlLinks(mailNotes, note).includes(l));
  if (taken.has(own) && (linked.includes(own) || !claimed(own))) return own;
  const others = (l: string): boolean => taken.has(`${vaultDirname(path)}${l.slice(dir.length).replace(/\.eml$/, ".md")}`) || claimed(l);
  const [eml, second] = linked.filter((l) => !others(l));
  return eml !== undefined && second === undefined ? eml : null;
}

/** Was mit der Notiz `path` umzieht: ihre `.eml` und aus einem Notizordner alle Dateien ausser denen anderer Mail-Notizen darin: liegt eine in einem
 *  Unterordner, bleibt er ganz; liegt sie direkt daneben, bleiben sie, ihre `.eml` und was sie verlinkt. */
function belongings(profile: MailProfile, owner: string, path: string, nested: boolean, taken: ReadonlySet<string>, mailNotes: MailNotes): { eml: string | null; files: string[] } {
  const dir = vaultDirname(path);
  const eml = emlOf(profile, owner, path, taken, mailNotes);
  const others = new Set<string>([path, eml ?? emlPathFor(profile, path)]);
  const otherDirs: string[] = [];
  for (const other of nested ? mailNotes.keys() : []) {
    if (other === path || !other.startsWith(`${dir}/`)) continue;
    const sub = vaultDirname(other);
    if (sub !== dir) otherDirs.push(`${sub}/`);
    else for (const p of [other, emlPathFor(profile, other), ...linksOf(mailNotes, other)]) others.add(p);
  }
  const files = nested ? [...taken].filter((p) => p.startsWith(`${dir}/`) && !others.has(p) && !otherDirs.some((d) => p.startsWith(d))) : [];
  return { eml, files };
}

type Relocation = Pick<Extract<NotePlan, { kind: "relocate" }>, "to" | "was" | "eml" | "files" | "ownFolders">;

/** Wohin eine Notiz zieht, deren Mail den Ordner gewechselt hat. Bewegt wird nur, was noch dort liegt, wo Mailstone es ablegte; alles andere hat der
 *  Nutzer selbst einsortiert. */
function relocation(profile: MailProfile, path: string, from: string, to: string, taken: Set<string>, mailNotes: MailNotes): Relocation {
  if (from === to) return { to: path, eml: null };
  const at = placeUnder(profile, path, from);
  if (at === null || (at.nested && !ownFolder(profile, path, taken, mailNotes, path))) return leftBehind(profile, path, from, to, taken, mailNotes);
  const dir = vaultDirname(path);
  const base = path.slice(dir.length + 1).replace(/\.md$/, "");
  const own = belongings(profile, path, path, at.nested, taken, mailNotes);
  const free = pathsFor(profile, `${to}${at.year}`, base, taken, at.nested);
  // Verlinktes zuerst: bricht der Umzug ab, erkennt `goOn` ihn an einer Datei, auf die die Notiz zeigt.
  const links = linksOf(mailNotes, path);
  const files = [...own.files.filter((p) => links.includes(p)), ...own.files.filter((p) => !links.includes(p))].map((p) => ({ from: p, to: `${vaultDirname(free.path)}${p.slice(dir.length)}` }));
  for (const p of [free.path, free.emlPath, ...files.map((f) => f.to)]) taken.add(p);
  return { to: free.path, eml: own.eml === null ? null : { from: own.eml, to: free.emlPath }, ...(files.length > 0 ? { files } : {}), ...(at.nested ? { ownFolders: foldersOf(profile, path) } : {}) };
}

/** Der Rest eines Umzugs: die Notiz liegt schon am neuen Ort, ihre `.eml` oder Dateien nicht (eine war gesperrt, oder Obsidian endete bei offener
 *  Link-Frage). Die alte Herkunft in der Notiz haelt den Umzug offen, erkannt werden die Dateien am Namen der Notiz. Bekam sie am Ziel eine Nummer
 *  dazu (`a-2`), zaehlt der Name ohne sie, wenn ihre Links noch dorthin zeigen; zeigt keiner hin (alte Notiz ohne `mail_eml`), bleibt der Rest liegen.
 *  Liegen bleibt auch, was am Ziel schon belegt ist (sonst scheiterte jeder Abgleich daran), und alles, wenn am alten Ort wieder eine Notiz dieses
 *  Namens steht: dann gehoeren ihr `.eml` und Dateien. Ein Notizordner gilt nur als Rest, solange eine Datei der Mail darin liegt (ihre `.eml` oder eine,
 *  auf die sie zeigt oder am Ziel schon wartet): sonst hat die Person die Mail selbst umgezogen und dort einen eigenen Ordner dieses Namens angelegt.
 *  `resumed`: Die Notiz traegt `mail_moving`, der Umzug ist also abgebrochen. Nur dann heisst ein toter Link „wartet noch“; sonst hat die Person die Datei geloescht. */
function leftBehind(profile: MailProfile, path: string, from: string, to: string, taken: Set<string>, mailNotes: MailNotes, resumed = false): Relocation {
  const at = placeUnder(profile, path, to);
  if (at === null) return { to: path, eml: null };
  const dir = vaultDirname(path);
  const base = path.slice(dir.length + 1).replace(/\.md$/, "");
  const before = (name: string): string => `${from}${at.year}/${at.nested ? `${name}/` : ""}${name}.md`;
  const links = linksOf(mailNotes, path);
  const dead = mailNotes.get(path)?.dead ?? [];
  // Obsidian schreibt den Link vor dem Verschieben: endete es dazwischen, zeigt er schon ans Ziel und dort ins Leere.
  const awaited = (note: string): boolean => resumed && (at.nested
    ? dead.some((l) => l.startsWith(`${dir}/`) && taken.has(`${vaultDirname(note)}${l.slice(dir.length)}`))
    : dead.includes(emlPathFor(profile, path)) && taken.has(emlPathFor(profile, note)));
  const pointsTo = (note: string): boolean => awaited(note) || links.some((l) => (at.nested ? l.startsWith(`${vaultDirname(note)}/`) : l === emlPathFor(profile, note)));
  const same = before(base);
  const old = [same, before(base.replace(/-\d+$/, ""))].find((note) => !taken.has(note) && pointsTo(note)) ?? same;
  if (taken.has(old) || (at.nested && !ownFolder(profile, path, taken, mailNotes, path, old))) return { to: path, eml: null };
  const own = belongings(profile, path, old, at.nested, taken, mailNotes);
  if (at.nested && own.eml === null && !own.files.some((p) => links.includes(p)) && !awaited(old)) return { to: path, was: old, eml: null };
  const follow = (p: string): { from: string; to: string } => ({ from: p, to: `${dir}${p.slice(vaultDirname(old).length)}` });
  // Die `.eml` heisst wie ihre Notiz, auch wenn die am Ziel einen anderen Namen hat.
  const ownEml = emlPathFor(profile, path);
  const open = (m: { to: string }): boolean => !taken.has(m.to);
  const eml = own.eml === null ? null : { from: own.eml, to: ownEml };
  const files = own.files.map(follow).filter(open);
  for (const m of files) taken.add(m.to);
  const moving = eml !== null && open(eml) ? eml : null;
  return { to: path, was: old, eml: moving, ...(files.length > 0 ? { files } : {}), ...(at.nested && (moving !== null || files.length > 0) ? { ownFolders: foldersOf(profile, old) } : {}) };
}

/** Die Notiz `path` liegt noch am alten Ort, Dateien von ihr aber schon neben `target` (Obsidian endete dazwischen, oder eine liess sich nicht zuruecklegen):
 *  derselbe Umzug geht weiter, an dasselbe Ziel (`relocation` stellt dafuer die verlinkten Dateien nach vorn). Was schon dort liegt, steht mit im Plan, damit die Links der Notiz ihm folgen. `null`: am Ziel liegt nichts von
 *  ihr, oder es ist inzwischen belegt. */
function goOn(profile: MailProfile, path: string, target: string, nested: boolean, taken: Set<string>, mailNotes: MailNotes): Relocation | null {
  const [dir, dirThere] = [vaultDirname(path), vaultDirname(target)];
  const emlThere = emlPathFor(profile, target);
  const own = belongings(profile, path, path, nested, taken, mailNotes);
  const others = [...mailNotes.keys()].some((note) => note !== path && (emlLinks(mailNotes, note).includes(emlThere) || (nested && note.startsWith(`${dirThere}/`))));
  if (taken.has(target) || isFolderNote(target) !== nested || others || (own.eml !== null && taken.has(emlThere))) return null;
  const there = nested ? [...taken].filter((p) => p.startsWith(`${dirThere}/`) && p !== emlThere) : [];
  // Der Link der Notiz zeigt schon dorthin, oder noch an die alte Stelle und dort ins Leere. Ohne eine solche Datei hat die Person den Ordner am Ziel angelegt.
  const [links, dead] = [linksOf(mailNotes, path), mailNotes.get(path)?.dead ?? []];
  if (!taken.has(emlThere) && !there.some((p) => links.includes(p) || dead.includes(`${dir}${p.slice(dirThere.length)}`))) return null;
  const files = [
    ...there.map((to) => ({ from: `${dir}${to.slice(dirThere.length)}`, to })).filter((m) => !taken.has(m.from)),
    ...own.files.map((from) => ({ from, to: `${dirThere}${from.slice(dir.length)}` })).filter((m) => !taken.has(m.to)),
  ];
  const eml = own.eml ?? (taken.has(emlThere) ? emlPathFor(profile, path) : null);
  for (const p of [target, emlThere, ...files.map((m) => m.to)]) taken.add(p);
  return { to: target, eml: eml === null ? null : { from: eml, to: emlThere }, ...(files.length > 0 ? { files } : {}), ...(nested ? { ownFolders: foldersOf(profile, path) } : {}) };
}

/** Der Serverordner zum Ziel `target` eines offenen Umzugs. Wird er nicht mehr gespiegelt (auf dem Server umbenannt oder weg), ergibt ihn der Vault-Ordner: der
 *  Umzug wird dort erst fertig, und von da zieht der naechste Abgleich die Mail weiter wie jede andere. `null`: der Vault-Ordner passt zu keinem. */
function goalOf(profile: MailProfile, from: string, target: string, mirrors: readonly Placement[], found: readonly Placement[], baseFolderOf: (source: string) => string): Placement | null {
  const at = mirrors.filter((m) => m.folder !== from && placeUnder(profile, target, m.folder) !== null);
  const mirrored = at.find((m) => found.some((f) => f.source === m.source)) ?? at[0];
  if (mirrored !== undefined) return mirrored;
  const dir = vaultDirname(target);
  const base = isFolderNote(target) ? vaultDirname(dir) : dir;
  const folder = profile.yearSubfolder ? base.replace(/\/\d{4}$/, "") : base;
  const above = mirrors.filter((m) => folder.startsWith(`${m.folder}/`)).sort((a, b) => b.folder.length - a.folder.length)[0];
  if (above === undefined || folder === from) return null;
  // Womit der Server seine Ordner trennt, steht hier nicht: es zaehlt, was zum selben Vault-Ordner fuehrt.
  const source = ["/", "."].map((d) => `${above.source}${d}${folder.slice(above.folder.length + 1).split("/").join(d)}`).find((s) => baseFolderOf(s) === folder);
  return source === undefined ? null : { source, folder };
}

/** Ein Umzug nach `target` (`mail_moving`), der unterwegs stecken blieb: er wird erst zu Ende gebracht, auch wenn die Mail auf dem Server inzwischen weiter ist
 *  oder zurueck. Von dort zieht der naechste Abgleich sie wie jede andere; bliebe die alte Herkunft stehen, faende niemand mehr den Rest. `null`: die Notiz
 *  liegt weder am Ziel noch am alten Ort (die Person hat sie einsortiert), das Ziel passt zu keinem Serverordner, oder es war noch nichts verschoben; dann
 *  gelten die gewoehnlichen Regeln. */
function resume(profile: MailProfile, path: string, from: string, target: string, goal: Placement | null, taken: Set<string>, mailNotes: MailNotes): (Relocation & { source: string }) | null {
  if (goal === null) return null;
  const [here, there] = [placeUnder(profile, path, from), placeUnder(profile, path, goal.folder)];
  // Heisst der Zielordner wie ein Jahr (`Archiv` nach `Archiv/2026`), liest sich der alte Ort auch als Ort am Ziel: dann entscheidet das Jahr.
  const arrived = there !== null && (here === null || there.year === placeUnder(profile, target, goal.folder)?.year);
  if (arrived) return { ...leftBehind(profile, path, from, goal.folder, taken, mailNotes, true), source: goal.source };
  const rest = here === null ? null : goOn(profile, path, target, here.nested, taken, mailNotes);
  return rest === null ? null : { ...rest, source: goal.source };
}

export function planSync(input: ApplyInput): NotePlan[] {
  const { profile, index } = input;
  const plans: NotePlan[] = [];
  const taken = input.takenPaths;
  // Invariante "hoechstens ein Plan je Mail-ID". Zwei Mails im selben Ordner koennen dieselbe
  // normalisierte Message-ID tragen (zurueckkopierte Mail, Sieve-Kopie, an sich selbst
  // weitergeleitete Nachricht) oder — ohne Message-ID-Header — ueber fallbackId auf denselben
  // Wert fallen. Ohne diesen Riegel vergaebe freePaths() zwei verschiedene Pfade und es
  // entstuenden zwei Notizen mit identischem mail_id; die zweite waere im mailIndex (eine Map
  // ueber mail_id) dauerhaft unerreichbar, also eine Waise im Vault. Der Aufrufer filtert
  // ebenfalls, die Zusage haengt aber bewusst nicht an ihm: planKey() im SyncService beruft
  // sich ausdruecklich darauf. Die zweite Schleife braucht keinen Riegel — sie laeuft ueber die
  // Schluessel von `index` (je Mail-ID genau einer) und ist zur ersten disjunkt, weil dort nur
  // Mail-IDs geplant werden, die `index` NICHT kennt.
  const planned = new Set<string>();

  // Erster Durchgang: die neuen Mails auswaehlen (Riegel s. o.) und ihre Pfade VOR dem Rendern
  // vergeben. Erst so kennt `linkFor` auch Mails desselben Laufs, unabhaengig von der Reihenfolge
  // in `fetched` (B1, Welle 36).
  const fresh: { mail: ParsedMail; eml: Uint8Array }[] = [];
  for (const item of input.fetched) {
    if (index.has(item.mail.id)) continue; // bekannt -> Zustand entscheidet unten, nie neu rendern
    if (planned.has(item.mail.id)) continue; // dieselbe Mail-ID zweimal geliefert, s. o.
    planned.add(item.mail.id);
    fresh.push(item);
  }
  const profileOf = (mail: ParsedMail): MailProfile => {
    const at = input.placement?.get(mail.id);
    return at ? { ...profile, folder: at.folder } : profile;
  };
  const run = assignRunPaths(profile, fresh.map((f) => f.mail), taken, profileOf);
  const linkFor = (id: string): string | null => run.targets.get(id) ?? input.linkFor?.(id) ?? null;

  const extras = threadExtrasForRun(profile, fresh.map((f) => f.mail), run.targets, input.threadNotes, input.facts);

  // Zweiter Durchgang: planen.
  fresh.forEach(({ mail, eml }, i) => {
    const marked = input.markers?.get(mail.id);
    const createExtra = { ...extras.get(mail.id), ...(marked ? markerPatch(profile, marked, null) : {}) };
    plans.push(planMailNote({
      mail, eml, profile: profileOf(mail),
      source: input.placement?.get(mail.id)?.source ?? input.source,
      syncedAt: input.syncedAt,
      existing: null,
      takenPaths: taken,
      allowUpdate: false,
      paths: run.paths[i]!,
      linkFor,
      ...(input.facts?.has(mail.id) ? { facts: input.facts.get(mail.id)! } : {}),
      ...(Object.keys(createExtra).length > 0 ? { createExtra } : {}),
      ...(input.attachmentTargets?.has(mail.id) ? { attachmentTargets: input.attachmentTargets.get(mail.id)! } : {}),
    }));
  });

  const mailNotes = new Map([...index.values()].map((e) => [e.path, e]));
  for (const [mailId, entry] of index) {
    // Fremde Notiz (anderes Konto/Ordner) oder Altbestand ohne Herkunft: nicht unsere Sache.
    const source = entry.source;
    if (source === null || !(input.owns ? input.owns(source) : source === input.source)) continue;
    const here = input.onServer.has(mailId);
    const found = input.locations?.get(mailId);
    const at = found?.[0];
    let path = entry.path;
    const from = input.locations && input.baseFolderOf ? input.baseFolderOf(source) : null;
    const open = from !== null && entry.moving !== undefined ? resume(profile, entry.path, from, entry.moving, goalOf(profile, from, entry.moving, input.mirrors ?? [], found ?? [], input.baseFolderOf!), taken, mailNotes) : null;
    const moved = open ?? (at && from !== null && !found.some((f) => f.source === source) ? { ...relocation(profile, entry.path, from, at.folder, taken, mailNotes), source: at.source } : null);
    if (moved !== null) {
      path = moved.to;
      plans.push({ kind: "relocate", path: entry.path, ...moved, mailId, sourceField: profile.sourceField, stateField: profile.stateField });
    } else if (here && entry.state === "detached") {
      plans.push({ kind: "setState", path: entry.path, mailId, state: "live", stateField: profile.stateField });
    } else if (!here && entry.state !== "detached") {
      plans.push({ kind: "setState", path: entry.path, mailId, state: "detached", stateField: profile.stateField });
    } else if (from !== null && entry.moving !== undefined) {
      plans.push({ kind: "endMove", path: entry.path, mailId });
    }
    const marked = input.updateMarkers ? input.markers?.get(mailId) : undefined;
    if (marked && entry.markers) {
      const values = markerPatch(profile, marked, entry.markers);
      if (Object.keys(values).length > 0) plans.push({ kind: "setMarkers", path, mailId, values });
    }
  }

  return plans;
}

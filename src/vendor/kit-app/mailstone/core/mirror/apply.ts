// vendored from obsidian-kit@0.160.0, src/apps/mailstone/core/mirror/apply.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Server-Stand x Vault-Stand -> NotePlan[]. Der Sync legt Neues an und setzt mail_state; er
// rendert nie eine bestehende Notiz neu (Spec § 2.2, Merge-Regel 5) — deshalb geht hier
// ausnahmslos allowUpdate: false an planMailNote.
import type { ParsedMail } from "../../../../code-kit/eml-parse";
import { assignRunPaths, freePaths, planMailNote, type NotePlan } from "./plan";
import { vaultDirname } from "../../../../kit/vault-path";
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
export interface MailIndexEntry { path: string; state: string | null; source: string | null; markers?: MarkerValues }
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
  /** Mail-ID -> Markierungen auf dem Server (Vereinigung aller Fundorte). Fehlt es, bleiben die Felder unberuehrt. */
  markers?: ReadonlyMap<string, Markers>;
  /** Duerfen bestehende Notizen nachgezogen werden? Nur bei vollstaendigem Lauf: sonst saehe ein ungelesener Ordner wie ein
   *  entfernter Stern aus. */
  updateMarkers?: boolean;
}

/** Wohin eine Notiz zieht, deren Mail den Ordner gewechselt hat. Bewegt wird nur, was noch dort liegt, wo Mailstone es ablegte
 *  (Basisordner des alten Serverordners, bei `yearSubfolder` darunter das Jahr); alles andere hat der Nutzer selbst einsortiert. */
function relocation(profile: MailProfile, path: string, from: string, to: string, taken: Set<string>): { to: string; eml: { from: string; to: string } | null } {
  const dir = vaultDirname(path);
  let year: string | null = dir === from ? "" : null;
  if (year === null && profile.yearSubfolder && dir.startsWith(`${from}/`) && /^\d{4}$/.test(dir.slice(from.length + 1))) year = dir.slice(from.length);
  if (year === null || from === to) return { to: path, eml: null };
  const target = `${to}${year}`;
  const base = path.slice(dir.length + 1).replace(/\.md$/, "");
  const free = freePaths(target, `${target}/${profile.emlSubfolder}`, base, taken);
  taken.add(free.path); taken.add(free.emlPath);
  const eml = `${dir}/${profile.emlSubfolder}/${base}.eml`;
  return { to: free.path, eml: taken.has(eml) ? { from: eml, to: free.emlPath } : null };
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

  for (const [mailId, entry] of index) {
    // Fremde Notiz (anderes Konto/Ordner) oder Altbestand ohne Herkunft: nicht unsere Sache.
    const source = entry.source;
    if (source === null || !(input.owns ? input.owns(source) : source === input.source)) continue;
    const here = input.onServer.has(mailId);
    const found = input.locations?.get(mailId);
    const at = found?.[0];
    let path = entry.path;
    if (at && input.baseFolderOf && !found.some((f) => f.source === source)) {
      const moved = relocation(profile, entry.path, input.baseFolderOf(source), at.folder, taken);
      path = moved.to;
      plans.push({ kind: "relocate", path: entry.path, ...moved, mailId, source: at.source, sourceField: profile.sourceField, stateField: profile.stateField });
    } else if (here && entry.state === "detached") {
      plans.push({ kind: "setState", path: entry.path, mailId, state: "live", stateField: profile.stateField });
    } else if (!here && entry.state !== "detached") {
      plans.push({ kind: "setState", path: entry.path, mailId, state: "detached", stateField: profile.stateField });
    }
    const marked = input.updateMarkers ? input.markers?.get(mailId) : undefined;
    if (marked && entry.markers) {
      const values = markerPatch(profile, marked, entry.markers);
      if (Object.keys(values).length > 0) plans.push({ kind: "setMarkers", path, mailId, values });
    }
  }

  return plans;
}

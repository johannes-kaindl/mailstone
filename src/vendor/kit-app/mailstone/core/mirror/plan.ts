// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/mirror/plan.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { ParsedMail } from "../../../../code-kit/eml-parse";
import { buildDerivedFrontmatter } from "../render/frontmatter";
import { renderMessageBlock } from "../render/body";
import { mailFilename, mailFolder } from "../render/filename";
import { DEFAULT_NOTE_HEADINGS, effectiveAttachmentNoteFolder, isPseudonymizing, keepsEml, managedKeys, type FmVal, type MailProfile } from "./profile";
import type { OriginalFacts } from "../transform/original-facts";
import { blockHeadingOf, mergeNote, newNote } from "../merge/merge";
import { MAIL_EML_KEY, withoutEmlLink } from "../commands/eml";
import { wikilinkOf } from "../../../../kit/frontmatter";
import { applyAttachmentTargets, noteFolderTargets, usesNoteFolder, type AttachmentTargets, type PlannedAttachment } from "./attachments";
import { planNoteFolder, type NoteFolderLookup } from "../../../../kit/note-folder-plan";
import { foldCase } from "../../../../code-kit/fold-case";
import { vaultDirname } from "../../../../kit/vault-path";

/** Das Feld einer Notiz, die gerade umzieht: ihr Pfad am Ziel. Geschrieben, bevor die erste Datei zieht, und erst entfernt, wenn alles am Ziel liegt. Nur daran
 *  ist nach einem Abbruch (gesperrte Datei, Obsidian endet unterwegs oder bei offener Link-Frage) zu erkennen, dass Mailstone die Notiz dorthin gelegt hat und
 *  nicht die Person, und welche Dateien am Ziel schon zu ihr gehoeren, solange sie selbst noch am alten Ort liegt. Kein verwaltetes Feld: ein Neu-Rendern laesst
 *  es stehen. */
export const MAIL_MOVING_KEY = "mail_moving";

/** Die Mail liegt jetzt in einem anderen gespiegelten Serverordner: Herkunft (`source`) und Zustand `live` werden gesetzt, die
 *  Notiz (und ihre `.eml`) zieht nach `to`. `to === path`: die Notiz bleibt liegen (der Nutzer hat sie selbst verschoben, oder ein Umzug blieb unterwegs
 *  stecken: dann ist `was` ihr Ort davor, und `eml` und `files` folgen ihr noch). */
export type RelocatePlan = { kind: "relocate"; path: string; to: string; was?: string; /** Der Notizordner am alten Ort und sein `.eml`-Ordner (Unterordner zuerst): leer geworden, gehen sie weg. */ ownFolders?: string[]; eml: { from: string; to: string } | null; /** Uebrige Dateien des Notizordners (Anhaenge), nur wenn die Notiz ihren eigenen Ordner hat. */ files?: { from: string; to: string }[]; mailId: string; source: string; sourceField: string; stateField: string };

export type NotePlan =
  | { kind: "create"; path: string; /** null = keine .eml schreiben (`profile.saveEml: false`). */ emlPath: string | null; content: string; eml: Uint8Array; mailId: string; zoneHash: string;
      /** Zusaetzliche Binaerdateien (die Anhaenge der Mail, A6): der Executor schreibt sie VOR der Notiz; fehlt das Feld, gibt es keine. */
      attachments?: PlannedAttachment[] }
  | {
      kind: "update";
      path: string;
      content: string;
      mailId: string;
      zoneHash: string;
      /** OPTIONAL: der Notiz-Inhalt, aus dem dieser Plan berechnet wurde. `buildContext`
       *  liest die Notiz VOR unbeschraenkter Nutzer-Zeit (Formular- und Vorschau-Modal); wird
       *  dieses Feld gesetzt, prueft der Executor beim Schreiben, ob die Datei noch denselben
       *  Inhalt hat, und schreibt sonst NICHT (skip, reason "content-changed") — sonst wuerde
       *  ein Schreibvorgang, der lange nach dem Lesen ausgefuehrt wird, eine zwischenzeitliche
       *  Aenderung (Sync, anderes Fenster, anderes Plugin) stillschweigend ueberschreiben
       *  (M3b-Nachlese, Fund 2). Sync- und Import-Pfad (`planMailNote`, `planSync`) lassen es
       *  bewusst weg: sie planen und schreiben ohne Nutzer-Wartezeit dazwischen. */
      expectedContent?: string;
    }
  | {
      kind: "skip";
      path: string;
      mailId: string;
      /** `source-changed` und `target-exists` setzt nur der `.eml`-Import, wenn sich zwischen Vorschau und Bestaetigung etwas geaendert hat
       *  (`obsidian/import-eml.ts`): die Quelldatei, oder das Ziel einer neuen Notiz ist inzwischen belegt bzw. die Mail hat eine Notiz. */
      reason: "unchanged" | "fences-missing" | "zone-edited" | "frontmatter-unparseable" | "missing-target" | "content-changed" | "source-changed" | "target-exists" | "duplicate-in-folder";
    }
  | { kind: "setState"; path: string; mailId: string; state: "live" | "detached"; stateField: string }
  | { kind: "setMarkers"; path: string; mailId: string; values: Record<string, FmVal> }
  /** Nimmt ein uebrig gebliebenes `mail_moving` weg: die Notiz ist nie gezogen, oder die Person hat sie danach selbst einsortiert. */
  | { kind: "endMove"; path: string; mailId: string }
  | RelocatePlan;

export interface ExistingNote {
  path: string;
  content: string;
  zoneHash: string | null;
}

export interface PlanInput {
  mail: ParsedMail;
  eml: Uint8Array;
  profile: MailProfile;
  source: string;
  syncedAt: Date;
  existing: ExistingNote | null;
  linkFor?: (id: string) => string | null;
  takenPaths: Set<string>; // Kollisionen → -2, -3
  /** Vorab vergebene Pfade (`assignRunPaths`): nur fuer eine neue Notiz (`existing: null`) und
   *  nur, wenn der Aufrufer die Pfade eines ganzen Laufs vorher vergibt, damit Verweise auf
   *  Mails desselben Laufs schon beim Rendern ein Ziel haben. Ohne dieses Feld rechnet
   *  `planMailNote` wie bisher aus `takenPaths`. */
  paths?: AssignedPaths;
  /** Werte nur fuer eine NEUE Notiz, die am Vault-Stand haengen (Vorgangswert); sie stehen zwischen
   *  `onCreate` und den verwalteten Feldern, die immer gewinnen. */
  createExtra?: Record<string, FmVal>;
  /** false = bestehende Notizen werden nie neu gerendert (Merge-Regel 5 der Spec § 2.2:
   *  "Re-Render nie automatisch; Sync legt nur Neues an und setzt mail_state"). Der Sync
   *  uebergibt false, das Import-Kommando true. */
  allowUpdate: boolean;
  /** Vorberechnet aus der Original-Mail, bevor ein Transformer `from` und `subject` ersetzt (A5, Schritt 1). Vorhanden
   *  hat es Vorrang (`richtung`), fehlt es, wird wie bisher aus `mail` abgeleitet. */
  facts?: OriginalFacts;
  /** Ziele der Anhaenge (A6), nur fuer eine NEUE Notiz: die Obsidian-Schicht loest sie vorab auf. Ohne dieses Feld bleibt der Plan wie bisher. */
  attachmentTargets?: AttachmentTargets;
}

/** Notiz und .eml gehoeren zusammen: beide Pfade werden gegen dieselbe Belegt-Menge geprueft
 *  und ruecken gemeinsam auf denselben Suffix. Sonst koennte eine freie .md auf eine bereits
 *  belegte .eml treffen — createBinary wuerfe, und der ganze Plan waere ein Fehlschlag. */
export interface AssignedPaths { path: string; emlPath: string }

export function freePaths(folder: string, emlDir: string, base: string, taken: Set<string>): AssignedPaths {
  let n = 1;
  for (;;) {
    const suffix = n === 1 ? "" : `-${n}`;
    const path = `${folder}/${base}${suffix}.md`;
    const emlPath = `${emlDir}/${base}${suffix}.eml`;
    if (!taken.has(path) && !taken.has(emlPath)) return { path, emlPath };
    n++;
  }
}

/** Die Belegt-Menge als Lage im Vault fuer die Ordnerregel: ein Ordner ist belegt, sobald eine Datei darunter liegt. */
function lookupOf(taken: Set<string>): NoteFolderLookup {
  return {
    kind: (path) => {
      if (taken.has(path)) return "file";
      const wanted = foldCase(path);
      for (const p of taken) if (p.length > path.length && p[path.length] === "/" && foldCase(p.slice(0, path.length)) === wanted) return "folder";
      return null;
    },
    isEmpty: () => false,
  };
}

/** Die Pfade einer neuen (oder umziehenden) Notiz in `folder`. `nested`: sie bekommt ihren eigenen Ordner (Regel: `planNoteFolder`).
 *  Ohne wirksamen Schalter und ohne `nested` ist das genau `freePaths`. Mit Schalter darf auch keine gleichnamige Notiz in der jeweils
 *  anderen Form (flach oder im Ordner) liegen. */
export function pathsFor(profile: MailProfile, folder: string, base: string, taken: Set<string>, nested: boolean): AssignedPaths {
  if (!nested && !effectiveAttachmentNoteFolder(profile)) return freePaths(folder, `${folder}/${profile.emlSubfolder}`, base, taken);
  const lookup = lookupOf(taken);
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    const flat = `${folder}/${name}.md`;
    const inner = `${folder}/${name}/${name}.md`;
    if (taken.has(flat) || taken.has(inner)) continue;
    if (nested && !planNoteFolder(flat, [], lookup).ok) continue;
    const path = nested ? inner : flat;
    const emlPath = `${vaultDirname(path)}/${profile.emlSubfolder}/${name}.eml`;
    if (!taken.has(emlPath)) return { path, emlPath };
  }
}

/** Vergibt die Pfade aller NEUEN Notizen eines Laufs vorab, in Eingabereihenfolge, und traegt
 *  sie in `taken` ein. `paths[i]` gehoert zu `mails[i]`; `targets` bildet Mail-ID auf den
 *  Notizpfad ohne `.md` ab (bei doppelter ID gewinnt die erste) und dient als Linkziel fuer
 *  Verweise auf Mails desselben Laufs. */
export function assignRunPaths(
  profile: MailProfile,
  mails: readonly ParsedMail[],
  taken: Set<string>,
  /** Das Profil je Mail, wenn ihr Zielordner abweicht (Unterordner des Postfachs). */
  profileOf: (mail: ParsedMail) => MailProfile = () => profile,
): { paths: AssignedPaths[]; targets: Map<string, string> } {
  const paths: AssignedPaths[] = [];
  const targets = new Map<string, string>();
  for (const mail of mails) {
    const own = profileOf(mail);
    const p = pathsFor(own, mailFolder(own, mail), mailFilename(own, mail), taken, usesNoteFolder(own, mail));
    taken.add(p.path); taken.add(p.emlPath);
    paths.push(p);
    if (!targets.has(mail.id)) targets.set(mail.id, p.path.replace(/\.md$/, ""));
  }
  return { paths, targets };
}

export function planMailNote(input: PlanInput): NotePlan {
  const { mail, profile } = input;
  const derived = buildDerivedFrontmatter(profile, {
    mail,
    source: input.source,
    state: "live",
    syncedAt: input.syncedAt,
    linkFor: input.linkFor,
    ...(input.facts ? { facts: input.facts } : {}),
  });
  const headings = profile.noteHeadings ?? DEFAULT_NOTE_HEADINGS;
  // Bestand behaelt die Ueberschrift seiner Zone (nie umschreiben), neue Notizen die der Oberflaeche.
  const block = renderMessageBlock(mail, { heading: (input.existing && blockHeadingOf(input.existing.content)) || headings.message });

  if (!input.existing) {
    const nested = usesNoteFolder(profile, mail);
    const assigned = input.paths ?? pathsFor(profile, mailFolder(profile, mail), mailFilename(profile, mail), input.takenPaths, nested);
    // Der .eml-Pfad wird in jedem Fall VERGEBEN (pathsFor/assignRunPaths pruefen ihn weiter:
    // eine verwaiste Datei am Konventionspfad bleibt eine Kollision), geschrieben wird er nur,
    // wenn die .eml gebraucht wird. Eine Mail ohne Message-ID ist auf dem Server nicht
    // auffindbar, ihr Original gibt es nur hier.
    const emlPath = keepsEml(profile, mail.id) ? assigned.emlPath : null;
    const link = emlPath === null ? null : wikilinkOf(emlPath);
    const extra = link === null ? input.createExtra : { ...input.createExtra, [MAIL_EML_KEY]: link };
    const made = newNote(derived, profile.onCreate, block, `## ${headings.notes}\n\n`, extra);
    const zoneHash = made.zoneHash;
    // Die Links stehen im freien Bereich vor der Zone: ein Neu-Aufbau ersetzt nur die Zone, die Pruefsumme haengt nicht an ihnen.
    const targets = nested ? noteFolderTargets(profile, mail, assigned.path) : input.attachmentTargets;
    const withAttachments = targets ? applyAttachmentTargets(made.content, mail, targets) : null;
    const content = withAttachments ? withAttachments.content : made.content;
    return { kind: "create", path: assigned.path, emlPath, content, eml: input.eml, mailId: mail.id, zoneHash, ...(withAttachments && withAttachments.writes.length > 0 ? { attachments: withAttachments.writes } : {}) };
  }

  if (!input.allowUpdate) return { kind: "skip", path: input.existing.path, mailId: mail.id, reason: "unchanged" };

  const r = mergeNote({
    existing: input.existing.content,
    derived,
    managed: managedKeys(profile),
    block,
    expectedZoneHash: input.existing.zoneHash,
    volatileKeys: [profile.syncedField],
  });
  if (!r.ok) return { kind: "skip", path: input.existing.path, mailId: mail.id, reason: r.code };
  const content = isPseudonymizing(profile) ? withoutEmlLink(r.content) : r.content;
  if (!r.changed && content === r.content) return { kind: "skip", path: input.existing.path, mailId: mail.id, reason: "unchanged" };
  return { kind: "update", path: input.existing.path, content, mailId: mail.id, zoneHash: r.zoneHash };
}

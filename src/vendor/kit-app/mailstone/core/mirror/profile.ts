// vendored from obsidian-kit@0.169.0, src/apps/mailstone/core/mirror/profile.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { PseudonymizeMode } from "../../../../kit/pseudonymize-mode";
export type FmVal = string | number | boolean | string[];
export const MAIL_SERVER_FIELDS = ["title", "date", "time", "from", "to", "cc", "subject", "in_reply_to", "references", "attachments", "richtung"] as const;
export type MailServerField = (typeof MAIL_SERVER_FIELDS)[number];

export interface MailProfile {
  id: string;
  name: string;
  folder: string; // Default "Mail"; Jahr wird als Unterordner angehaengt (yearSubfolder)
  yearSubfolder: boolean; // Default true
  emlSubfolder: string; // Default "_eml"
  /** Die .eml neben der Notiz ablegen (Standard true; bestehende Vaults bleiben unveraendert).
   *  false: Sync und Import legen keine an; Re-render und Anhang-Extraktion holen das Original
   *  dann bei Bedarf vom Server. Mails ohne Message-ID (`noid-…`) behalten die .eml immer. */
  saveEml: boolean;
  /** Echte (nicht inline) Anhaenge neuer Mails beim Anlegen der Notiz in den Obsidian-Anhangordner legen und in der Notiz
   *  verlinken (A6). Standard `false`: kein Vault bekommt ungefragt Dateien. Wirksam nur ohne Pseudonymisierung
   *  (`effectiveSaveAttachments`). Inline-Bilder bleiben der `.eml` vorbehalten und fehlen ohne sie. */
  saveAttachments: boolean;
  /** Ordner je Mail-Notiz mit Anhaengen (Welle 50): `<Ordner>/<Name>/<Name>.md`, die Anhaenge daneben statt im Anhangordner, die `.eml`
   *  unter `<Name>/_eml`. Gewaehlt wird beim Planen, nachtraeglich verschoben wird nichts. Standard `false`; wirksam nur mit
   *  `saveAttachments` (`effectiveAttachmentNoteFolder`). Der Server-Ordner-Umzug liest das Feld roh, damit er solche Ordner mitnimmt. */
  attachmentNoteFolder: boolean;
  /** Stern, „beantwortet“ und Schlagwoerter des Servers ins Frontmatter uebernehmen und bei jedem Lauf nachziehen (nur lesend,
   *  s. markers.ts). Standard `false`: kein Vault bekommt ungefragt neue Felder. */
  serverMarkers: boolean;
  /** Eigene Namen fuer Schlagwoerter, je Zeile `keyword = Name`; leer = die Voreinstellung (`keywordNamesOf`). */
  keywordNames: string;
  /** Neue Mails vor dem Schreiben pseudonymisieren (A5). Standard `"off"`: mailstone nutzt das Plugin pseudonymizer nicht.
   *  `"if-available"`: pseudonymisiert, solange das Plugin bereit ist, sonst Klartext. `"required"`: ohne bereites Plugin wird
   *  keine neue Mail geschrieben, sie wartet auf dem Server. Mit einer Stellung ungleich `"off"` entsteht keine `.eml`
   *  (`effectiveSaveEml`): ein Original ist Klartext. */
  pseudonymize: PseudonymizeMode;
  /** Frontmatter-Feld fuer den Vorgang (A3): jede Mail-Notiz traegt dort einen Wikilink auf die fruehste
   *  Notiz ihres Vorgangs, die Wurzel auf sich selbst. Standard `""` = aus (kein Vault bekommt ungefragt ein
   *  neues Feld). Kein verwaltetes Feld: der Wert haengt am Vault-Stand, nicht an der Mail, Re-render rechnet
   *  ihn nicht neu. Wirksam ist nur ein brauchbarer Name (`effectiveThreadField`). */
  threadField: string;
  /** Regulaerer Ausdruck fuer die Kennung im Betreff (A3/A1), die Mails ohne Header-Bezug einem Vorgang zuordnet
   *  (Standard `\[Ticket#\d+\]`). Leer = die Regel ist aus. Ein ungueltiger, vom Risiko-Veto oder von der Zeitprobe abgelehnter
   *  Ausdruck bleibt stehen, wirkt aber nicht (`tokenRegexOf`); die Einstellung zeigt dazu einen Hinweis. Hat der Ausdruck eine Gruppe, ist
   *  deren Inhalt die Kennung, sonst der ganze Treffer. Header haben Vorrang vor der Kennung. */
  threadTokenPattern: string;
  /** Frontmatter-Feld der Wurzel-Notiz, das einen Vorgang beendet (A1): steht dort `false`, folgt Mailstone diesem Vorgang
   *  nicht mehr („Folge-Mails anzeigen“ blendet ihn aus, „Vorgängen folgen“ kopiert für ihn nichts mehr). Standard `mail_follow`; leer = die Befehle sind aus.
   *  Kein verwaltetes Feld, am Vault-Stand wie `threadField`. Wirksam ist nur ein brauchbarer Name (`effectiveFollowField`). */
  followField: string;
  /** Frontmatter-Schluessel, die eine NEUE Notiz beim Anlegen unveraendert von ihrer Vorgaengerin im Vorgang uebernimmt (A2).
   *  Standard leer = aus. Kein verwaltetes Feld: der Wert haengt am Vault-Stand. Wirksam sind nur brauchbare Namen
   *  (`effectiveInheritFields`); der Befehl „Felder im Vorgang angleichen“ nutzt dieselbe Liste. */
  inheritFields: string[];
  filename: string; // Default "{date}-{time}-{slug}"
  idField: string;
  sourceField: string;
  stateField: string;
  syncedField: string; // "mail_id","mail_source","mail_state","mail_synced"
  fields: Record<MailServerField, string | null>;
  onCreate: Record<string, FmVal>; // Default { type: "mail" }
  /** Ueberschriften NEUER Notizen in der Oberflaechensprache (`## Notizen` vor der Zone, `## Nachricht`
   *  darin). Nur zur Laufzeit gesetzt (main.ts, `withNoteHeadings`), nie persistiert: Fehlt das Feld,
   *  gilt {@link DEFAULT_NOTE_HEADINGS}. Bestehende Notizen behalten, was in ihrer Zone steht. */
  noteHeadings?: NoteHeadings;
  /** Die eigenen Adressen (alle Identitaeten aller Konten), aus denen `richtung` abgeleitet wird. Wie `noteHeadings` nur zur
   *  Laufzeit gesetzt (main.ts, `withOwnAddresses`), nie persistiert: Fehlt das Feld, gilt jede Mail als eingehend. */
  ownAddresses?: string[];
}

export interface NoteHeadings { notes: string; message: string }
export const DEFAULT_NOTE_HEADINGS: NoteHeadings = { notes: "Notizen", message: "Nachricht" };

/** Wird pseudonymisiert (Schalter ungleich Aus)? Dann gelten `.eml` und Klartext-Orte als aus. */
export const isPseudonymizing = (p: Pick<MailProfile, "pseudonymize">): boolean => p.pseudonymize !== "off";

/** Ob Sync und Import eine `.eml` neben die Notiz legen: `saveEml`, aber nie bei Pseudonymisierung (ein Original ist Klartext).
 *  Die EINE Stelle, die `saveEml` liest; sie gilt auch fuer Mails ohne Message-ID (`noid-…`), die Ausnahme „Original nur hier“
 *  gilt nur ohne Pseudonymisierung (`keepsEml`). */
export const effectiveSaveEml = (p: Pick<MailProfile, "saveEml" | "pseudonymize">): boolean => p.saveEml && !isPseudonymizing(p);

/** Ob Sync und Import die Anhaenge einer neuen Mail in den Anhangordner legen: `saveAttachments`, aber nie bei Pseudonymisierung
 *  (ein Anhang ist Klartext, sein Name traegt Namen). Die EINE Stelle, die `saveAttachments` liest. */
export const effectiveSaveAttachments = (p: Pick<MailProfile, "saveAttachments" | "pseudonymize">): boolean => p.saveAttachments && !isPseudonymizing(p);

/** Ob neue Mails mit Anhang einen eigenen Ordner bekommen: nur dort, wo ihre Anhaenge ueberhaupt gespeichert werden. */
export const effectiveAttachmentNoteFolder = (p: Pick<MailProfile, "saveAttachments" | "attachmentNoteFolder" | "pseudonymize">): boolean =>
  p.attachmentNoteFolder && effectiveSaveAttachments(p);

/** Ob zu dieser Mail eine `.eml` geschrieben wird: `effectiveSaveEml`, oder eine Mail ohne Message-ID (auf dem Server nicht
 *  auffindbar, ihr Original gibt es nur hier) — beides nie bei Pseudonymisierung. */
export const keepsEml = (p: Pick<MailProfile, "saveEml" | "pseudonymize">, mailId: string): boolean =>
  !isPseudonymizing(p) && (p.saveEml || mailId.startsWith("noid-"));

export function withNoteHeadings(p: MailProfile, headings: NoteHeadings): MailProfile {
  return { ...p, noteHeadings: headings };
}

export function withOwnAddresses(p: MailProfile, addresses: readonly string[]): MailProfile {
  return { ...p, ownAddresses: [...addresses] };
}

export function defaultMailProfile(): MailProfile {
  return {
    id: "default-mail",
    name: "Mail (default)",
    folder: "Mail",
    yearSubfolder: true,
    emlSubfolder: "_eml",
    saveEml: true,
    saveAttachments: false,
    attachmentNoteFolder: false,
    serverMarkers: false,
    keywordNames: "",
    pseudonymize: "off",
    threadField: "",
    threadTokenPattern: "\\[Ticket#\\d+\\]",
    followField: "mail_follow",
    inheritFields: [],
    filename: "{date}-{time}-{slug}",
    idField: "mail_id",
    sourceField: "mail_source",
    stateField: "mail_state",
    syncedField: "mail_synced",
    fields: {
      title: "title",
      date: "date",
      time: "time",
      from: "from",
      to: "to",
      cc: "cc",
      subject: "subject",
      in_reply_to: "in_reply_to",
      references: "references",
      attachments: "attachments",
      richtung: "richtung",
    },
    onCreate: { type: "mail" },
  };
}

/** Das Profil fuer das Anlegen: `onCreate` ohne Felder mit leerem Wert. Der Einstellungs-Tab legt eine neue Zusatzfeld-Zeile mit
 *  Namen und leerem Wert an, bevor der Nutzer den Wert tippt; ohne diesen Filter bekaeme jede neue Mail-Notiz ab dann ein leeres
 *  Frontmatter-Feld (bis 0.15 derselbe Filter in `withTaskPreset`, Fix-Runde 2 Punkt 6). Ein leeres onCreate aendert nichts
 *  (identisches Objekt zurueck).
 *
 *  Ein Zusatzfeld gegen ein VERWALTETES Feld (`mail_id`, `subject`, … — `managedKeys()`) entscheidet nicht hier, sondern
 *  `newNote()`s `{...onCreate, ...derived}` (merge.ts): `derived` gewinnt, das Zusatzfeld faellt still weg — bewacht von
 *  `tests/core/mirror/plan.test.ts` ("Preset gegen ein verwaltetes Feld: das verwaltete Feld gewinnt"). */
export function withConfiguredOnCreate(profile: MailProfile): MailProfile {
  const entries = Object.entries(profile.onCreate);
  const configured = entries.filter(([, v]) => v !== "");
  if (configured.length === entries.length) return profile;
  return { ...profile, onCreate: Object.fromEntries(configured) };
}

export function identityKeys(p: MailProfile): string[] {
  return [p.idField, p.sourceField, p.stateField, p.syncedField];
}

export function fmKeyFor(p: MailProfile, f: MailServerField): string | null {
  const v = Object.hasOwn(p.fields, f) ? p.fields[f] : null;
  return typeof v === "string" && v.length > 0 ? v : null;
}

export function managedKeys(p: MailProfile): string[] {
  const out = identityKeys(p);
  for (const f of MAIL_SERVER_FIELDS) {
    const k = fmKeyFor(p, f);
    if (k && !out.includes(k)) out.push(k);
  }
  return out;
}

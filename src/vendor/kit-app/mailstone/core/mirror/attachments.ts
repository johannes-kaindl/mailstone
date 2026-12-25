// vendored from obsidian-kit@0.171.1, src/apps/mailstone/core/mirror/attachments.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Anhaenge beim Anlegen einer Notiz (A6, Teil Anhaenge): ein create-Plan traegt die echten (nicht inline) Anhaenge als zusaetzliche
// Binaerdateien und verlinkt sie im freien Bereich vor der Zone. Die Pfade loest die Obsidian-Schicht VOR dem Planen auf
// (`AttachmentResolver`, `getAvailablePathForAttachment` ist async, die Planung rein und synchron).
import { attachmentLink, insertAttachmentLink } from "../commands/extract";
import type { ParsedMail } from "../../../../code-kit/eml-parse";
import { mailFilename, mailFolder } from "../render/filename";
import { effectiveAttachmentNoteFolder, type MailProfile } from "./profile";
import { applyPolicy, DEFAULT_FILENAME_POLICY } from "../../../../code-kit/filename-policy";
import { bytesEqual } from "../../../../code-kit/bytes-equal";
import { foldCase } from "../../../../code-kit/fold-case";
import { quietFileName } from "../../../../kit/quiet-marks";
import { joinVaultPath, vaultDirname } from "../../../../kit/vault-path";

/** Wohin ein Anhang kommt. `write: false`: dort liegt schon eine byte-gleiche Datei, sie wird nur verlinkt. */
export interface AttachmentTarget { path: string; write: boolean }
/** Ziele einer Mail, je `MailAttachmentMeta.key` (nie je Name: zwei Anhaenge koennen gleich heissen). */
export type AttachmentTargets = ReadonlyMap<string, AttachmentTarget>;
/** Loest die Ziele einer Mail auf. `notePath` ist der Pfad der kuenftigen Notiz (der Anhangordner kann relativ zu ihr sein).
 *  Ein Resolver gehoert zu EINEM Lauf: er merkt sich, was dieser Lauf schon vergeben hat. */
export type AttachmentResolver = (mail: ParsedMail, notePath: string) => Promise<AttachmentTargets>;

export interface PlannedAttachment { path: string; data: Uint8Array }

/** Setzt die Links der Anhaenge in den freien Bereich vor der Zone und liefert die Dateien, die zu schreiben sind.
 *  Ein Anhang ohne Ziel oder ohne Bytes bleibt unberuehrt; fehlt die Zone, bleibt der Inhalt unveraendert. */
export function applyAttachmentTargets(content: string, mail: ParsedMail, targets: AttachmentTargets): { content: string; writes: PlannedAttachment[] } {
  let out = content;
  const writes: PlannedAttachment[] = [];
  for (const meta of mail.attachments) {
    if (meta.inline) continue;
    const target = targets.get(meta.key);
    const data = mail.attachmentData.get(meta.key);
    if (!target || !data) continue;
    const ins = insertAttachmentLink(out, attachmentLink(target.path, meta.type));
    if (ins.ok) out = ins.content;
    else if (ins.code === "fences-missing") continue;
    if (target.write && !writes.some((w) => w.path === target.path)) writes.push({ path: target.path, data });
  }
  return { content: out, writes };
}

/** Ob die Notiz dieser Mail samt Anhaengen in einen eigenen Ordner kommt: Schalter wirksam und mindestens ein echter Anhang mit Bytes. */
export function usesNoteFolder(profile: MailProfile, mail: ParsedMail): boolean {
  return effectiveAttachmentNoteFolder(profile) && mail.attachments.some((a) => !a.inline && mail.attachmentData.has(a.key));
}

/** Ziele der Anhaenge im Ordner der Notiz. Der Ordner ist neu (`pathsFor`), belegen koennen Namen nur die Anhaenge selbst, die Notiz
 *  und der `.eml`-Unterordner; byte-gleiche Namensvettern werden einmal geschrieben. Namen folgen der Dateinamen-Richtlinie des Kits
 *  (`applyPolicy`: auch `# ^ [ ]`, die Links braechen), gekuerzt auf 120 Bytes: ein Name, den das Dateisystem ablehnt, verhinderte sonst
 *  die ganze Notiz. */
export function noteFolderTargets(profile: MailProfile, mail: ParsedMail, notePath: string): AttachmentTargets {
  const dir = vaultDirname(notePath);
  const out = new Map<string, AttachmentTarget>();
  const used = new Map<string, { path: string; data: Uint8Array | null }>(
    [notePath, joinVaultPath(dir, profile.emlSubfolder)].map((path) => [foldCase(path), { path, data: null }]),
  );
  for (const meta of mail.attachments) {
    const data = mail.attachmentData.get(meta.key);
    if (meta.inline || !data) continue;
    // `normalizePath` gleicht geschuetzte Leerzeichen und die Umlautform an; vorher angleichen, sonst treffen zwei Namen denselben Pfad oder der Link weicht ab.
    const name = quietFileName(applyPolicy(meta.name.replace(/[\u00A0\u202F]/g, " ").normalize("NFC"), { ...DEFAULT_FILENAME_POLICY, maxBytes: 120 }, "file").name, data);
    // Nicht `splitFileName`: es schreibt die Endung klein, der Anhang behaelt aber seinen Namen (`Bild.JPG`).
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    for (let n = 0; ; n++) {
      const path = joinVaultPath(dir, n === 0 ? name : `${stem} ${String(n)}${ext}`);
      const there = used.get(foldCase(path));
      if (!there) { used.set(foldCase(path), { path, data }); out.set(meta.key, { path, write: true }); break; }
      if (there.data && bytesEqual(there.data, data)) { out.set(meta.key, { path: there.path, write: false }); break; }
    }
  }
  return out;
}

/** Der Pfad, den die Notiz dieser Mail haben wird, soweit der Anhangordner ihn braucht (Ordner und Dateiname; ein Zaehlersuffix bei
 *  Kollision aendert den Ordner nicht). Vergeben wird der echte Pfad erst bei der Planung. */
export function notePathFor(profile: MailProfile, mail: ParsedMail): string {
  return `${mailFolder(profile, mail)}/${mailFilename(profile, mail)}.md`;
}

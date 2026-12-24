// vendored from obsidian-kit@0.164.6, src/apps/mailstone/core/commands/eml.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { ParsedMail } from "../../../../code-kit/eml-parse";
import type { MailProfile } from "../mirror/profile";
import type { CommandErrorCode } from "./types";
import { vaultDirname } from "../../../../kit/vault-path";
import { baseName } from "../../../../code-kit/rel-path";
import { setFrontmatterFields } from "../merge/merge";

/** Frontmatter-Schluessel mit dem Link auf die .eml (GitHub-Issue 1). Kein verwaltetes Feld: es haengt an der Datei im Vault, nicht an der
 *  Mail; ein Neu-Aufbau laesst es stehen, und Obsidian zieht den Wikilink beim Umbenennen der .eml selbst mit. */
export const MAIL_EML_KEY = "mail_eml";

/** Nimmt `mail_eml` aus der Notiz. Fuer pseudonymisierte Notizen: der Link fuehrte zum Klartext-Original. */
export function withoutEmlLink(content: string): string {
  const unlinked = setFrontmatterFields({ existing: content, values: {}, remove: [MAIL_EML_KEY] });
  return unlinked.ok ? unlinked.content : content;
}

/**
 * Konventionspfad der .eml zu einer Mail-Notiz: der `_eml`-Unterordner NEBEN der Notiz
 * (Spec § 2.2). Bewusst relativ zum tatsaechlichen Ort der Notiz statt ueber
 * `profile.folder` — so stimmt er auch bei `yearSubfolder: false` und bei einer
 * Ordnerumbenennung, solange Notiz und .eml zusammen umgezogen sind.
 */
export function emlPathFor(profile: MailProfile, notePath: string): string {
  const dir = vaultDirname(notePath);
  const base = baseName(notePath).replace(/\.md$/, "");
  const folder = dir ? `${dir}/${profile.emlSubfolder}` : profile.emlSubfolder;
  return `${folder}/${base}.eml`;
}

/**
 * Die gefundene Datei muss zur Notiz gehoeren. Ohne diese Probe wuerde eine falsch
 * benannte .eml die Notiz mit dem Inhalt einer fremden Mail ueberschreiben — der einzige
 * Schreibvorgang im Plugin, der eine bestehende Notiz ueberhaupt ersetzen darf.
 */
export function verifyEml(mail: ParsedMail, expectedId: string): { ok: true } | { ok: false; code: CommandErrorCode } {
  return mail.id === expectedId ? { ok: true } : { ok: false, code: "eml-mismatch" };
}

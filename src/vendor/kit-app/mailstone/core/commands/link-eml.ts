// vendored from obsidian-kit@0.164.6, src/apps/mailstone/core/commands/link-eml.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { isPseudonymizing } from "../mirror/profile";
import { setFrontmatterFields } from "../merge/merge";
import { fieldText } from "../../../../code-kit/field-diff";
import { emlPathFor, MAIL_EML_KEY } from "./eml";
import { wikilinkOf } from "../../../../kit/frontmatter";
import { keepZoneHash } from "./zone";
import type { NotePlan } from "../mirror/plan";
import { validateInput } from "./schema";
import { EMPTY_SCHEMA, type CommandContext, type CommandDescriptor, type CommandProbe, type PlanResult } from "./types";

const MAX_DIFF_ROWS = 20;

/** Traegt an bestehenden Mail-Notizen den Link auf die .eml nach (`mail_eml`, GitHub-Issue 1). Neue Notizen bekommen ihn beim Anlegen.
 *  Verlinkt wird nur eine .eml am Konventionspfad, deren Message-ID zur Notiz passt (`emlProbe`), und nur, wo das Feld fehlt: ein
 *  vorhandener Wert bleibt (Obsidian zieht ihn beim Umbenennen selbst mit). Bei Pseudonymisierung nie: ein Original ist Klartext. */
export const LINK_EML_COMMAND: CommandDescriptor = {
  id: "mail.linkEml",
  title: "Link stored .eml files",
  titleKey: "cmd.mail.linkEml.title",
  description: "Adds a link to the stored .eml file as a mail_eml property to mail notes that have none. Only a .eml that belongs to its note is linked.",
  descriptionKey: "cmd.mail.linkEml.desc",
  schema: EMPTY_SCHEMA,
  needs: { allNotes: true, emlProbe: true },
  scope: "vault",

  appliesTo(probe: CommandProbe): boolean {
    return !isPseudonymizing(probe.profile);
  },

  plan(input: Record<string, unknown>, ctx: CommandContext): PlanResult {
    if (!validateInput(EMPTY_SCHEMA, input).ok) return { ok: false, code: "invalid-input" };
    const notes: NotePlan[] = [];
    const diff: { field: string; before?: string; after?: string }[] = [];
    for (const ref of ctx.notes ?? []) {
      if (ref.eml?.status !== "match" || ref.eml.path !== emlPathFor(ctx.profile, ref.path)) continue;
      if (fieldText(ref.frontmatter[MAIL_EML_KEY]) !== "") continue;
      const link = wikilinkOf(ref.eml.path);
      if (link === null) continue;
      const hash = keepZoneHash(ref.content, ref.zoneHash);
      if (hash === null) {
        notes.push({ kind: "skip", path: ref.path, mailId: ref.mailId, reason: "fences-missing" });
        continue;
      }
      const set = setFrontmatterFields({ existing: ref.content, values: { [MAIL_EML_KEY]: link } });
      if (!set.ok) {
        notes.push({ kind: "skip", path: ref.path, mailId: ref.mailId, reason: set.code });
        continue;
      }
      if (!set.changed) continue;
      notes.push({ kind: "update", path: ref.path, content: set.content, mailId: ref.mailId, zoneHash: hash, expectedContent: ref.content });
      if (diff.length < MAX_DIFF_ROWS) diff.push({ field: ref.path, after: link });
    }
    const zuSchreiben = notes.filter((n) => n.kind === "update").length;
    if (zuSchreiben === 0) return { ok: false, code: "nothing-to-do" };
    return {
      ok: true,
      plan: {
        commandId: "mail.linkEml",
        mailId: ctx.target.mailId,
        summary: `Add the .eml link to ${String(zuSchreiben)} note(s)`,
        summaryKey: "plan.mail.linkEml.summary",
        summaryArgs: [zuSchreiben],
        diff,
        notes,
      },
    };
  },
};

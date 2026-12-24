// vendored from obsidian-kit@0.164.6, src/apps/mailstone/obsidian/attachment-targets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { App } from "obsidian";
import type { AttachmentResolver } from "../core/mirror/attachments";
import { createAttachmentTargetResolver, type AttachmentInput } from "../../../kit-obsidian/attachment-targets";

/** Loest die Ziele der Anhaenge einer Mail im Vault auf (A6, Kit `createAttachmentTargetResolver`, dieselbe Regel wie
 *  `mail.extractAttachment`); inline-Teile und Teile ohne Bytes bleiben aussen vor. Der Resolver gehoert zu EINEM Lauf. */
export function createAttachmentResolver(app: App): AttachmentResolver {
  const resolve = createAttachmentTargetResolver(app);
  return async (mail, notePath) => {
    const items: AttachmentInput[] = [];
    for (const meta of mail.attachments) {
      const data = mail.attachmentData.get(meta.key);
      if (!meta.inline && data) items.push({ key: meta.key, name: meta.name, data });
    }
    return resolve(items, notePath);
  };
}

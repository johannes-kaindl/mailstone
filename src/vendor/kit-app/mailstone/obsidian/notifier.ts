// vendored from obsidian-kit@0.129.0, src/apps/mailstone/obsidian/notifier.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { Notice } from "obsidian";
import { t } from "../../../code-kit/i18n";

export interface Notifier { info(key: string, ...args: (string | number)[]): void; error(key: string, ...args: (string | number)[]): void }

export function noticeNotifier(): Notifier {
  return { info: (k, ...a) => { new Notice(t(k, ...a)); }, error: (k, ...a) => { new Notice(t(k, ...a), 8000); } };
}

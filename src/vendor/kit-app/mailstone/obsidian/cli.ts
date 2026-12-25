// vendored from obsidian-kit@0.171.1, src/apps/mailstone/obsidian/cli.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// The plugin's actions at the Obsidian CLI (`mailstone:<name>`), under the contract of the kit (`cli-actions`).
// Each action translates parameters into the call the surface makes and the result into an answer: the note commands are planned by
// `planCommand` (the same way the palette command takes before it shows its preview), the revocation is the one of the settings
// button. The actions that talk to the mail server are in `cli-net.ts`; nothing here or there sends a mail, and no answer carries a
// password. The previews of "Reply in the external mail client" and "Create a TaskNotes task" are reading actions: they open and
// create nothing. The answers are English and do not go through i18n.
import type { App } from "obsidian";
import { cliMarkdownFile, type CliAction, type CliCall } from "../../../kit-obsidian/cli-actions";
import { CliActionError, cliNumberParam, cliStateText, type CliOutcome } from "../../../code-kit/cli-contract";
import { forgetGrant } from "../../../kit/caller-grants";
import type { TrustedSender } from "../core/api/types";
import { ALIGN_THREAD_FIELDS_COMMAND } from "../core/commands/align-thread-fields";
import { RESUME_FOLLOWING_COMMAND, STOP_FOLLOWING_COMMAND } from "../core/commands/follow-commands";
import { CREATE_TASK_COMMAND } from "../core/commands/create-task";
import { RECOMPUTE_THREADS_COMMAND } from "../core/commands/recompute-threads";
import { RELINK_COMMAND } from "../core/commands/relink";
import { LINK_EML_COMMAND } from "../core/commands/link-eml";
import { REMOVE_EML_COMMAND } from "../core/commands/remove-eml";
import { REPLY_EXTERNAL_COMMAND } from "../core/commands/reply";
import type { CommandDescriptor, ContextErrorCode, MailCommandPlan } from "../core/commands/types";
import { effectiveSaveEml } from "../core/mirror/profile";
import type { MailstoneSettings } from "../core/settings";
import { latestSuccessfulSyncAt, type RunState } from "../core/sync/run-state";
import { effectiveFollowField, effectiveThreadField } from "../core/thread/field";
import { mailServerCliActions } from "./cli-net";
import type { CliSyncRun } from "./cli-sync-run";
import { planCommand, type CommandFlowDeps } from "./command-flow";
import type { ImapConnectOptions, ImapConnectResult } from "../../../code-kit/imap-client";
import type { BusyGuard } from "../../../code-kit/busy-guard";
import type { SocketTransport } from "../../../code-kit/socket-transport";
import type { TimeoutTimers } from "../../../code-kit/timeout";
import type { SyncRunResult } from "../core/sync/service";
import { findMailNotes } from "./vault-notes";
import { utcIso } from "../../../code-kit/local-stamp";

/** What the actions need from the plugin. Everything is read per call. */
export interface MailCliHost {
  app: App;
  settings(): MailstoneSettings;
  /** The deps of the note commands, as the palette gets them. */
  commandDeps(): CommandFlowDeps;
  runState(): RunState;
  syncRunning(): boolean;
  networkFeatures(): boolean;
  /** `ready` of the plugin API: whether Mailstone could send. */
  sendReady(): boolean;
  /** Replaces the list of plugins allowed to send and saves it. */
  saveTrusted(list: TrustedSender[]): Promise<void>;
  /** The guard shared with the surface: one run against server and vault at a time. */
  busy: BusyGuard;
  /** The password of a key chain id, `null` without an entry. */
  secret(secretId: string): string | null;
  transport(): SocketTransport;
  /** A reading session (`imapConnect`, never a writable one). */
  imap(transport: SocketTransport, options: ImapConnectOptions): Promise<ImapConnectResult>;
  timers: TimeoutTimers;
  syncRun: CliSyncRun;
  /** One account as the command "Synchronize" runs it, never with a review window. */
  syncAccount(accountId: string): Promise<SyncRunResult | undefined>;
}

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 1000;

const LIMIT_PARAM = {
  name: "limit",
  value: "<n>",
  description: `How many paths and changes the answer lists at most (default ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}); data.total counts all paths, the changes are a sample of at most 30`,
};

/** What `mailstone:status` shows: counts and switches. No host, user name, address, account label, key chain id or password. */
export function mailCliState(host: MailCliHost): Record<string, unknown> {
  const s = host.settings();
  const runs = host.runState();
  const latest = latestSuccessfulSyncAt(runs);
  return {
    network_features: host.networkFeatures(),
    accounts: s.accounts.length,
    accounts_sync_enabled: s.accounts.filter((a) => a.sync.enabled).length,
    accounts_follow_threads: s.accounts.filter((a) => a.sync.followThreads).length,
    accounts_last_run_failed: s.accounts.filter((a) => runs[a.id]?.ok === false).length,
    last_successful_sync: utcIso(latest) ?? "never",
    sync_running: host.syncRun.running() || host.syncRunning(),
    sync_last: host.syncRun.last(),
    sync_accounts_done: host.syncRun.progress().done,
    sync_accounts_total: host.syncRun.progress().total,
    send_ready: host.sendReady(),
    mail_notes: findMailNotes(host.app, s.profile.idField).size,
    mail_folder: cliStateText(s.profile.folder),
    save_eml: effectiveSaveEml(s.profile),
    pseudonymize: s.profile.pseudonymize,
    thread_field: cliStateText(effectiveThreadField(s.profile)),
    follow_field: cliStateText(effectiveFollowField(s.profile)),
    trusted_plugins: s.trustedSenders.length,
    trusted_plugin_ids: cliStateText(s.trustedSenders.map((t) => t.pluginId).join(", ")),
  };
}

/** Why a note command has no plan, as an answer. `nothing-to-do` without a hint is not an error and does not come here. */
function noPlan(descriptor: CommandDescriptor, code: ContextErrorCode, about: string): CliActionError {
  switch (code) {
    case "not-applicable":
      return descriptor.id === REMOVE_EML_COMMAND.id
        ? new CliActionError("refused", "the originals are being kept (\"Save original as .eml\" is on), so this command is not offered", "Turn the setting off in the plugin first.")
        : new CliActionError("refused", `${about} is not a mail note`, "Name a note that carries the message id field of Mailstone.");
    case "error.command.follow-field-off":
      return new CliActionError("refused", "the follow field is off in the settings", "Set a usable field name for it in the plugin.");
    case "error.command.thread-field-off":
      return new CliActionError("refused", "the thread field is off in the settings", "Set a field name for it in the plugin.");
    case "error.command.thread-token-refused":
      return new CliActionError("refused", "the expression for the thread token is not usable, so threads cannot be told apart", "Fix it in the plugin settings.");
    case "error.command.inherit-fields-off":
      return new CliActionError("refused", "no field is listed to be passed on in a thread", "List the fields in the plugin settings.");
    case "fences-missing":
      return new CliActionError("refused", "a note of the thread has no managed message section; nothing is planned", "Restore the mailstone markers in that note.");
    case "frontmatter-unparseable":
      return new CliActionError("refused", "a managed front matter key of a note of the thread cannot be rewritten safely", "Write that key on one line.");
    default:
      return new CliActionError("failed", `the command could not be planned (${code})`);
  }
}

/** The preview of a note command as an answer. Note paths and changed values name mails, so both lists end at `limit`. */
export function planOutcome(plan: MailCommandPlan, about: string, limit: number): CliOutcome {
  const written = plan.notes.flatMap((n) => (n.kind === "skip" ? [] : [n.path]));
  const trashed = (plan.trash ?? []).map((t) => t.path);
  const all = [...written, ...trashed];
  const listed = all.slice(0, limit);
  const changes = plan.diff.slice(0, limit);
  const skipped = plan.notes.flatMap((n) => (n.kind === "skip" ? [{ path: n.path, reason: n.reason }] : []));
  return {
    summary: `Preview for ${about}, nothing written: ${plan.summary}`,
    details: [
      ...listed.map((p) => `${trashed.includes(p) ? "to the trash" : "change"}: ${p}`),
      ...(all.length > listed.length ? [`${all.length - listed.length} more not listed; raise limit=`] : []),
      ...changes.map((c) => `${c.field}: ${c.before ?? "(none)"} -> ${c.after ?? "(none)"}`),
      ...skipped.slice(0, limit).map((s) => `left alone: ${s.path} (${s.reason})`),
    ],
    effect: trashed.length > 0 ? "deleted" : "changed",
    paths: listed,
    data: { target: about, total: all.length, listed: listed.length, changes, skipped_notes: skipped.slice(0, limit), skipped_notes_total: skipped.length },
  };
}

async function preview(host: MailCliHost, descriptor: CommandDescriptor, call: CliCall): Promise<CliOutcome> {
  const limit = cliNumberParam(call.values, "limit", { fallback: DEFAULT_LIMIT, min: 1, max: MAX_LIMIT, whole: true });
  const target = call.target;
  const file = target?.kind === "file" ? cliMarkdownFile(target.file) : null;
  const about = file ? file.path : "the whole vault";
  // These commands have no input fields: nothing is ever asked, and a form that appeared would count as cancelled.
  const planned = await planCommand(host.commandDeps(), descriptor, file, () => Promise.resolve(null));
  if (planned.kind === "planned") return planOutcome(planned.plan, about, limit);
  if (planned.kind === "cancelled") throw new CliActionError("refused", "the command asks for input, which the command line does not give");
  if (planned.code === "nothing-to-do") {
    return { summary: `Nothing to do for ${about}.`, effect: "unchanged", data: { target: about, total: 0 } };
  }
  throw noPlan(descriptor, planned.code, about);
}

const REVIEW_STAYS = "Preview only: Mailstone shows what would change before it writes, so applying stays in the app.";

/** A note command offered as its preview: with `review` the kit never calls `run`; it is the preview all the same, so nothing can write. */
function reviewed(
  host: MailCliHost,
  descriptor: CommandDescriptor,
  spec: { name: string; description: string; scope: ("path" | "file" | "all")[]; writesTo?: { description: string; state: string } },
): CliAction {
  const run = (call: CliCall): Promise<CliOutcome> => preview(host, descriptor, call);
  return {
    ...spec,
    description: `${spec.description} ${REVIEW_STAYS}`,
    writes: true,
    dryRun: true,
    review: true,
    params: [LIMIT_PARAM],
    preview: run,
    run,
  };
}

/** The preview of a note command that takes form values or plans no note change. No placeholder is restored: the answer shows
 *  what the note holds, never the clear text behind it. */
async function notePreview(host: MailCliHost, descriptor: CommandDescriptor, call: CliCall): Promise<{ about: string; plan: MailCommandPlan }> {
  const file = call.target?.kind === "file" ? cliMarkdownFile(call.target.file) : null;
  const about = file ? file.path : "";
  const deps = { ...host.commandDeps() };
  delete deps.restore;
  const planned = await planCommand(deps, descriptor, file, (schema) => {
    const subject = (schema.properties?.["title"] as { default?: unknown } | undefined)?.default;
    const title = call.values["title"] ?? (typeof subject === "string" ? subject : "");
    return Promise.resolve({ title, due: call.values["due"] ?? "" });
  });
  if (planned.kind === "planned") return { about, plan: planned.plan };
  if (planned.kind === "cancelled") throw new CliActionError("refused", "the command asks for input, which the command line does not give");
  if (planned.code === "invalid-input") throw new CliActionError("usage", "the task needs a title, and due= has the form YYYY-MM-DD", "Give title= and, if any, due=.");
  if (planned.code === "restore-held" || planned.code === "no-recipient") {
    throw new CliActionError("refused", `${about} has no sender address the command line may show`, "Use the command in the app.");
  }
  throw noPlan(descriptor, planned.code, about);
}

function notePreviewActions(host: MailCliHost): CliAction[] {
  return [
    {
      name: "reply-external",
      description: "What \"Reply in the external mail client\" would hand to your mail client for a mail note. Opens nothing and sends nothing.",
      writes: false,
      scope: ["path", "file"],
      run: async (call) => {
        const { about, plan } = await notePreview(host, REPLY_EXTERNAL_COMMAND, call);
        const url = plan.openUrl ?? "";
        return { summary: `Preview for ${about}, nothing opened: ${plan.summary}`, details: [url], effect: "none", data: { target: about, url } };
      },
    },
    {
      name: "create-task",
      description: "Which TaskNotes task \"Create a TaskNotes task\" would create for a mail note. Creates nothing; creating stays in the app.",
      writes: false,
      scope: ["path", "file"],
      params: [
        { name: "title", value: "<text>", description: "The task title (default: the subject of the mail)" },
        { name: "due", value: "<date>", description: "Due date, YYYY-MM-DD" },
      ],
      run: async (call) => {
        const { about, plan } = await notePreview(host, CREATE_TASK_COMMAND, call);
        const task = plan.createTask;
        if (!task) throw new CliActionError("failed", "the command planned no task");
        return {
          summary: `Preview for ${about}, nothing created: ${plan.summary}`,
          effect: "none",
          data: { target: about, title: task.title, due: task.due, note_link: task.noteLink },
        };
      },
    },
  ];
}

function revocation(host: MailCliHost, call: CliCall): { id: string; remaining: TrustedSender[] } {
  const id = call.values["id"] ?? "";
  const before = host.settings().trustedSenders;
  const remaining = forgetGrant(before, id);
  if (remaining.length === before.length) {
    throw new CliActionError("not-found", "no plugin with this id is allowed to send", "The status command lists them under trusted_plugin_ids.");
  }
  return { id, remaining };
}

function revocationOutcome(id: string, remaining: number, done: boolean): CliOutcome {
  return {
    summary: done
      ? `Revoked the permission of the plugin ${id} to send mail; it will be asked again.`
      : `Would revoke the permission of the plugin ${id} to send mail.`,
    effect: "changed",
    data: { id, trusted_plugins_left: remaining },
  };
}

/** The actions of this plugin. */
export function mailCliActions(host: MailCliHost): CliAction[] {
  return [
    reviewed(host, RELINK_COMMAND, {
      name: "relink",
      description: "What \"Relink mail threads\" would change: message ids in the reply fields that become wikilinks, across all mail notes.",
      scope: ["all"],
    }),
    reviewed(host, LINK_EML_COMMAND, {
      name: "link-eml",
      description: "Which mail notes \"Link stored .eml files\" would give an .eml link (the mail_eml property), across all mail notes.",
      scope: ["all"],
    }),
    reviewed(host, REMOVE_EML_COMMAND, {
      name: "remove-eml",
      description: "Which stored .eml files \"Remove stored .eml files\" would move to the trash, across all mail notes.",
      scope: ["all"],
    }),
    reviewed(host, STOP_FOLLOWING_COMMAND, {
      name: "stop-following",
      description: "What \"Stop following this thread\" would change for the thread of a mail note.",
      scope: ["path", "file"],
      writesTo: { description: "The first mail note of the thread of the named note, which may be another note; mail notes are created in the mail folder of the settings.", state: "mail_folder" },
    }),
    reviewed(host, RESUME_FOLLOWING_COMMAND, {
      name: "resume-following",
      description: "What \"Follow this thread again\" would change for the thread of a mail note.",
      scope: ["path", "file"],
      writesTo: { description: "The first mail note of the thread of the named note, which may be another note; mail notes are created in the mail folder of the settings.", state: "mail_folder" },
    }),
    reviewed(host, RECOMPUTE_THREADS_COMMAND, {
      name: "recompute-threads",
      description: "Which thread links \"Recompute threads\" would set, across all mail notes.",
      scope: ["all"],
    }),
    reviewed(host, ALIGN_THREAD_FIELDS_COMMAND, {
      name: "align-thread-fields",
      description: "What \"Align fields in thread\" would copy from the first mail of the thread of a mail note into its other notes.",
      scope: ["path", "file"],
      writesTo: { description: "The other mail notes of the thread of the named note; mail notes are created in the mail folder of the settings.", state: "mail_folder" },
    }),
    {
      name: "revoke-sender",
      description: "Revoke the permission of a plugin to send mail without asking (the button \"Revoke\" in the settings). Granting it is not offered here.",
      writes: true,
      dryRun: true,
      stateOnly: true,
      params: [{ name: "id", value: "<plugin-id>", required: true, description: "The id of the plugin, from trusted_plugin_ids in the status" }],
      preview: (call) => {
        const r = revocation(host, call);
        return revocationOutcome(r.id, r.remaining.length, false);
      },
      run: async (call) => {
        const r = revocation(host, call);
        await host.saveTrusted(r.remaining);
        return revocationOutcome(r.id, r.remaining.length, true);
      },
    },
    ...mailServerCliActions(host),
    ...notePreviewActions(host),
  ];
}

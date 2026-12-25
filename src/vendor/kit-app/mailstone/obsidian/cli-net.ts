// vendored from obsidian-kit@0.171.1, src/apps/mailstone/obsidian/cli-net.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// The actions of `mailstone:<name>` that talk to the mail server: the inbox list and the follow-ups (reading, EXAMINE, with a
// fixed deadline) and the sync as a run. None of them sends a mail; no answer carries a password, an address of an account, a
// host or the text a server sent with an error.
import type { CliAction, CliCall } from "../../../kit-obsidian/cli-actions";
import { CliActionError, cliNumberParam, type CliOutcome } from "../../../code-kit/cli-contract";
import type { ImapConnectResult } from "../../../code-kit/imap-client";
import type { SocketTransport } from "../../../code-kit/socket-transport";
import { withTimeout } from "../../../code-kit/timeout";
import { fetchInbox, INBOX_LIMIT } from "../core/inbox/fetch";
import { isLoopback } from "../core/send/service";
import type { Account } from "../core/settings";
import { runFollowUps } from "../core/thread/follow-run";
import { tokenPatternProblem } from "../core/thread/token";
import type { MailCliHost } from "./cli";
import { followContext } from "./follow-context";
import { followAccounts } from "./follow-ups";
import { mailIndex } from "./vault-notes";

/** How long a reading call waits for the server before it answers `failed`. */
const DEADLINE_MS = 240_000;
const DEFAULT_LIMIT = 20;

const ACCOUNT_PARAM = { name: "account", value: "<n>", description: "Which account, counted from 1 in the order of the settings" };

/** One line of text for an answer: a subject or a sender comes from outside and may carry line breaks or control characters. */
const oneLine = (text: string): string => text.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ");

function requireNetwork(host: MailCliHost): readonly Account[] {
  if (!host.networkFeatures()) throw new CliActionError("refused", "the mail server is only reached on desktop");
  return host.settings().accounts;
}

function accountNumber(host: MailCliHost, call: CliCall, fallback: number): number {
  return cliNumberParam(call.values, "account", { fallback, min: 1, max: Math.max(1, host.settings().accounts.length), whole: true });
}

/** Runs `work` against the server under the deadline. When it passes, every connection the work opened is closed and no
 *  further one is opened; the work then ends on its own and frees the busy guard. */
async function underDeadline<T>(
  host: MailCliHost,
  work: (connect: (account: Account, password: string) => Promise<ImapConnectResult>) => Promise<T>,
): Promise<T> {
  const opened: SocketTransport[] = [];
  let expired = false;
  const connect = async (account: Account, password: string): Promise<ImapConnectResult> => {
    if (expired) return { ok: false, code: "timeout", detail: "deadline passed" };
    const transport = host.transport();
    opened.push(transport);
    return host.imap(transport, {
      host: account.imap.host, port: account.imap.port, tls: account.imap.tls,
      username: account.username, password, timers: host.timers,
      ...(isLoopback(account.imap.host) ? { allowInsecureAuth: true } : {}),
    });
  };
  const running = work(connect);
  const result = await withTimeout(running, DEADLINE_MS, host.timers);
  if (!result.timedOut) return result.value;
  expired = true;
  running.catch(() => undefined);
  for (const transport of opened) void transport.close().catch(() => undefined);
  throw new CliActionError("failed", `the mail server did not finish within ${String(DEADLINE_MS / 1000)} s; the connection was closed`);
}

function serverFailure(code: string): CliActionError {
  if (code === "busy") return new CliActionError("refused", "another run of Mailstone is under way", "Call again when the status shows sync_running as false.");
  if (code === "no-secret") return new CliActionError("refused", "no password is stored for this account", "Enter it in the plugin settings.");
  return new CliActionError("failed", `the mail server could not be read (${code})`);
}

async function inboxList(host: MailCliHost, call: CliCall): Promise<CliOutcome> {
  const limit = cliNumberParam(call.values, "limit", { fallback: DEFAULT_LIMIT, min: 1, max: INBOX_LIMIT, whole: true });
  const accounts = requireNetwork(host);
  if (accounts.length === 0) throw new CliActionError("refused", "no account is set up");
  const n = accountNumber(host, call, 1);
  const account = accounts[n - 1]!;
  const password = host.secret(account.secretId);
  if (password === null) throw serverFailure("no-secret");
  const profile = host.settings().profile;
  const result = await underDeadline(host, (connect) => fetchInbox(
    { connect: () => connect(account, password), busy: host.busy, bekannteIds: () => new Set(mailIndex(host.app, profile).keys()) },
    { folder: account.folders.inbox, limit },
  ));
  if (!result.ok) throw serverFailure(result.code);
  // While pseudonymizing is on, sender and subject are the clear text it is meant to keep out of the vault: they stay in the app.
  const clear = profile.pseudonymize === "off";
  const messages = result.rows.map((r) => ({
    uid: r.uid, date: r.date, unread: r.ungelesen, in_vault: r.imVault,
    ...(clear ? { from: oneLine(r.from), subject: oneLine(r.subject) } : {}),
  }));
  return {
    summary: `${String(messages.length)} newest message(s) in the inbox of account ${String(n)}.${clear ? "" : " Sender and subject are left out while pseudonymizing is on."}`,
    details: messages.map((m) => `${m.date} ${m.in_vault ? "[in vault] " : ""}${m.from ?? `uid ${String(m.uid)}`}${m.subject === undefined ? "" : `: ${m.subject}`}`),
    effect: "none",
    data: { account: n, listed: messages.length, messages },
  };
}

async function followUps(host: MailCliHost, call: CliCall): Promise<CliOutcome> {
  const limit = cliNumberParam(call.values, "limit", { fallback: DEFAULT_LIMIT, min: 1, max: INBOX_LIMIT, whole: true });
  const accounts = requireNetwork(host);
  if (accounts.length === 0) throw new CliActionError("refused", "no account is set up");
  const profile = host.settings().profile;
  if (tokenPatternProblem(profile) !== null) {
    throw new CliActionError("refused", "the expression for the thread token is not usable, so threads cannot be told apart", "Fix it in the plugin settings.");
  }
  const result = await underDeadline(host, (connect) => runFollowUps({
    accounts: () => followAccounts(accounts),
    connect: async (fa) => {
      const account = accounts.find((a) => a.id === fa.id)!;
      const password = host.secret(account.secretId);
      return password === null ? { ok: false, code: "no-secret", detail: "" } : connect(account, password);
    },
    busy: host.busy,
    context: () => followContext(host.app, profile),
    now: () => new Date(),
  }));
  if (!result.ok) throw serverFailure(result.code);
  const numberOf = (id: string): number => accounts.findIndex((a) => a.id === id) + 1;
  const unread = result.problems.map((p) => ({ account: numberOf(p.accountId), code: p.code }));
  if (result.items.length === 0 && new Set(unread.map((u) => u.account)).size === accounts.length && result.problems.every((p) => p.folder === "")) {
    throw serverFailure(unread[0]!.code);
  }
  const clear = profile.pseudonymize === "off";
  const messages = result.items.slice(0, limit).map((f) => ({
    account: numberOf(f.accountId), folder: f.folder, uid: f.uid, date: f.date,
    ...(clear ? { subject: oneLine(f.subject) } : {}),
  }));
  return {
    summary: `${String(result.items.length)} follow-up mail(s) without a note${unread.length > 0 ? "; not everything could be read" : ""}.`,
    details: [
      ...messages.map((m) => `${m.date} account ${String(m.account)}${m.subject === undefined ? ` uid ${String(m.uid)}` : `: ${m.subject}`}`),
      ...unread.map((u) => `not read: account ${String(u.account)} (${u.code})`),
    ],
    effect: "none",
    data: { total: result.items.length, listed: messages.length, messages, unread_accounts: unread },
  };
}

/** Which accounts a sync call means: the one named, else every account with sync switched on. */
function syncAccounts(host: MailCliHost, call: CliCall): Account[] {
  const accounts = requireNetwork(host);
  if (call.values["account"] === undefined) return accounts.filter((a) => a.sync.enabled);
  const one = accounts[accountNumber(host, call, 1) - 1];
  return one ? [one] : [];
}

function syncOutcome(host: MailCliHost, call: CliCall): { ids: string[]; outcome: CliOutcome } {
  const accounts = syncAccounts(host, call);
  if (host.syncRun.running() || host.syncRunning()) throw new CliActionError("refused", "a run is already under way", "The status command shows sync_running.");
  const data = { accounts: accounts.length, accounts_follow_threads: accounts.filter((a) => a.sync.followThreads).length };
  if (accounts.length === 0) return { ids: [], outcome: { summary: "No account has sync switched on.", effect: "unchanged", data } };
  return { ids: accounts.map((a) => a.id), outcome: { summary: `Sync of ${String(accounts.length)} account(s).`, effect: "started", data } };
}

export function mailServerCliActions(host: MailCliHost): CliAction[] {
  return [
    {
      name: "inbox-list",
      description: `The newest messages in the inbox of one account. Reads the mail server without changing it; gives up after ${String(DEADLINE_MS / 1000)} s.`,
      writes: false,
      params: [ACCOUNT_PARAM, { name: "limit", value: "<n>", description: `How many messages at most (default ${DEFAULT_LIMIT}, at most ${INBOX_LIMIT})` }],
      run: (call) => inboxList(host, call),
    },
    {
      name: "follow-ups",
      description: `Mails on the server that belong to a thread in the vault and have no note yet. Reads all accounts without changing them; gives up after ${String(DEADLINE_MS / 1000)} s.`,
      writes: false,
      params: [{ name: "limit", value: "<n>", description: `How many messages at most (default ${DEFAULT_LIMIT}, at most ${INBOX_LIMIT})` }],
      run: (call) => followUps(host, call),
    },
    {
      name: "sync",
      description: "Starts a sync like the command \"Synchronize\": writes mail notes into the vault, and for an account with \"Follow threads\" copies follow-up mails into its allowlist folder on the server. Sends nothing.",
      writes: true,
      dryRun: true,
      scope: ["all"],
      writesTo: { description: "Mail notes are written into the mail folder of the settings.", state: "mail_folder" },
      runs: { state: "sync_running", cancel: "sync-cancel", last: "sync_last" },
      params: [{ ...ACCOUNT_PARAM, description: `${ACCOUNT_PARAM.description}; without it every account with sync switched on` }],
      preview: (call) => syncOutcome(host, call).outcome,
      run: (call) => {
        const { ids, outcome } = syncOutcome(host, call);
        if (ids.length > 0) host.syncRun.start(ids, (id) => host.syncAccount(id));
        return outcome;
      },
    },
    {
      name: "sync-cancel",
      description: "Cancels the sync started with the sync action: closes its connection and starts no further account. What is written stays.",
      writes: true,
      dryRun: true,
      stateOnly: true,
      preview: () => cancelOutcome(host.syncRun.running(), false),
      run: () => {
        const running = host.syncRun.running();
        host.syncRun.cancel();
        return cancelOutcome(running, true);
      },
    },
  ];
}

function cancelOutcome(running: boolean, done: boolean): CliOutcome {
  if (!running) return { summary: "No sync started from the command line is under way.", effect: "unchanged" };
  return { summary: done ? "Asked the sync run to stop." : "Would ask the sync run to stop.", effect: "changed" };
}

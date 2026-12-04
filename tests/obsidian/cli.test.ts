// The plugin's commands at the Obsidian CLI, wired through the real `onload` against the kit mock (`runCli` stands in for the CLI).
// The vault and the account are invented; the account points at a dead loopback port and no action opens a connection. What only the
// real CLI can show is not claimed here.
import { beforeEach, describe, expect, it } from "vitest";

import MailstonePlugin from "../../src/main";
import { mailCliActions, type MailCliHost } from "../../src/obsidian/cli";
import { forgetSender } from "../../src/core/api/trust";
import { DEFAULT_SETTINGS, newAccount, type MailstoneSettings } from "../../src/core/settings";
import { registerCliActions } from "../../src/vendor/kit-obsidian/cli-actions";
import { validateCliEnvelope, validateCliStatus } from "../../src/vendor/code-kit/cli-contract";
import { Plugin, TFile, runCli } from "../vendor/kit/obsidian-mock";
import { makeApp } from "../helpers/memory-vault";

const MANIFEST = { id: "mailstone", name: "Mailstone", version: "9.9.9" };
const COMMANDS = ["mailstone:status", "mailstone:relink", "mailstone:remove-eml", "mailstone:stop-following", "mailstone:revoke-sender"];

const ZONE = "%% mailstone:begin %%\n## Message\nHello\n%% mailstone:end %%\n";
const ROOT = "Mail/2026/root.md";
const REPLY = "Mail/2026/reply.md";
const EML = "Mail/2026/_eml/root.eml";

const note = (id: string, extra = "", body = ZONE): string => `---\nmail_id: ${id}\nmail_source: acc/Vault\nmail_state: live\n${extra}---\n## Notes\n\n${body}`;

function account(): MailstoneSettings["accounts"][number] {
  const a = newAccount("probe");
  a.label = "someone@example.invalid";
  a.username = "someone@example.invalid";
  a.imap = { host: "127.0.0.1", port: 9, tls: "implicit" };
  a.identities = [{ id: "me", address: "someone@example.invalid", name: "Some One" }];
  a.defaultIdentityId = "me";
  return a;
}

interface Setup { app: any; plugin: any; files: () => Promise<string> }

async function setup(patch: { saveEml?: boolean; followField?: string; replyExtra?: string; rootBody?: string; onlyRoot?: boolean } = {}): Promise<Setup> {
  const app = makeApp();
  await app.vault.create(ROOT, note("a@example.invalid", "", patch.rootBody ?? ZONE));
  if (!patch.onlyRoot) await app.vault.create(REPLY, note("b@example.invalid", patch.replyExtra ?? "in_reply_to: a@example.invalid\n"));
  await app.vault.createBinary(EML, new TextEncoder().encode("Message-ID: <a@example.invalid>\r\nSubject: x\r\n\r\ny\r\n").buffer);
  await app.vault.create("Loose.md", "# Loose\n");
  await app.vault.create("data.txt", "text\n");
  app.metadataCache.getFirstLinkpathDest = (name: string): TFile | null =>
    app.vault.getFiles().find((f: TFile) => f.basename === name || f.path === name) ?? null;
  app.secretStorage = { getSecret: () => null, setSecret: () => {} };
  app.workspace.onLayoutReady = () => {};

  const base = structuredClone(DEFAULT_SETTINGS);
  const settings: MailstoneSettings = {
    ...base,
    accounts: [account()],
    profile: { ...base.profile, saveEml: patch.saveEml ?? true, ...(patch.followField !== undefined ? { followField: patch.followField } : {}) },
    trustedSenders: [{ pluginId: "calendar-notes", transportId: "probe/me" }, { pluginId: "other-plugin", transportId: "probe/me" }],
  };
  const plugin: any = new (MailstonePlugin as any)(app, MANIFEST);
  let stored: unknown = { settings, zoneHashes: {}, uidCache: {}, runState: {} };
  plugin.loadData = async () => stored;
  plugin.saveData = async (d: unknown) => { stored = d; };
  await plugin.onload();
  const snapshot = async (): Promise<string> => {
    const out: string[] = [];
    for (const f of app.vault.getFiles() as TFile[]) out.push(f.extension === "eml" ? f.path : `${f.path}\n${await app.vault.read(f)}`);
    return JSON.stringify([out.sort(), plugin.settings, stored]);
  };
  return { app, plugin, files: snapshot };
}

async function call(plugin: unknown, action: string, params: Record<string, string> = {}): Promise<any> {
  const out = await runCli(plugin as never, `mailstone:${action}`, { ...params, format: "json" });
  const answer = JSON.parse(out);
  expect(validateCliEnvelope(answer)).toEqual([]);
  return answer;
}

describe("wiring", () => {
  it("registers the status command and the four actions without a defect", async () => {
    const { plugin } = await setup();
    expect(Object.keys(plugin.cliHandlers)).toEqual(COMMANDS);
    const bare = new Plugin(makeApp(), MANIFEST);
    const host = { settings: () => plugin.settings } as unknown as MailCliHost;
    expect(registerCliActions(bare as never, mailCliActions(host), { state: () => ({ mail_folder: "Mail" }) }).defects).toEqual([]);
  });

  it("status passes the validator and carries no address, host, label or key chain id", async () => {
    const { plugin } = await setup();
    const answer = await call(plugin, "status");
    expect(validateCliStatus(answer)).toEqual([]);
    expect(answer.data.state).toMatchObject({
      accounts: 1, accounts_sync_enabled: 1, accounts_follow_threads: 0, mail_notes: 2, mail_folder: "Mail", save_eml: true,
      last_successful_sync: "never", sync_running: false, trusted_plugins: 2, trusted_plugin_ids: "calendar-notes, other-plugin",
    });
    const raw = JSON.stringify(answer);
    for (const secretish of ["example.invalid", "127.0.0.1", plugin.settings.accounts[0].secretId, "probe/me", "Some One"]) expect(raw).not.toContain(secretish);
  });

  it("answers an unknown parameter with usage at every action, and writes nothing", async () => {
    const s = await setup({ saveEml: false });
    const before = await s.files();
    for (const [action, params] of [["relink", { all: "true" }], ["remove-eml", { all: "true" }], ["stop-following", { path: REPLY }], ["revoke-sender", { id: "calendar-notes" }]] as const) {
      const answer = await call(s.plugin, action, { ...params, bogus: "1" });
      expect(answer).toMatchObject({ ok: false, error: { code: "usage" } });
    }
    expect(await s.files()).toBe(before);
  });
});

describe("relink", () => {
  it("previews with dry-run and answers needs-review without it; neither writes", async () => {
    const s = await setup();
    const before = await s.files();
    const dry = await call(s.plugin, "relink", { all: "true", "dry-run": "true" });
    expect(dry).toMatchObject({ ok: true, effect: "none", dry_run: true, planned: { effect: "changed", paths: [REPLY] }, data: { total: 1, listed: 1 } });
    const real = await call(s.plugin, "relink", { all: "true" });
    expect(real).toMatchObject({ ok: false, error: { code: "needs-review" } });
    expect(await s.files()).toBe(before);
  });

  it("has nothing to do without a reply that points at a note", async () => {
    const { plugin } = await setup({ onlyRoot: true });
    expect(await call(plugin, "relink", { all: "true" })).toMatchObject({ ok: true, effect: "unchanged", data: { total: 0 } });
  });

  it("caps paths and changes at limit= and counts all", async () => {
    const s = await setup();
    await s.app.vault.create("Mail/2026/second.md", note("c@example.invalid", "in_reply_to: a@example.invalid\n"));
    const dry = await call(s.plugin, "relink", { all: "true", "dry-run": "true", limit: "1" });
    expect(dry.planned.paths).toHaveLength(1);
    expect(dry.data).toMatchObject({ total: 2, listed: 1 });
    expect(dry.data.changes).toHaveLength(1);
  });

  it("refuses a bad limit and a missing scope as usage", async () => {
    const { plugin } = await setup();
    expect(await call(plugin, "relink", { all: "true", limit: "0" })).toMatchObject({ error: { code: "usage" } });
    expect(await call(plugin, "relink", { all: "true", limit: "many" })).toMatchObject({ error: { code: "usage" } });
    expect(await call(plugin, "relink")).toMatchObject({ error: { code: "usage" } });
  });
});

describe("remove-eml", () => {
  it("is refused while the originals are being kept", async () => {
    const { plugin } = await setup({ saveEml: true });
    expect(await call(plugin, "remove-eml", { all: "true", "dry-run": "true" })).toMatchObject({ ok: false, error: { code: "refused" } });
  });

  it("names the files it would trash and trashes none, with or without dry-run", async () => {
    const s = await setup({ saveEml: false });
    const dry = await call(s.plugin, "remove-eml", { all: "true", "dry-run": "true" });
    expect(dry).toMatchObject({ ok: true, effect: "none", planned: { effect: "deleted", paths: [EML] } });
    expect(await call(s.plugin, "remove-eml", { all: "true" })).toMatchObject({ ok: false, error: { code: "needs-review" } });
    expect(s.app.__trashed).toEqual([]);
    expect(s.app.vault.getAbstractFileByPath(EML)).not.toBeNull();
  });

  it("has nothing to do without a stored file", async () => {
    const s = await setup({ saveEml: false });
    await s.app.fileManager.trashFile(s.app.vault.getAbstractFileByPath(EML));
    expect(await call(s.plugin, "remove-eml", { all: "true" })).toMatchObject({ ok: true, effect: "unchanged" });
  });
});

describe("stop-following", () => {
  it("previews the mark on the first mail of the thread and writes nothing", async () => {
    const s = await setup();
    const before = await s.files();
    const dry = await call(s.plugin, "stop-following", { path: REPLY, "dry-run": "true" });
    expect(dry).toMatchObject({ ok: true, planned: { effect: "changed", paths: [ROOT] }, data: { target: REPLY } });
    expect(await call(s.plugin, "stop-following", { file: "reply" })).toMatchObject({ error: { code: "needs-review" } });
    expect(await s.files()).toBe(before);
  });

  it("says unchanged for a thread that is stopped already", async () => {
    const { plugin } = await setup({ replyExtra: "in_reply_to: a@example.invalid\nmail_follow: false\n" });
    expect(await call(plugin, "stop-following", { path: REPLY })).toMatchObject({ ok: true, effect: "unchanged" });
  });

  it("has each of its refusals", async () => {
    const { plugin } = await setup();
    expect(await call(plugin, "stop-following", { path: "Loose.md" })).toMatchObject({ error: { code: "refused" } });
    expect(await call(plugin, "stop-following", { path: "data.txt" })).toMatchObject({ error: { code: "usage" } });
    expect(await call(plugin, "stop-following", { path: "Nope.md" })).toMatchObject({ error: { code: "not-found" } });
    expect(await call(plugin, "stop-following")).toMatchObject({ error: { code: "usage" } });
    expect(await call((await setup({ followField: "" })).plugin, "stop-following", { path: REPLY })).toMatchObject({ error: { code: "refused", message: expect.stringContaining("follow field is off") } });
    expect(await call((await setup({ rootBody: "no markers\n" })).plugin, "stop-following", { path: REPLY })).toMatchObject({ error: { code: "refused", message: expect.stringContaining("managed message section") } });
  });
});

describe("revoke-sender", () => {
  let s: Setup;
  beforeEach(async () => { s = await setup(); });

  it("writes nothing with dry-run", async () => {
    const before = await s.files();
    expect(await call(s.plugin, "revoke-sender", { id: "calendar-notes", "dry-run": "true" })).toMatchObject({ ok: true, effect: "none", dry_run: true, state_only: true, data: { trusted_plugins_left: 1 } });
    expect(await s.files()).toBe(before);
  });

  it("removes the one permission and saves it", async () => {
    expect(await call(s.plugin, "revoke-sender", { id: "calendar-notes" })).toMatchObject({ ok: true, effect: "changed", paths: [], state_only: true });
    expect(s.plugin.settings.trustedSenders.map((t: { pluginId: string }) => t.pluginId)).toEqual(["other-plugin"]);
    expect(((await s.plugin.loadData()) as { settings: MailstoneSettings }).settings.trustedSenders).toHaveLength(1);
  });

  it("answers not-found for an unknown id and usage without one", async () => {
    expect(await call(s.plugin, "revoke-sender", { id: "nobody" })).toMatchObject({ error: { code: "not-found" } });
    expect(await call(s.plugin, "revoke-sender")).toMatchObject({ error: { code: "usage" } });
  });

  it("forgetSender leaves the input as it is", () => {
    const list = [{ pluginId: "a", transportId: "t" }];
    expect(forgetSender(list, "a")).toEqual([]);
    expect(list).toHaveLength(1);
  });
});

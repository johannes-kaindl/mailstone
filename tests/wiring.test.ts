// Verdrahtung: die Plugin-Klasse mountet die Kit-App. Die Fachtests liegen im Kit (obsidian-kit `tests/apps/mailstone/`).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { App } from "obsidian";
import { buildStyles } from "../scripts/build-styles.mjs";
import MailstonePlugin from "../src/main";
import { validateCliStatus } from "../src/vendor/code-kit/cli-contract";
import { runCli } from "./vendor/kit/obsidian-mock";
import { installWindowTimers } from "./vendor/kit/window-timers";

installWindowTimers();

async function loaded(): Promise<MailstonePlugin> {
  const app = new App() as unknown as { secretStorage: unknown };
  app.secretStorage = { getSecret: () => null, setSecret: () => {} };
  const plugin = new MailstonePlugin(app as never, { id: "mailstone", name: "Mailstone", version: "0.0.0" } as never);
  await plugin.onload();
  return plugin;
}

describe("MailstonePlugin (Verdrahtung)", () => {
  it("mountet die Kit-App beim Laden: Befehle, Einstellungs-Tab, Naht für Verbraucher und Treiber", async () => {
    const plugin = await loaded();
    expect((plugin as unknown as { commands: { id: string }[] }).commands.map((c) => c.id)).toEqual([
      "sync-mailbox", "check-waiting-mails", "move-relocated-mails", "mail-showFollowUps", "open-cockpit", "mail-rerender", "mail-relink", "mail-linkEml", "mail-recomputeThreads", "mail-alignThreadFields",
      "mail-stopFollowing", "mail-resumeFollowing", "mail-extractAttachment", "mail-replyExternal", "mail-createTask", "mail-removeEml", "import-eml-folder", "pseudonymize-existing-mails", "undo-pseudonymize-existing-mails", "discard-pseudonymize-backups", "undo-eml-import", "send-test-mail",
    ]);
    expect((plugin as unknown as { settingTabs: unknown[] }).settingTabs).toHaveLength(1);
    const seam = plugin as unknown as { api: { apiVersion: number }; settings: { accounts: unknown[] }; saveSettings: unknown; runState: unknown; busy: unknown; syncService: unknown };
    expect(seam.api.apiVersion).toBe(1);
    expect(seam.settings.accounts).toEqual([]);
    expect(typeof seam.saveSettings).toBe("function");
    expect(seam.runState).toEqual({});
    expect(seam.busy).toBeDefined();
    expect(seam.syncService).toBeDefined();
  });

  it("meldet die CLI-Aktionen an und antwortet auf status nach Vertrag", async () => {
    const plugin = await loaded();
    expect(Object.keys((plugin as unknown as { cliHandlers: object }).cliHandlers)).toEqual(
      ["status", "relink", "link-eml", "remove-eml", "stop-following", "resume-following", "recompute-threads", "align-thread-fields", "revoke-sender", "inbox-list", "follow-ups", "sync", "sync-cancel", "reply-external", "create-task"].map((a) => `mailstone:${a}`),
    );
    expect(validateCliStatus(JSON.parse(await runCli(plugin as never, "mailstone:status", { format: "json" })))).toEqual([]);
  });

  it("styles.css ist die erzeugte Kopie der vendorten CSS-Konstanten", () => {
    expect(readFileSync("styles.css", "utf8")).toBe(buildStyles());
  });
});

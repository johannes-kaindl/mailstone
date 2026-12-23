// Der Test-IMAP der Store-Aufnahmen gegen den echten (vendorten) IMAP-Client: lesen, verschieben, nur auf 127.0.0.1.
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { imapConnect } from "../src/vendor/code-kit/imap-client";
import { createBusyGuard } from "../src/vendor/code-kit/busy-guard";
import { adoptMessage } from "../src/vendor/kit-app/mailstone/core/inbox/actions";
import { imapConnectWritable } from "../src/vendor/code-kit/imap-client";
import { nodeSocketTransport } from "../src/vendor/kit-obsidian/node-socket";

let dir = "";
let server: ChildProcess;
let port = 0;
let log = "";
const vorher = (globalThis as { window?: unknown }).window;

beforeAll(async () => {
  Object.assign(globalThis, { window: { require: createRequire(import.meta.url), setTimeout, clearTimeout } });
  dir = mkdtempSync(join(tmpdir(), "listing-imap-"));
  cpSync("docs/images/fixture/listing", dir, { recursive: true });
  server = spawn(process.execPath, ["scripts/listing-imap.mjs"], { env: { ...process.env, DIR: dir, PORT: "0" } });
  port = await new Promise<number>((ok, nein) => {
    server.on("error", nein);
    server.stdout!.on("data", (d) => {
      log += String(d);
      const t = /listening on 127\.0\.0\.1:(\d+)/.exec(log);
      if (t) ok(Number(t[1]));
    });
  });
});

afterAll(() => {
  server.kill();
  rmSync(dir, { recursive: true, force: true });
  Object.assign(globalThis, { window: vorher });
});

const optionen = () => ({
  host: "127.0.0.1", port, tls: "none" as const, username: "sam@example.org", password: "platzhalter",
  timers: { setTimeout: (f: () => void, ms: number) => setTimeout(f, ms) as unknown as number, clearTimeout: (h: number) => clearTimeout(h) },
  allowInsecureAuth: true,
});

async function lesen(ordner: string): Promise<{ betreffe: string[]; ordner: string[] }> {
  const r = await imapConnect(nodeSocketTransport(), optionen());
  if (!r.ok) throw new Error(`${r.code}: ${r.detail}`);
  const s = r.session;
  const geprueft = await s.examine(ordner);
  if (!geprueft.ok) throw new Error(geprueft.detail);
  const uids = await s.uidSearchAll();
  const betreffe: string[] = [];
  for (const uid of uids) betreffe.push(/^Subject: (.*)$/m.exec(new TextDecoder().decode((await s.uidFetchBody(uid))!))![1]!.trim());
  expect((await s.uidFetchHeaders(uids)).size).toBe(uids.length);
  expect((await s.uidFetchMessageIds(uids)).size).toBe(uids.length);
  const liste = (await s.listMailboxes(ordner))!.map((m) => m.name);
  await s.logout();
  return { betreffe, ordner: liste };
}

describe("listing-imap", () => {
  it("liest nur lesend: EXAMINE und BODY.PEEK", async () => {
    expect((await lesen("INBOX")).betreffe).toEqual(["Seed order", "Shed roof quote", "Choir on Friday"]);
    expect((await lesen("Vault")).betreffe).toEqual(["Garden plan"]);
    expect(log).not.toMatch(/< SELECT/);
    expect(log).not.toMatch(/BODY\[/);
    expect(log).not.toContain("platzhalter");
  });

  it("nennt Unterordner", async () => {
    cpSync(join("docs/images/fixture/listing", "mehr"), dir, { recursive: true });
    expect((await lesen("Vault")).ordner).toEqual(["Vault", "Vault/Projects"]);
  });

  it("verschiebt die Datei mit der Aktion des Plugins", async () => {
    const r = await adoptMessage(
      { connect: () => imapConnectWritable(nodeSocketTransport(), optionen()), busy: createBusyGuard() },
      { uid: 2, sourceFolder: "INBOX", targetFolder: "Vault" },
    );
    expect(r).toEqual({ ok: true });
    expect(readdirSync(join(dir, "INBOX")).join()).not.toContain("shed-roof-quote");
    expect(readdirSync(join(dir, "Vault")).join()).toContain("shed-roof-quote");
  });
});

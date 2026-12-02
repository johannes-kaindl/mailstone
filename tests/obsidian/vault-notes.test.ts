import { describe, it, expect, vi } from "vitest";
import { vaultPlanExecutor, findMailNotes, mailIndex, trashEml } from "../../src/obsidian/vault-notes";
import { makeApp } from "../helpers/memory-vault";
import { defaultMailProfile } from "../../src/core/mirror/profile";

describe("vaultPlanExecutor", () => {
  it("create legt .md und .eml an und merkt den Zone-Hash", async () => {
    const app = makeApp();
    const hashes = new Map<string, string>();
    const ex = vaultPlanExecutor(app, { get: (k) => hashes.get(k) ?? null, set: (k, v) => { hashes.set(k, v); } });
    const r = await ex.execute([{ kind: "create", path: "Mail/2026/x.md", emlPath: "Mail/2026/_eml/x.eml", content: "---\nmail_id: a@x\n---\nbody", eml: new Uint8Array([1, 2]), mailId: "a@x", zoneHash: "h1" }]);
    expect(r.created).toBe(1);
    expect(r.errors).toEqual([]);
    expect(await app.vault.adapter.exists("Mail/2026/x.md")).toBe(true);
    expect(await app.vault.adapter.exists("Mail/2026/_eml/x.eml")).toBe(true);
    expect(hashes.get("a@x")).toBe("h1");
  });
  it("create ohne emlPath legt nur die .md an: kein createBinary, kein _eml-Ordner (A6)", async () => {
    const app = makeApp();
    const spy = vi.spyOn(app.vault, "createBinary");
    const ex = vaultPlanExecutor(app, { get: () => null, set: () => {} });
    const r = await ex.execute([{ kind: "create", path: "Mail/2026/x.md", emlPath: null, content: "---\nmail_id: a@x\n---\nbody", eml: new Uint8Array([1, 2]), mailId: "a@x", zoneHash: "h1" }]);
    expect(r.created).toBe(1);
    expect(r.errors).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
    expect(await app.vault.adapter.exists("Mail/2026/x.md")).toBe(true);
    expect(await app.vault.adapter.exists("Mail/2026/_eml")).toBe(false);
  });
  it("setState schreibt in das Profil-Feld (stateField), nicht in ein fest verdrahtetes", async () => {
    const app = makeApp();
    await app.vault.create("Mail/y.md", "---\nmail_id: b@x\nzustand: live\nup: \"[[P]]\"\n---\ntext");
    const ex = vaultPlanExecutor(app, { get: () => null, set: () => {} });
    const r = await ex.execute([{ kind: "setState", path: "Mail/y.md", mailId: "b@x", state: "detached", stateField: "zustand" }]);
    expect(r.stateChanged).toBe(1);
    const c = await app.vault.adapter.read("Mail/y.md");
    expect(c).toContain("zustand: detached");
    expect(c).toContain('up: "[[P]]"');
  });
  const relocate = { kind: "relocate" as const, path: "Mail/2026/a.md", to: "Mail/Projekt/2026/a.md", eml: { from: "Mail/2026/_eml/a.eml", to: "Mail/Projekt/2026/_eml/a.eml" }, mailId: "a@x", source: "acc/Vault/Projekt", sourceField: "mail_source", stateField: "mail_state" };
  it("relocate zieht Notiz und .eml um und schreibt Herkunft und Zustand, der Rest bleibt Byte fuer Byte", async () => {
    const app = makeApp();
    await app.vault.create("Mail/2026/a.md", "---\nmail_id: a@x\nmail_source: acc/Vault\nmail_state: detached\n# Kommentar\n---\ntext");
    await app.vault.createBinary("Mail/2026/_eml/a.eml", new Uint8Array([1]).buffer);
    const r = await vaultPlanExecutor(app, { get: () => null, set: () => {} }).execute([relocate]);
    expect(r.errors).toEqual([]);
    expect(r.stateChanged).toBe(1);
    expect(await app.vault.adapter.exists("Mail/2026/a.md")).toBe(false);
    expect(await app.vault.adapter.read("Mail/Projekt/2026/a.md")).toBe("---\nmail_id: a@x\nmail_source: acc/Vault/Projekt\nmail_state: live\n# Kommentar\n---\ntext");
    expect(await app.vault.adapter.exists("Mail/Projekt/2026/_eml/a.eml")).toBe(true);
  });
  it("relocate mit gleichem Ziel schreibt nur die Felder", async () => {
    const app = makeApp();
    await app.vault.create("Projekte/a.md", "---\nmail_id: a@x\nmail_source: acc/Vault\nmail_state: live\n---\ntext");
    const r = await vaultPlanExecutor(app, { get: () => null, set: () => {} }).execute([{ ...relocate, path: "Projekte/a.md", to: "Projekte/a.md", eml: null }]);
    expect(r.errors).toEqual([]);
    expect(await app.vault.adapter.read("Projekte/a.md")).toContain("mail_source: acc/Vault/Projekt");
  });
  it("relocate laesst die Notiz samt altem Stand liegen, wenn das Ziel inzwischen belegt ist (Fehler dieser Notiz)", async () => {
    const app = makeApp();
    await app.vault.create("Mail/2026/a.md", "---\nmail_id: a@x\nmail_source: acc/Vault\nmail_state: live\n---\ntext");
    await app.vault.create("Mail/Projekt/2026/a.md", "fremd");
    const r = await vaultPlanExecutor(app, { get: () => null, set: () => {} }).execute([relocate]);
    expect(r.errors).toHaveLength(1);
    expect(await app.vault.adapter.read("Mail/2026/a.md")).toContain("mail_source: acc/Vault\n");
    expect(await app.vault.adapter.read("Mail/Projekt/2026/a.md")).toBe("fremd");
  });
  // Ein Zustandsfeld, das der Zeilenleser nicht als Schluessel erkennt (Nicht-ASCII-Zeichen), faellt
  // auf `processFrontMatter` zurueck, statt bei jedem Lauf eine weitere Zeile anzuhaengen.
  it("setState faellt bei einem Zustandsfeld mit Nicht-ASCII-Zeichen auf die API zurueck", async () => {
    const app = makeApp();
    await app.vault.create("Mail/y.md", "---\nmail_id: b@x\nzustand-ä: live\n---\ntext");
    const ex = vaultPlanExecutor(app, { get: () => null, set: () => {} });
    const geplant = [{ kind: "setState" as const, path: "Mail/y.md", mailId: "b@x", state: "detached" as const, stateField: "zustand-ä" }];
    await ex.execute(geplant);
    await ex.execute(geplant);
    const c = await app.vault.adapter.read("Mail/y.md");
    expect(c.match(/zustand-ä:/g)).toHaveLength(1);
    expect(c).toContain("zustand-ä: detached");
  });
  // M3-Nachlese, an einem echten Postfach gemessen (2026-08-30): der Zustandswechsel lief ueber
  // `fileManager.processFrontMatter`, und das re-serialisiert den ganzen Block — aus
  // `to: [adresse]` wurde eine Block-Liste. Der Mock bildet genau dieses Verhalten ab
  // (memory-vault.ts:94 serialisiert den kompletten Frontmatter neu), dieser Test war vor der
  // Umstellung auf `setFrontmatterField` also rot.
  it("setState laesst die Formatierung fremder Felder unangetastet", async () => {
    const app = makeApp();
    const vorher = [
      "---",
      "mail_id: b@x",
      "to: [wer@example.net]",
      "zustand: live",
      "# ein Kommentar",
      "---",
      "text",
    ].join("\n");
    await app.vault.create("Mail/y.md", vorher);
    const ex = vaultPlanExecutor(app, { get: () => null, set: () => {} });
    await ex.execute([{ kind: "setState", path: "Mail/y.md", mailId: "b@x", state: "detached", stateField: "zustand" }]);
    const c = await app.vault.adapter.read("Mail/y.md");
    expect(c).toContain("zustand: detached");
    expect(c).toContain("to: [wer@example.net]");
    expect(c).toContain("# ein Kommentar");
    // Genau eine Zeile hat sich geaendert.
    const alteZeilen = vorher.split("\n");
    expect(c.split("\n").filter((z: string, i: number) => z !== alteZeilen[i])).toEqual(["zustand: detached"]);
  });

  // M1-Nachlese Punkt 5 (2026-08-23, offen bis 2026-09-03): `ensureFolder` prueft erst
  // `exists` und ruft dann `createFolder` — zwischen beiden kann ein anderer Vorgang denselben
  // Ordner anlegen (Sync und ein Kommando laufen nebeneinander). Der Wurf des Nachbarn darf den
  // eigenen Plan nicht scheitern lassen; existiert der Ordner danach, war der Zweck erfuellt.
  it("ein nebenlaeufig erzeugter Ordner laesst create nicht scheitern", async () => {
    const app = makeApp();
    let erzeugt = false;
    const echt = app.vault.createFolder.bind(app.vault);
    app.vault.createFolder = async (pfad: string): Promise<void> => {
      // Der Nachbar war schneller: der Ordner entsteht, und Obsidian wirft trotzdem.
      erzeugt = true;
      await echt(pfad);
      throw new Error("Folder already exists.");
    };
    const ex = vaultPlanExecutor(app, { get: () => null, set: () => {} });
    const r = await ex.execute([{ kind: "create", path: "Mail/2026/x.md", emlPath: "Mail/2026/_eml/x.eml", content: "x", eml: new Uint8Array([1]), mailId: "a@x", zoneHash: "h" }]);
    expect(erzeugt).toBe(true);
    expect(r.errors).toEqual([]);
    expect(r.created).toBe(1);
  });

  it("ein echter Ordner-Fehler bleibt ein Fehler", async () => {
    const app = makeApp();
    app.vault.createFolder = (): Promise<void> => Promise.reject(new Error("Kein Schreibrecht"));
    const ex = vaultPlanExecutor(app, { get: () => null, set: () => {} });
    const r = await ex.execute([{ kind: "create", path: "Mail/2026/x.md", emlPath: "Mail/2026/_eml/x.eml", content: "x", eml: new Uint8Array([1]), mailId: "a@x", zoneHash: "h" }]);
    expect(r.created).toBe(0);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]?.message).toContain("Kein Schreibrecht");
  });

  // K15 (Welle 39): ensureVaultFolder wirft nie und meldet eine Datei am Ort des Ordners als `not-a-folder`; vault-notes macht daraus einen Fehler
  // der einzelnen Mail, statt die Notiz in einen Pfad unter einer Datei zu schreiben.
  it("eine Datei am Ort des Ordners ist ein Fehler der Mail, keine Notiz entsteht", async () => {
    const app = makeApp();
    await app.vault.create("Mail", "ich bin eine Datei");
    const ex = vaultPlanExecutor(app, { get: () => null, set: () => {} });
    const r = await ex.execute([{ kind: "create", path: "Mail/2026/x.md", emlPath: null, content: "x", eml: new Uint8Array([1]), mailId: "a@x", zoneHash: "h" }]);
    expect(r.created).toBe(0);
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]?.message).toContain("Mail");
    expect(await app.vault.adapter.exists("Mail/2026/x.md")).toBe(false);
  });

  it("Fehler bei einem Plan stoppt die anderen nicht und landet in errors", async () => {
    const app = makeApp();
    const echt = app.vault.create;
    app.vault.create = async (path: string, content: string) => {
      if (path === "Mail/kaputt.md") throw new Error("Schreibfehler");
      return echt(path, content);
    };
    const ex = vaultPlanExecutor(app, { get: () => null, set: () => {} });
    const r = await ex.execute([
      { kind: "create", path: "Mail/kaputt.md", emlPath: "Mail/_eml/kaputt.eml", content: "x", eml: new Uint8Array([1]), mailId: "k@x", zoneHash: "h" },
      { kind: "create", path: "Mail/gut.md", emlPath: "Mail/_eml/gut.eml", content: "y", eml: new Uint8Array([2]), mailId: "g@x", zoneHash: "h2" },
    ]);
    expect(r.created).toBe(1);
    expect(r.errors.length).toBe(1);
    expect(r.errors[0]?.message).toContain("Schreibfehler");
    expect(r.errors[0]?.plan.path).toBe("Mail/kaputt.md");
    expect(await app.vault.adapter.exists("Mail/gut.md")).toBe(true);
  });
  it("expectedContent gesetzt und die Datei stimmt noch ueberein → schreibt", async () => {
    const app = makeApp();
    await app.vault.create("Mail/x.md", "alt");
    const ex = vaultPlanExecutor(app, { get: () => null, set: () => {} });
    const r = await ex.execute([{ kind: "update", path: "Mail/x.md", content: "neu", mailId: "a@x", zoneHash: "h", expectedContent: "alt" }]);
    expect(r.updated).toBe(1);
    expect(r.skipped).toEqual([]);
    expect(await app.vault.adapter.read("Mail/x.md")).toBe("neu");
  });

  it("expectedContent gesetzt, aber die Datei hat sich zwischenzeitlich geaendert → skip statt Ueberschreiben (Fund 2, M3b-Nachlese)", async () => {
    const app = makeApp();
    await app.vault.create("Mail/x.md", "zwischenzeitlich geaendert");
    const ex = vaultPlanExecutor(app, { get: () => null, set: () => {} });
    const r = await ex.execute([{ kind: "update", path: "Mail/x.md", content: "neu", mailId: "a@x", zoneHash: "h", expectedContent: "alter Stand, aus dem der Plan berechnet wurde" }]);
    expect(r.updated).toBe(0);
    expect(r.skipped).toHaveLength(1);
    expect(r.skipped[0]?.kind === "skip" && r.skipped[0].reason).toBe("content-changed");
    // Nichts wurde ueberschrieben — die zwischenzeitliche Aenderung bleibt stehen.
    expect(await app.vault.adapter.read("Mail/x.md")).toBe("zwischenzeitlich geaendert");
  });

  it("kein expectedContent (Sync-/Import-Pfad) → schreibt wie bisher, ohne zu lesen", async () => {
    const app = makeApp();
    await app.vault.create("Mail/x.md", "irgendwas anderes als der Plan erwartet");
    const ex = vaultPlanExecutor(app, { get: () => null, set: () => {} });
    const r = await ex.execute([{ kind: "update", path: "Mail/x.md", content: "neu", mailId: "a@x", zoneHash: "h" }]);
    expect(r.updated).toBe(1);
    expect(await app.vault.adapter.read("Mail/x.md")).toBe("neu");
  });

  it("nicht auffindbares Ziel → skip mit reason missing-target", async () => {
    const app = makeApp();
    const ex = vaultPlanExecutor(app, { get: () => null, set: () => {} });
    const r = await ex.execute([
      { kind: "setState", path: "Mail/fehlt.md", mailId: "b@x", state: "detached", stateField: "mail_state" },
      { kind: "update", path: "Mail/fehlt-auch.md", content: "x", mailId: "c@x", zoneHash: "h" },
    ]);
    expect(r.stateChanged).toBe(0);
    expect(r.updated).toBe(0);
    expect(r.skipped.length).toBe(2);
    expect(r.skipped[0]?.kind === "skip" && r.skipped[0].reason).toBe("missing-target");
    expect(r.skipped[1]?.kind === "skip" && r.skipped[1].reason).toBe("missing-target");
  });
  it("findMailNotes indiziert ueber metadataCache", async () => {
    const app = makeApp();
    await app.vault.create("Mail/z.md", "---\nmail_id: c@x\n---\n");
    const idx = findMailNotes(app, "mail_id");
    expect(idx.get("c@x")?.path).toBe("Mail/z.md");
  });

  it("mailIndex liest id, state und source aus dem Frontmatter", () => {
    const app = makeApp([
      { path: "Mail/2026/a.md", frontmatter: { mail_id: "a@x", mail_state: "live", mail_source: "acc/Vault" } },
      { path: "Notiz.md", frontmatter: { title: "ohne mail_id" } },
    ]);
    const index = mailIndex(app, defaultMailProfile());
    expect(index.get("a@x")).toEqual({ path: "Mail/2026/a.md", state: "live", source: "acc/Vault" });
    expect(index.size).toBe(1);
  });

  it("liest die Markierungen nur mit dem Schalter, und setMarkers schreibt sie in die Notiz", async () => {
    const app = makeApp();
    await app.vault.create("Mail/2026/a.md", "---\nmail_id: a@x\nfremd: 1 # Kommentar\n---\ntext\n");
    const r = await vaultPlanExecutor(app, { get: () => null, set: () => {} }).execute([{ kind: "setMarkers", path: "Mail/2026/a.md", mailId: "a@x", values: { mail_flagged: true, mail_keywords: ["A"] } }]);
    expect(r.skipped).toEqual([]);
    const text = await app.vault.read(app.vault.getFileByPath("Mail/2026/a.md")!);
    expect(text).toContain("fremd: 1 # Kommentar\n");
    expect(text).toMatch(/^mail_flagged: true$/m);
    expect(text).toContain("mail_keywords");
    const mit = makeApp([{ path: "Mail/2026/b.md", frontmatter: { mail_id: "b@x", mail_flagged: true } }]);
    expect(mailIndex(mit, { ...defaultMailProfile(), serverMarkers: true }).get("b@x")?.markers).toEqual({ flagged: "true", answered: undefined, keywords: undefined }); // der Test-Vault liest Wahrheitswerte als Text, Obsidian als boolean (V28)
    expect(mailIndex(mit, defaultMailProfile()).get("b@x")).not.toHaveProperty("markers");
  });
});

describe("trashEml (mail.removeEml)", () => {
  it("legt eine .eml ueber fileManager.trashFile in den Papierkorb", async () => {
    const app = makeApp();
    await app.vault.createBinary("Mail/2026/_eml/x.eml", new Uint8Array([1]).buffer);
    await trashEml(app)("Mail/2026/_eml/x.eml");
    expect(app.__trashed).toEqual(["Mail/2026/_eml/x.eml"]);
  });
  it("verweigert alles, was keine .eml ist: nie eine Notiz, nie ein Anhang", async () => {
    const app = makeApp();
    await app.vault.create("Mail/2026/x.md", "text");
    await app.vault.createBinary("Anhaenge/a.pdf", new Uint8Array([1]).buffer);
    await expect(trashEml(app)("Mail/2026/x.md")).rejects.toThrow(/\.eml/);
    await expect(trashEml(app)("Anhaenge/a.pdf")).rejects.toThrow(/\.eml/);
    expect(app.__trashed).toEqual([]);
  });
  it("eine schon fehlende Datei ist erledigt, kein Fehler", async () => {
    const app = makeApp();
    await expect(trashEml(app)("Mail/2026/_eml/weg.eml")).resolves.toBeUndefined();
    expect(app.__trashed).toEqual([]);
  });
});

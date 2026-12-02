import { describe, expect, it } from "vitest";
import { mirrorTree, ownsSource, vaultFolderOf } from "../../../src/core/sync/mirror-folders";
import { newAccount } from "../../../src/core/settings";
import type { ImapMailbox } from "../../../src/core/imap/client";

const box = (name: string, flags: string[] = [], delimiter: string | null = "/"): ImapMailbox => ({ name, delimiter, flags });
const folders = { ...newAccount("acc").folders, allowlist: "Vault" };

describe("mirrorTree", () => {
  it("nimmt die Wurzel zuerst und alle Ordner darunter, jede Ebene, nach Namen sortiert", () => {
    const t = mirrorTree([box("Vault/B"), box("Vault"), box("Vault/A/Tief"), box("Vault/A")], folders);
    expect(t).toEqual({ root: "Vault", delimiter: "/", folders: ["Vault", "Vault/A", "Vault/A/Tief", "Vault/B"] });
  });
  it("laesst fremde Nachbarn mit gleichem Namensanfang, nicht waehlbare Ordner und die Ordner des Kontos weg", () => {
    const t = mirrorTree(
      [box("Vault"), box("VaultAlt"), box("Vault/Leer", ["\\Noselect"]), box("Vault/Weg", ["\\NonExistent"]), box("Vault/Leer/Kind"), box("Vault/Ablage"), box("Vault/Ablage/2024"), box("Vault/Gesendet")],
      { ...folders, archive: "Vault/Ablage", sent: "Vault/Gesendet" },
    );
    expect(t.folders).toEqual(["Vault", "Vault/Leer/Kind"]);
  });
  it("folgt dem Trennzeichen des Servers", () => {
    expect(mirrorTree([box("Vault", [], "."), box("Vault.Neu", [], "."), box("Vault/Nein", [], ".")], folders).folders).toEqual(["Vault", "Vault.Neu"]);
  });
  it("bleibt bei der Wurzel, wenn der Server nichts darunter oder ein flaches Postfach meldet", () => {
    expect(mirrorTree([], folders)).toEqual({ root: "Vault", delimiter: null, folders: ["Vault"] });
    expect(mirrorTree([box("Vault", [], null), box("Vault/x", [], null)], folders).folders).toEqual(["Vault"]);
  });
});

describe("ownsSource", () => {
  const tree = { root: "Vault", delimiter: "/", folders: ["Vault"] };
  it("zaehlt die Wurzel und jeden Ordner darunter, auch einen inzwischen geloeschten", () => {
    expect(ownsSource(tree, "acc", "acc/Vault")).toBe(true);
    expect(ownsSource(tree, "acc", "acc/Vault/Geloescht")).toBe(true);
  });
  it("zaehlt weder Nachbarn noch ein anderes Konto noch Importe", () => {
    expect(ownsSource(tree, "acc", "acc/VaultAlt")).toBe(false);
    expect(ownsSource(tree, "acc", "acc2/Vault")).toBe(false);
    expect(ownsSource(tree, "acc", "import/Vault")).toBe(false);
    expect(ownsSource({ root: "Vault", delimiter: null, folders: ["Vault"] }, "acc", "acc/Vault/x")).toBe(false);
  });
});

describe("vaultFolderOf", () => {
  const tree = { root: "Vault", delimiter: ".", folders: ["Vault"] };
  const safe = (s: string): string => s.replace(/[\\/:]/g, "-");
  it("bildet den Pfad unter dem Zielordner nach, je Ebene ein Ordnername", () => {
    expect(vaultFolderOf("Mail", tree, "Vault", safe)).toBe("Mail");
    expect(vaultFolderOf("Mail", tree, "Vault.Projekt.Teil: 1", safe)).toBe("Mail/Projekt/Teil- 1");
    expect(vaultFolderOf("Mail", tree, "Vault.a/b", safe)).toBe("Mail/a-b");
  });
  it("bricht nie aus dem Zielordner aus", () => {
    expect(vaultFolderOf("Mail", { ...tree, delimiter: "/" }, "Vault/../..", (s) => s)).toBe("Mail/_/_");
    expect(vaultFolderOf("Mail", { ...tree, delimiter: "/" }, "Vault/ /x", (s) => s)).toBe("Mail/_/x");
  });
});

import { describe, it, expect } from "vitest";
import { defaultMailProfile, identityKeys, managedKeys, fmKeyFor, withConfiguredOnCreate } from "../../../src/core/mirror/profile";
describe("MailProfile", () => {
  it("Default-Profil hat Identitaetsfelder und Mapping", () => {
    const p = defaultMailProfile();
    expect(identityKeys(p)).toEqual(["mail_id", "mail_source", "mail_state", "mail_synced"]);
    expect(fmKeyFor(p, "from")).toBe("from");
    expect(managedKeys(p)).toContain("subject");
    expect(managedKeys(p)).not.toContain("type"); // onCreate ist nicht managed
  });
  it("null-Mapping schaltet ein Feld ab", () => {
    const p = { ...defaultMailProfile(), fields: { ...defaultMailProfile().fields, cc: null } };
    expect(fmKeyFor(p, "cc")).toBeNull();
    expect(managedKeys(p)).not.toContain("cc");
  });
});

describe("withConfiguredOnCreate", () => {
  const mit = (onCreate: Record<string, string | number | boolean | string[]>) => ({ ...defaultMailProfile(), onCreate });
  it("onCreate ohne leere Werte laesst das Profil unveraendert (identisches Objekt)", () => {
    const p = mit({ type: "mail", status: "open", prio: 3, privat: false });
    expect(withConfiguredOnCreate(p)).toBe(p);
  });
  // Fix-Runde 2, Punkt 6: der Tab legt eine neue Zeile mit Namen und leerem WERT an — ohne diesen Filter bekaeme jede neu
  // angelegte Mail-Notiz ab dem Benennen ein leeres Frontmatter-Feld.
  it("ein Eintrag mit leerem Wert schlaegt NICHT ins Frontmatter durch, andere bleiben", () => {
    const p = withConfiguredOnCreate(mit({ type: "mail", field: "", status: "open" }));
    expect(p.onCreate).toEqual({ type: "mail", status: "open" });
  });
  it("veraendert das gespeicherte Profil nicht", () => {
    const p = mit({ type: "mail", field: "" });
    withConfiguredOnCreate(p);
    expect(p.onCreate).toEqual({ type: "mail", field: "" });
  });
});

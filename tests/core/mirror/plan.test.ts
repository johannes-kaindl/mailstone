import { describe, it, expect } from "vitest";
import { planMailNote } from "../../../src/core/mirror/plan";
import { defaultMailProfile, withConfiguredOnCreate, withOwnAddresses, type MailProfile } from "../../../src/core/mirror/profile";
import { parseEml } from "../../../src/core/mime/parse";
import { loadFixture } from "../../helpers/fixtures";
import { originalFactsOf } from "../../../src/core/transform/original-facts";

const common = async () => {
  const eml = loadFixture("utf8-plain");
  return { mail: await parseEml(eml), eml, profile: defaultMailProfile(), source: "privat/Vault", syncedAt: new Date(0), takenPaths: new Set<string>(), allowUpdate: true };
};

describe("planMailNote — Anhaenge (A6, W37)", () => {
  const mixed = async () => {
    const eml = loadFixture("multipart-mixed-attachments");
    return { mail: await parseEml(eml), eml, profile: defaultMailProfile(), source: "privat/Vault", syncedAt: new Date(0), takenPaths: new Set<string>(), allowUpdate: false, existing: null };
  };
  it("legt die Anhaenge als zusaetzliche Dateien in den Plan und verlinkt sie im freien Bereich vor der Zone", async () => {
    const c = await mixed();
    const targets = new Map(c.mail.attachments.filter((a) => !a.inline).map((a) => [a.key, { path: `Anhaenge/${a.name}`, write: true }]));
    expect(targets.size).toBe(2);
    const p = planMailNote({ ...c, attachmentTargets: targets });
    if (p.kind !== "create") throw new Error("create erwartet");
    expect(p.attachments?.map((a) => a.path).sort()).toEqual(["Anhaenge/bericht.pdf", "Anhaenge/notiz.txt"]);
    const bericht = p.attachments!.find((a) => a.path === "Anhaenge/bericht.pdf")!;
    expect(bericht.data.byteLength).toBeGreaterThan(0);
    const i = p.content.indexOf("%% mailstone:begin %%");
    expect(p.content.indexOf("![[Anhaenge/bericht.pdf]]")).toBeGreaterThan(0);
    expect(p.content.indexOf("![[Anhaenge/bericht.pdf]]")).toBeLessThan(i);
    expect(p.content.indexOf("[[Anhaenge/notiz.txt]]")).toBeLessThan(i);
    expect(p.content).not.toContain("![[Anhaenge/notiz.txt]]");
  });
  it("eine byte-gleich vorhandene Datei (write: false) wird verlinkt, aber nicht noch einmal geschrieben", async () => {
    const c = await mixed();
    const [a, b] = c.mail.attachments.filter((x) => !x.inline);
    const p = planMailNote({ ...c, attachmentTargets: new Map([[a!.key, { path: "Alt/bericht.pdf", write: false }], [b!.key, { path: "Anhaenge/notiz.txt", write: true }]]) });
    if (p.kind !== "create") throw new Error("create erwartet");
    expect(p.attachments?.map((x) => x.path)).toEqual(["Anhaenge/notiz.txt"]);
    expect(p.content).toContain("![[Alt/bericht.pdf]]");
  });
  it("ohne Ziele bleibt der Plan wie bisher: kein attachments-Feld, kein Link", async () => {
    const c = await mixed();
    const p = planMailNote({ ...c });
    if (p.kind !== "create") throw new Error("create erwartet");
    expect(p.attachments).toBeUndefined();
    expect(p.content).not.toContain("[[Anhaenge");
  });
  it("die Zonen-Pruefsumme haengt nicht an den Links (sie stehen ausserhalb der Zone)", async () => {
    const c = await mixed();
    const targets = new Map(c.mail.attachments.filter((a) => !a.inline).map((a) => [a.key, { path: `Anhaenge/${a.name}`, write: true }]));
    const mit = planMailNote({ ...c, attachmentTargets: targets });
    const ohne = planMailNote({ ...c });
    if (mit.kind !== "create" || ohne.kind !== "create") throw new Error("create erwartet");
    expect(mit.zoneHash).toBe(ohne.zoneHash);
  });
});

describe("planMailNote", () => {
  it("create: Pfade, Inhalt mit Fences, eml-Bytes", async () => {
    const c = await common();
    const p = planMailNote({ ...c, existing: null });
    expect(p.kind).toBe("create");
    if (p.kind !== "create") return;
    expect(p.path).toBe("Mail/2026/2026-08-19-1432-hallo-welt.md");
    expect(p.emlPath).toBe("Mail/2026/_eml/2026-08-19-1432-hallo-welt.eml");
    expect(p.content).toContain("mail_id: utf8-plain-001@mail.example.org");
    expect(p.content).toContain("%% mailstone:begin %%\n## Nachricht");
    // Treueflaeche: die .eml geht byte-identisch durch den Plan (Spec § 2.2)
    expect(p.eml).toEqual(c.eml);
  });
  it("create: richtung steht in der neuen Notiz — eingehend ohne, ausgehend mit der Absenderadresse unter den eigenen", async () => {
    const c = await common();
    const ein = planMailNote({ ...c, existing: null });
    expect(ein.kind === "create" && ein.content).toContain("richtung: eingehend");
    const aus = planMailNote({ ...c, profile: withOwnAddresses(c.profile, ["erika@example.org"]), existing: null });
    expect(aus.kind === "create" && aus.content).toContain("richtung: ausgehend");
  });
  it("create: Kollision → -2", async () => {
    const c = await common();
    c.takenPaths.add("Mail/2026/2026-08-19-1432-hallo-welt.md");
    const p = planMailNote({ ...c, existing: null });
    expect(p.kind === "create" && p.path).toBe("Mail/2026/2026-08-19-1432-hallo-welt-2.md");
    expect(p.kind === "create" && p.emlPath).toBe("Mail/2026/_eml/2026-08-19-1432-hallo-welt-2.eml");
  });
  it("create: belegter .eml-Pfad zaehlt als Kollision (beide Pfade ruecken gemeinsam)", async () => {
    const c = await common();
    c.takenPaths.add("Mail/2026/_eml/2026-08-19-1432-hallo-welt.eml");
    const p = planMailNote({ ...c, existing: null });
    expect(p.kind === "create" && p.path).toBe("Mail/2026/2026-08-19-1432-hallo-welt-2.md");
    expect(p.kind === "create" && p.emlPath).toBe("Mail/2026/_eml/2026-08-19-1432-hallo-welt-2.eml");
  });
  describe("saveEml: false (A6)", () => {
    it("create: emlPath ist null, die Notiz entsteht wie bisher", async () => {
      const c = await common();
      const p = planMailNote({ ...c, profile: { ...c.profile, saveEml: false }, existing: null });
      expect(p.kind).toBe("create");
      if (p.kind !== "create") return;
      expect(p.emlPath).toBeNull();
      expect(p.path).toBe("Mail/2026/2026-08-19-1432-hallo-welt.md");
      expect(p.content).toContain("mail_id: utf8-plain-001@mail.example.org");
    });
    it("create: der .eml-Pfad zaehlt bei der Kollisionspruefung weiter (verwaiste Datei)", async () => {
      const c = await common();
      c.takenPaths.add("Mail/2026/_eml/2026-08-19-1432-hallo-welt.eml");
      const p = planMailNote({ ...c, profile: { ...c.profile, saveEml: false }, existing: null });
      expect(p.kind === "create" && p.path).toBe("Mail/2026/2026-08-19-1432-hallo-welt-2.md");
      expect(p.kind === "create" && p.emlPath).toBeNull();
    });
    it("create: eine Mail ohne Message-ID (noid-) behaelt die .eml, auf dem Server ist sie nicht auffindbar", async () => {
      const c = await common();
      const mail = { ...c.mail, id: "noid-0123456789abcdef0123456789abcdef" };
      const p = planMailNote({ ...c, mail, profile: { ...c.profile, saveEml: false }, existing: null });
      expect(p.kind === "create" && p.emlPath).toBe("Mail/2026/_eml/2026-08-19-1432-hallo-welt.eml");
    });
    it("pseudonymize != off: keine .eml, auch bei saveEml: true und auch ohne Message-ID (A5: ein Original ist Klartext)", async () => {
      const c = await common();
      for (const mode of ["if-available", "required"] as const) {
        const profile = { ...c.profile, saveEml: true, pseudonymize: mode };
        const normal = planMailNote({ ...c, profile, existing: null });
        expect(normal.kind === "create" && normal.emlPath, mode).toBeNull();
        const noid = planMailNote({ ...c, mail: { ...c.mail, id: "noid-0123456789abcdef0123456789abcdef" }, profile, existing: null });
        expect(noid.kind === "create" && noid.emlPath, `${mode} noid`).toBeNull();
      }
    });
    it("pseudonymize off: saveEml entscheidet wie bisher", async () => {
      const c = await common();
      const p = planMailNote({ ...c, profile: { ...c.profile, saveEml: true, pseudonymize: "off" }, existing: null });
      expect(p.kind === "create" && p.emlPath).not.toBeNull();
    });
    it("Standard und Profil ohne das Feld: .eml wird gespeichert", async () => {
      expect(defaultMailProfile().saveEml).toBe(true);
    });
  });
  it("update: bestehende Notiz mit bekanntem Hash → update/skip unchanged", async () => {
    const c = await common();
    const first = planMailNote({ ...c, existing: null });
    if (first.kind !== "create") throw new Error("expected create");
    const second = planMailNote({ ...c, existing: { path: first.path, content: first.content, zoneHash: first.zoneHash } });
    expect(second.kind).toBe("skip");
    expect(second.kind === "skip" && second.reason).toBe("unchanged");
  });
  it("spaeterer Lauf: nur mail_synced unterscheidet sich → skip unchanged (kein Schreibvorgang)", async () => {
    const c = await common();
    const first = planMailNote({ ...c, existing: null });
    if (first.kind !== "create") throw new Error("expected create");
    const second = planMailNote({ ...c, syncedAt: new Date("2026-08-23T13:00:00Z"), existing: { path: first.path, content: first.content, zoneHash: first.zoneHash } });
    expect(second.kind === "skip" && second.reason).toBe("unchanged");
  });
  it("allowUpdate false: bestehende Notiz wird nie neu gerendert (Merge-Regel 5)", async () => {
    const c = await common();
    const first = planMailNote({ ...c, existing: null });
    if (first.kind !== "create") throw new Error("expected create");
    const veraendert = first.content.replace("title: ", "title: Alt ");
    const mitUpdate = planMailNote({ ...c, existing: { path: first.path, content: veraendert, zoneHash: first.zoneHash } });
    expect(mitUpdate.kind).toBe("update");
    const ohneUpdate = planMailNote({ ...c, allowUpdate: false, existing: { path: first.path, content: veraendert, zoneHash: first.zoneHash } });
    expect(ohneUpdate.kind === "skip" && ohneUpdate.reason).toBe("unchanged");
  });
  it("skip zone-edited, wenn Hash abweicht", async () => {
    const c = await common();
    const first = planMailNote({ ...c, existing: null });
    if (first.kind !== "create") throw new Error("expected create");
    const edited = first.content.replace("## Nachricht", "## Nachricht (editiert)");
    const p = planMailNote({ ...c, existing: { path: first.path, content: edited, zoneHash: first.zoneHash } });
    expect(p.kind === "skip" && p.reason).toBe("zone-edited");
  });
});

// Notiz-Ueberschriften in der Sprache der Oberflaeche (Entscheidung 2026-10-13): NEUE Notizen tragen sie in
// `profile.noteHeadings`, BESTEHENDE behalten die Ueberschrift, die in ihrer Zone steht — der Merge schreibt
// Bestand nie um (Hash der Zone aendert sich sonst bei jedem Sprachwechsel).
describe("planMailNote — Notiz-Ueberschriften nach Oberflaechensprache", () => {
  const en = { notes: "Notes", message: "Message" };
  it("create mit englischen Ueberschriften", async () => {
    const c = await common();
    const p = planMailNote({ ...c, profile: { ...c.profile, noteHeadings: en }, existing: null });
    if (p.kind !== "create") throw new Error("expected create");
    expect(p.content).toContain("\n## Notes\n\n%% mailstone:begin %%\n## Message\n");
    expect(p.content).not.toContain("## Nachricht");
  });
  it("ohne noteHeadings bleibt es bei Notizen/Nachricht (bisheriges Verhalten)", async () => {
    const c = await common();
    const p = planMailNote({ ...c, existing: null });
    if (p.kind !== "create") throw new Error("expected create");
    expect(p.content).toContain("## Notizen\n\n%% mailstone:begin %%\n## Nachricht\n");
  });
  it("Bestand: eine deutsche Notiz bleibt deutsch und wird bei englischer Oberflaeche nicht umgeschrieben", async () => {
    const c = await common();
    const first = planMailNote({ ...c, existing: null });
    if (first.kind !== "create") throw new Error("expected create");
    const enProfile = { ...c.profile, noteHeadings: en };
    const same = planMailNote({ ...c, profile: enProfile, syncedAt: new Date("2026-08-23T13:00:00Z"), existing: { path: first.path, content: first.content, zoneHash: first.zoneHash } });
    expect(same.kind === "skip" && same.reason).toBe("unchanged");
    const veraendert = first.content.replace("title: ", "title: Alt ");
    const upd = planMailNote({ ...c, profile: enProfile, existing: { path: first.path, content: veraendert, zoneHash: first.zoneHash } });
    if (upd.kind !== "update") throw new Error(upd.kind);
    expect(upd.content).toContain("## Nachricht");
    expect(upd.content).toContain("## Notizen");
    expect(upd.content).not.toContain("## Message");
  });
  it("Bestand: eine englische Notiz bleibt bei deutscher Oberflaeche englisch", async () => {
    const c = await common();
    const first = planMailNote({ ...c, profile: { ...c.profile, noteHeadings: en }, existing: null });
    if (first.kind !== "create") throw new Error("expected create");
    const same = planMailNote({ ...c, syncedAt: new Date("2026-08-23T13:00:00Z"), existing: { path: first.path, content: first.content, zoneHash: first.zoneHash } });
    expect(same.kind === "skip" && same.reason).toBe("unchanged");
  });
});

// M5 Task 7: die Zusatzfelder fuer neue Mail-Notizen sind eine Anschlussstelle fuer den Weg OHNE TaskNotes (Design § 5); seit
// Welle 39 stehen sie in profile.onCreate (vorher taskPreset, beim Laden migriert) und laufen ueber withConfiguredOnCreate()
// wie im Schreibprofil von main.ts. onCreate wirkt laut plan.ts NUR im create-Zweig (newNote()), nie im Merge-Zweig einer
// bestehenden Notiz — das ist bereits die Zusage "nur beim ersten Anlegen", hier end-to-end nachgemessen.
const zusatz = (profile: MailProfile, felder: Record<string, string>): MailProfile => withConfiguredOnCreate({ ...profile, onCreate: { ...profile.onCreate, ...felder } });
describe("Zusatzfelder in onCreate", () => {
  it("schreibt die Preset-Felder beim ERSTEN Anlegen ins Frontmatter", async () => {
    const base = await common();
    const c = { ...base, profile: zusatz(base.profile, { status: "open" }) };
    const p = planMailNote({ ...c, existing: null });
    expect(p.kind === "create" && p.content).toContain("status: open");
  });
  it("fasst sie bei einem spaeteren Lauf nicht wieder an", async () => {
    const base = await common();
    const c = { ...base, profile: zusatz(base.profile, { status: "open" }) };
    const first = planMailNote({ ...c, existing: null });
    if (first.kind !== "create") throw new Error("expected create");
    // Nichts an der Notiz geaendert, aber ein spaeterer Lauf (anderes syncedAt) —
    // der onCreate-Pfad darf hier gar nicht mehr laufen.
    const second = planMailNote({ ...c, syncedAt: new Date("2026-08-23T13:00:00Z"), existing: { path: first.path, content: first.content, zoneHash: first.zoneHash } });
    expect(second.kind === "skip" && second.reason).toBe("unchanged");
  });
  it("ueberschreibt einen vom Nutzer geaenderten Wert nicht", async () => {
    const base = await common();
    const c = { ...base, profile: zusatz(base.profile, { status: "open" }) };
    const first = planMailNote({ ...c, existing: null });
    if (first.kind !== "create") throw new Error("expected create");
    const userEdited = first.content.replace("status: open", "status: done");
    const p = planMailNote({ ...c, existing: { path: first.path, content: userEdited, zoneHash: first.zoneHash } });
    // "status" ist kein managed key des Profils, ein Re-Merge liesse ihn also ohnehin stehen —
    // die eigentliche Zusage ist: kein Schreibvorgang kommt hier ueberhaupt an.
    expect(p.kind === "skip" && p.reason).toBe("unchanged");
  });
  it("tut ohne Zusatzfeld gar nichts", async () => {
    const base = await common();
    // Fix-Runde 1, Minor 3: echt durch die Funktion gefuehrt, wie die drei Tests darueber.
    const c = { ...base, profile: zusatz(base.profile, {}) };
    const p = planMailNote({ ...c, existing: null });
    expect(p.kind === "create" && p.content).not.toContain("status:");
  });
  // Fix-Runde 1, Minor 4: die Kollision aus dem Kommentar an withConfiguredOnCreate() — ein
  // Zusatzfeld, das einen VERWALTETEN key trifft (hier "mail_id"), darf diesen nicht
  // ueberschreiben. Das entscheidet newNote()s {...onCreate, ...derived} (merge.ts) — ungetestet waere eine gedrehte Spread-Reihenfolge dort ein
  // stiller Datenschaden an genau diesem Feld, ohne dass irgendein Test rot wuerde.
  it("Preset gegen ein verwaltetes Feld: das verwaltete Feld gewinnt", async () => {
    const base = await common();
    const c = { ...base, profile: zusatz(base.profile, { mail_id: "evil-override" }) };
    const p = planMailNote({ ...c, existing: null });
    expect(p.kind === "create" && p.content).toContain("mail_id: utf8-plain-001@mail.example.org");
    expect(p.kind === "create" && p.content).not.toContain("evil-override");
  });
});

describe("planMailNote — Werte aus dem Original (facts, A5 Schritt 1)", () => {
  it("facts.direction geht dem Absender der Mail vor, in neuer Notiz und im Re-Render", async () => {
    const c = await common();
    const platz = { ...c.mail, from: { name: "Person_k3x9m2ab7q", address: "Person_k3x9m2ab7q_Mail" } };
    const profile = withOwnAddresses(c.profile, ["erika@example.org"]);
    const ohne = planMailNote({ ...c, mail: platz, profile, existing: null });
    expect(ohne.kind === "create" && ohne.content).toContain("richtung: eingehend");
    const facts = { direction: "ausgehend" as const, threadToken: null };
    const mit = planMailNote({ ...c, mail: platz, profile, facts, existing: null });
    expect(mit.kind === "create" && mit.content).toContain("richtung: ausgehend");
    if (ohne.kind !== "create") return;
    const upd = planMailNote({ ...c, mail: platz, profile, facts, existing: { path: ohne.path, content: ohne.content, zoneHash: ohne.zoneHash } });
    expect(upd.kind === "update" && upd.content).toContain("richtung: ausgehend");
  });
  it("Charakterisierung: facts, die dem Original entsprechen, aendern nichts (byte-gleich)", async () => {
    const c = await common();
    const profile = withOwnAddresses(c.profile, ["erika@example.org"]);
    const a = planMailNote({ ...c, profile, existing: null });
    const b = planMailNote({ ...c, profile, facts: originalFactsOf(c.mail, profile), existing: null });
    expect(b).toEqual(a);
  });
});

import { describe, it, expect } from "vitest";
import { keywordNamesOf, markerPatch, markersFrom, DEFAULT_KEYWORD_NAMES } from "../../../src/core/mirror/markers";

describe("markersFrom", () => {
  it("liest Stern, beantwortet und Schlagwoerter, Gross-/Kleinschreibung egal", () => {
    expect(markersFrom(["\\Seen", "\\FLAGGED", "\\Answered", "$Label1", "$Forwarded", "NonJunk", "Projekt-X"], DEFAULT_KEYWORD_NAMES))
      .toEqual({ flagged: true, answered: true, keywords: ["Forwarded", "Important", "Projekt-X"] });
  });
  it("vereint doppelte Namen und kennt keine Prototyp-Schluessel", () => {
    expect(markersFrom(["a", "a", "constructor", "\\Draft"], {}).keywords).toEqual(["a", "constructor"]);
  });
});

describe("keywordNamesOf", () => {
  it("ueberschreibt Voreinstellungen je Zeile, leerer Name blendet aus", () => {
    const names = keywordNamesOf("$label1 = Wichtig\nohne Trenner\n= leer\nProjekt-X =\n");
    expect(names["$label1"]).toBe("Wichtig");
    expect(names["projekt-x"]).toBe("");
    expect(names["$label2"]).toBe("Work");
    expect(Object.keys(names)).toHaveLength(Object.keys(DEFAULT_KEYWORD_NAMES).length + 1);
  });
});

describe("markerPatch", () => {
  const off = { pseudonymize: "off" as const };
  const nichts = { flagged: false, answered: false, keywords: [] };
  const leer = { flagged: undefined, answered: undefined, keywords: undefined };
  it("legt ohne Markierung kein Feld an", () => {
    expect(markerPatch(off, nichts, null)).toEqual({});
    expect(markerPatch(off, nichts, leer)).toEqual({});
  });
  it("schreibt Gesetztes und nimmt Entferntes zurueck", () => {
    expect(markerPatch(off, { flagged: true, answered: false, keywords: ["A"] }, null)).toEqual({ mail_flagged: true, mail_keywords: ["A"] });
    expect(markerPatch(off, nichts, { flagged: true, answered: undefined, keywords: ["A"] })).toEqual({ mail_flagged: false, mail_keywords: [] });
  });
  it("ist still, wenn die Notiz schon stimmt", () => {
    expect(markerPatch(off, { flagged: true, answered: false, keywords: ["A", "B"] }, { flagged: true, answered: false, keywords: ["A", "B"] })).toEqual({});
  });
  it("laesst bei Pseudonymisierung die Schlagwoerter weg", () => {
    expect(markerPatch({ pseudonymize: "required" }, { flagged: true, answered: false, keywords: ["Erika"] }, null)).toEqual({ mail_flagged: true });
  });
});

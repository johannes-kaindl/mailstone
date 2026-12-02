import { describe, it, expect } from "vitest";
import { decodeMailbox, encodeMailbox, quoteArg, assertNoCrlf, buildUidSet, chunk, isSearchableValue } from "../../../src/core/imap/commands";

describe("encodeMailbox (modified UTF-7)", () => {
  it("laesst reines ASCII unveraendert", () => {
    expect(encodeMailbox("Vault")).toBe("Vault");
    expect(encodeMailbox("INBOX/Sub")).toBe("INBOX/Sub");
  });
  it("kodiert Umlaute nach RFC 3501 § 5.1.3", () => {
    expect(encodeMailbox("Entwürfe")).toBe("Entw&APw-rfe");
    expect(encodeMailbox("Gelöschte Objekte")).toBe("Gel&APY-schte Objekte");
  });
  it("kodiert das Und-Zeichen als &-", () => {
    expect(encodeMailbox("R&D")).toBe("R&-D");
  });
});

describe("decodeMailbox (modified UTF-7, Rueckrichtung)", () => {
  it("liest, was encodeMailbox schreibt (Umlaut, Leerzeichen, &, Zeichen ausserhalb der BMP, Trennzeichen)", () => {
    for (const name of ["Vault", "Vault/Entwürfe", "Gelöschte Objekte", "R&D", "Post 😀", "A.B/Ärger & Ω"]) {
      expect(decodeMailbox(encodeMailbox(name))).toBe(name);
    }
  });
  it("kennt die Beispiele aus RFC 3501", () => {
    expect(decodeMailbox("Entw&APw-rfe")).toBe("Entwürfe");
    expect(decodeMailbox("~peter/mail/&U,BTFw-/&ZeVnLIqe-")).toBe("~peter/mail/台北/日本語");
  });
  it("laesst unlesbare Folgen unveraendert, statt zu werfen", () => {
    expect(decodeMailbox("a&!!-b")).toBe("a&!!-b");
    expect(decodeMailbox("offen &APw")).toBe("offen &APw");
    expect(decodeMailbox("&AA-")).toBe("&AA-");
    expect(decodeMailbox("&AEEA-")).toBe("&AEEA-"); // drei Bytes: keine ganze Zahl von UTF-16-Einheiten
  });
});

describe("quoteArg / assertNoCrlf", () => {
  it("umschliesst mit Anfuehrungszeichen und escaped Sonderzeichen", () => {
    expect(quoteArg('a"b\\c')).toBe('"a\\"b\\\\c"');
  });
  it("assertNoCrlf wirft bei CR oder LF", () => {
    expect(() => assertNoCrlf("Vault\r\nX LOGOUT", "Ordner")).toThrow(/Ordner/);
    expect(() => assertNoCrlf("Vault", "Ordner")).not.toThrow();
  });
});

describe("buildUidSet / chunk", () => {
  it("fasst zusammenhaengende UIDs zu Bereichen", () => {
    expect(buildUidSet([1, 2, 3, 7, 9, 10])).toBe("1:3,7,9:10");
    expect(buildUidSet([5])).toBe("5");
    expect(buildUidSet([])).toBe("");
  });
  it("chunk teilt in Bloecke", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
  });
});

// M3-Nachlese: `buildUidSet` dedupliziert nicht. `[1,1,2,3]` ergab "1,1:3" — semantisch dasselbe
// wie "1:3", aber laenger und irritierend im Log. Doppelte UIDs entstehen nicht im Normalfall,
// wohl aber, wenn eine Aufrufstelle zwei Quellen zusammenwirft.
describe("buildUidSet — Duplikate", () => {
  it("fasst doppelte UIDs zu einem Bereich zusammen", () => {
    expect(buildUidSet([1, 1, 2, 3])).toBe("1:3");
  });

  it("wirft Duplikate auch bei Einzelwerten weg", () => {
    expect(buildUidSet([5, 5, 5])).toBe("5");
    expect(buildUidSet([9, 3, 9, 3])).toBe("3,9");
  });
});

describe("isSearchableValue", () => {
  it("erlaubt druckbares ASCII ohne Leerzeichen, auch Anfuehrungszeichen und Backslash (die quoteArg maskiert)", () => {
    expect(isSearchableValue("abc.123@example.net")).toBe(true);
    expect(isSearchableValue('a"b\\c@x')).toBe(true);
  });
  it("lehnt leer, CR, LF, Leerzeichen, Steuerzeichen und Nicht-ASCII ab", () => {
    for (const v of ["", "a\rb", "a\nb", "a b", "a\u0000b", "a\u007fb", "ä@x", "a@\u{1F680}"]) expect(isSearchableValue(v), JSON.stringify(v)).toBe(false);
  });
});

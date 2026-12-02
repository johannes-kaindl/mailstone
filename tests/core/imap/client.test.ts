import { describe, it, expect } from "vitest";
import { FakeSocketTransport, type DialogStep } from "../../helpers/fake-socket";
import { testTimers } from "../../helpers/timers";
import { imapConnect, imapConnectWritable } from "../../../src/core/imap/client";
import { MAX_UNTAGGED_PER_COMMAND } from "../../../src/core/imap/types";

const base = { host: "imap.example.net", port: 993, tls: "implicit" as const, username: "u@example.net", password: "geheim", timers: testTimers };

const greetingAndAuth: DialogStep[] = [
  { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR UIDPLUS MOVE", "a001 OK done"] },
  { expect: /^a002 AUTHENTICATE PLAIN /, send: ["a002 OK authenticated"] },
];

describe("imapConnect", () => {
  it("verbindet, liest Capabilities und authentifiziert mit AUTH=PLAIN", async () => {
    const fake = new FakeSocketTransport(["* OK [CAPABILITY IMAP4rev1] server ready"], greetingAndAuth);
    const r = await imapConnect(fake, base);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.session.capabilities).toContain("UIDPLUS");
    expect(fake.written.some((l) => l.includes("geheim"))).toBe(false);
  });

  it("maskiert die Auth-Zeile im Log", async () => {
    const lines: string[] = [];
    const fake = new FakeSocketTransport(["* OK ready"], greetingAndAuth);
    await imapConnect(fake, { ...base, log: (l) => lines.push(l) });
    expect(lines.some((l) => l.includes("geheim"))).toBe(false);
    expect(lines.some((l) => /AUTHENTICATE PLAIN \*{4}/.test(l))).toBe(true);
  });

  it("liefert code 'auth' bei abgelehnter Anmeldung", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR", "a001 OK done"] },
      { expect: /^a002 AUTHENTICATE PLAIN /, send: ["a002 NO [AUTHENTICATIONFAILED] Invalid credentials"] },
    ]);
    const r = await imapConnect(fake, base);
    expect(r).toMatchObject({ ok: false, code: "auth" });
  });

  it("faellt auf LOGIN zurueck, wenn der Server AUTH=PLAIN nicht anbietet", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1", "a001 OK done"] },
      { expect: /^a002 LOGIN /, send: ["a002 OK logged in"] },
    ]);
    const r = await imapConnect(fake, base);
    expect(r.ok).toBe(true);
    // Die Aussage ist der Verzicht auf AUTHENTICATE — dass LOGIN gesendet wurde, erzwingt schon
    // der Dialog-Step oben, eine Assertion darauf koennte gar nicht fehlschlagen.
    expect(fake.written.some((l) => l.includes("AUTHENTICATE"))).toBe(false);
  });

  // Die Initial-Response-Form von AUTHENTICATE ist RFC 4959 und braucht SASL-IR. Ein Server, der
  // nur AUTH=PLAIN ankuendigt, antwortet darauf BAD — der Client meldete "auth" und der Nutzer
  // haette sein Passwort ewig neu eingegeben, ohne je hineinzukommen.
  it("nimmt LOGIN, wenn der Server AUTH=PLAIN ohne SASL-IR ankuendigt", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 AUTH=PLAIN UIDPLUS", "a001 OK done"] },
      { expect: /^a002 LOGIN /, send: ["a002 OK logged in"] },
    ]);
    const r = await imapConnect(fake, base);
    expect(r.ok).toBe(true);
    // Die Aussage ist der Verzicht auf AUTHENTICATE — dass LOGIN gesendet wurde, erzwingt schon
    // der Dialog-Step oben, eine Assertion darauf koennte gar nicht fehlschlagen.
    expect(fake.written.some((l) => l.includes("AUTHENTICATE"))).toBe(false);
    expect(fake.written.some((l) => l.includes("AUTHENTICATE"))).toBe(false);
  });

  it("weist LOGINDISABLED auch mit AUTH=PLAIN ab, solange SASL-IR fehlt (kein nutzbares Verfahren)", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 LOGINDISABLED AUTH=PLAIN", "a001 OK done"] },
    ]);
    expect(await imapConnect(fake, base)).toMatchObject({ ok: false, code: "tls-required" });
    expect(fake.written.some((l) => /^a\d+ (AUTHENTICATE|LOGIN)/.test(l))).toBe(false);
  });

  it("weist LOGINDISABLED ohne Verbindungsaufbau zum Postfach ab", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 LOGINDISABLED", "a001 OK done"] },
    ]);
    expect(await imapConnect(fake, base)).toMatchObject({ ok: false, code: "tls-required" });
  });

  it("verweigert Authentifizierung ohne TLS, wenn allowInsecureAuth nicht gesetzt ist", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 AUTH=PLAIN", "a001 OK done"] },
    ]);
    const r = await imapConnect(fake, { ...base, tls: "none" });
    expect(r).toMatchObject({ ok: false, code: "tls-required" });
    expect(fake.written.some((l) => /^a\d+ (AUTHENTICATE|LOGIN)/.test(l))).toBe(false);
  });

  it("erlaubt Klartext-Authentifizierung mit allowInsecureAuth (lokaler Fake-Server)", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], greetingAndAuth);
    const r = await imapConnect(fake, { ...base, tls: "none", allowInsecureAuth: true });
    expect(r.ok).toBe(true);
  });

  it("nimmt Capabilities aus dem Response-Code der Auth-Antwort dazu", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR", "a001 OK done"] },
      { expect: /^a002 AUTHENTICATE PLAIN /, send: ["a002 OK [CAPABILITY IMAP4rev1 MOVE UIDPLUS] authenticated"] },
    ]);
    const r = await imapConnect(fake, base);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    expect(r.session.capabilities).toContain("MOVE");
    expect(r.session.capabilities).toContain("UIDPLUS");
    expect(r.session.capabilities).toContain("AUTH=PLAIN");
  });

  it("nimmt Capabilities aus einer untagged Zeile nach der Anmeldung dazu", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR", "a001 OK done"] },
      { expect: /^a002 AUTHENTICATE PLAIN /, send: ["* CAPABILITY IMAP4rev1 MOVE", "a002 OK authenticated"] },
    ]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    expect(r.session.capabilities).toContain("MOVE");
  });

  it("fuehrt keine Capability doppelt", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR MOVE", "a001 OK done"] },
      { expect: /^a002 AUTHENTICATE PLAIN /, send: ["a002 OK [CAPABILITY IMAP4rev1 MOVE] authenticated"] },
    ]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    expect(r.session.capabilities.filter((c) => c === "MOVE")).toHaveLength(1);
  });
});

describe("ImapReadSession", () => {
  async function session(steps: DialogStep[]) {
    const fake = new FakeSocketTransport(["* OK ready"], [...greetingAndAuth, ...steps]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error(`connect fehlgeschlagen: ${r.detail}`);
    return { fake, s: r.session };
  }

  it("examine liefert UIDVALIDITY und EXISTS und benutzt EXAMINE, nie SELECT", async () => {
    const { fake, s } = await session([
      { expect: /^a003 EXAMINE /, send: ["* 12 EXISTS", "* OK [UIDVALIDITY 3857529045] UIDs valid", "a003 OK [READ-ONLY] EXAMINE completed"] },
    ]);
    expect(await s.examine("Vault")).toEqual({ ok: true, uidValidity: 3857529045, exists: 12 });
    expect(fake.written.some((l) => /\bSELECT\b/.test(l))).toBe(false);
  });

  it("examine meldet folder-missing bei NO", async () => {
    const { s } = await session([{ expect: /^a003 EXAMINE /, send: ["a003 NO Mailbox doesn't exist: Vault"] }]);
    expect(await s.examine("Vault")).toMatchObject({ ok: false, code: "folder-missing" });
  });

  it("examine kodiert Umlaute im Ordnernamen", async () => {
    const { fake, s } = await session([{ expect: /^a003 EXAMINE /, send: ["* 0 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] }]);
    await s.examine("Entwürfe");
    expect(fake.written).toContain('a003 EXAMINE "Entw&APw-rfe"');
  });

  it("uidSearchAll liest die UID-Liste", async () => {
    const { s } = await session([
      { expect: /^a003 EXAMINE /, send: ["* 3 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] },
      { expect: /^a004 UID SEARCH ALL$/, send: ["* SEARCH 4 8 15", "a004 OK done"] },
    ]);
    await s.examine("Vault");
    expect(await s.uidSearchAll()).toEqual([4, 8, 15]);
  });

  describe("uidSearchHeader", () => {
    it("sendet UID SEARCH HEADER mit dem Wert als quoted string und liest die UIDs", async () => {
      const { fake, s } = await session([
        { expect: /^a003 EXAMINE /, send: ["* 3 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] },
        { expect: /^a004 UID SEARCH HEADER Message-ID "abc@example\.net"$/, send: ["* SEARCH 4 15", "a004 OK done"] },
      ]);
      await s.examine("Vault");
      expect(await s.uidSearchHeader("Message-ID", "abc@example.net")).toEqual([4, 15]);
      expect(fake.written).toContain('a004 UID SEARCH HEADER Message-ID "abc@example.net"');
    });

    it("maskiert Backslash und Anfuehrungszeichen im Wert", async () => {
      const { fake, s } = await session([
        { expect: /^a003 EXAMINE /, send: ["* 0 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] },
        { expect: /^a004 UID SEARCH HEADER /, send: ["* SEARCH", "a004 OK done"] },
      ]);
      await s.examine("Vault");
      await s.uidSearchHeader("Message-ID", 'a"b\\c@x');
      expect(fake.written).toContain('a004 UID SEARCH HEADER Message-ID "a\\"b\\\\c@x"');
    });

    it.each([["CR", "a\rb@x"], ["LF", "a\nb@x"], ["Nicht-ASCII", "ä@x"], ["leer", ""], ["Leerzeichen", "a b@x"]])(
      "sendet bei %s im Wert gar kein Kommando und liefert []",
      async (_name, wert) => {
        const { fake, s } = await session([{ expect: /^a003 EXAMINE /, send: ["* 0 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] }]);
        await s.examine("Vault");
        const vorher = fake.written.length;
        expect(await s.uidSearchHeader("Message-ID", wert)).toEqual([]);
        expect(fake.written).toHaveLength(vorher);
      },
    );

    it("sendet bei einem Feldnamen mit Sonderzeichen kein Kommando", async () => {
      const { fake, s } = await session([{ expect: /^a003 EXAMINE /, send: ["* 0 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] }]);
      await s.examine("Vault");
      const vorher = fake.written.length;
      expect(await s.uidSearchHeader("Message-ID ALL", "a@x")).toEqual([]);
      expect(fake.written).toHaveLength(vorher);
    });

    it("wirft bei abgelehntem SEARCH wie uidSearchAll", async () => {
      const { s } = await session([
        { expect: /^a003 EXAMINE /, send: ["* 0 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] },
        { expect: /^a004 UID SEARCH HEADER /, send: ["a004 BAD nope"] },
      ]);
      await s.examine("Vault");
      await expect(s.uidSearchHeader("Message-ID", "a@x")).rejects.toThrow(/SEARCH/);
    });
  });

  describe("uidSearchSince (A1)", () => {
    const examine: DialogStep = { expect: /^a003 EXAMINE /, send: ["* 0 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] };

    it("sendet UID SEARCH SINCE im Datumsformat dd-Mon-yyyy (RFC 3501) und liest die UIDs", async () => {
      const { fake, s } = await session([examine, { expect: /^a004 UID SEARCH SINCE 05-Mar-2026$/, send: ["* SEARCH 4 9", "a004 OK done"] }]);
      await s.examine("INBOX");
      expect(await s.uidSearchSince(new Date(Date.UTC(2026, 2, 5, 23, 59)))).toEqual([4, 9]);
      expect(fake.written).toContain("a004 UID SEARCH SINCE 05-Mar-2026");
    });

    it("schreibt jeden Monat englisch, auch Dezember und Januar, mit zweistelligem Tag", async () => {
      const { fake, s } = await session([
        examine,
        { expect: /^a004 UID SEARCH SINCE 31-Dec-2025$/, send: ["* SEARCH", "a004 OK done"] },
        { expect: /^a005 UID SEARCH SINCE 01-Jan-2026$/, send: ["* SEARCH", "a005 OK done"] },
      ]);
      await s.examine("INBOX");
      await s.uidSearchSince(new Date(Date.UTC(2025, 11, 31)));
      await s.uidSearchSince(new Date(Date.UTC(2026, 0, 1)));
      expect(fake.written).toContain("a005 UID SEARCH SINCE 01-Jan-2026");
    });

    it("wirft bei abgelehntem SEARCH wie uidSearchAll", async () => {
      const { s } = await session([examine, { expect: /^a004 UID SEARCH SINCE /, send: ["a004 BAD nope"] }]);
      await s.examine("INBOX");
      await expect(s.uidSearchSince(new Date(Date.UTC(2026, 0, 1)))).rejects.toThrow(/SEARCH/);
    });
  });

  it("uidSearchAll liefert [] bei leerer SEARCH-Antwort", async () => {
    const { s } = await session([
      { expect: /^a003 EXAMINE /, send: ["* 0 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] },
      { expect: /^a004 UID SEARCH ALL$/, send: ["* SEARCH", "a004 OK done"] },
    ]);
    await s.examine("Vault");
    expect(await s.uidSearchAll()).toEqual([]);
  });

  it("uidFetchMessageIds normalisiert die Message-ID und meldet null ohne Header", async () => {
    const withId = new TextEncoder().encode("Message-ID: <abc@example.net>\r\n\r\n");
    const { s } = await session([
      { expect: /^a003 EXAMINE /, send: ["* 1 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] },
      {
        expect: /^a004 UID FETCH 7,9 \(BODY\.PEEK\[HEADER\.FIELDS \(MESSAGE-ID\)\]\)$/,
        send: [
          `* 1 FETCH (UID 7 BODY[HEADER.FIELDS (MESSAGE-ID)] {${String(withId.byteLength)}}`, withId, ")",
          "* 2 FETCH (UID 9 BODY[HEADER.FIELDS (MESSAGE-ID)] {2}", new TextEncoder().encode("\r\n"), ")",
          "a004 OK done",
        ],
      },
    ]);
    await s.examine("Vault");
    const map = await s.uidFetchMessageIds([7, 9]);
    expect(map.get(7)).toBe("abc@example.net");
    expect(map.get(9)).toBeNull();
  });

  it("uidFetchMessageIds liest auch eine gefaltete Message-ID (Wert in der Fortsetzungszeile)", async () => {
    const gefaltet = new TextEncoder().encode("Message-ID:\r\n <lang@example.net>\r\n\r\n");
    const { s } = await session([
      { expect: /^a003 EXAMINE /, send: ["* 1 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] },
      { expect: /^a004 UID FETCH 7 /, send: [`* 1 FETCH (UID 7 BODY[HEADER.FIELDS (MESSAGE-ID)] {${String(gefaltet.byteLength)}}`, gefaltet, ")", "a004 OK done"] },
    ]);
    await s.examine("Vault");
    expect((await s.uidFetchMessageIds([7])).get(7)).toBe("lang@example.net");
  });

  it("uidFetchBody liefert die rohen Bytes und benutzt BODY.PEEK", async () => {
    const eml = new TextEncoder().encode("From: a@b\r\nSubject: x\r\n\r\nHallo\r\n");
    const { fake, s } = await session([
      { expect: /^a003 EXAMINE /, send: ["* 1 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] },
      { expect: /^a004 UID FETCH 7 \(BODY\.PEEK\[\]\)$/, send: [`* 1 FETCH (UID 7 BODY[] {${String(eml.byteLength)}}`, eml, ")", "a004 OK done"] },
    ]);
    await s.examine("Vault");
    expect(new TextDecoder().decode((await s.uidFetchBody(7)) ?? new Uint8Array())).toContain("Subject: x");
    expect(fake.written.some((l) => /BODY\[\]\)$/.test(l) && !l.includes("PEEK"))).toBe(false);
  });

  it("uidFetchBody liefert null, wenn die UID verschwunden ist", async () => {
    const { s } = await session([
      { expect: /^a003 EXAMINE /, send: ["* 0 EXISTS", "* OK [UIDVALIDITY 1] ok", "a003 OK done"] },
      { expect: /^a004 UID FETCH 7 \(BODY\.PEEK\[\]\)$/, send: ["a004 OK done"] },
    ]);
    await s.examine("Vault");
    expect(await s.uidFetchBody(7)).toBeNull();
  });

  it("meldet code 'protocol' bei einer BAD-Antwort mitten im Dialog", async () => {
    const { s } = await session([{ expect: /^a003 EXAMINE /, send: ["a003 BAD Error in IMAP command"] }]);
    expect(await s.examine("Vault")).toMatchObject({ ok: false, code: "protocol" });
  });
});

describe("ImapReadSession.append", () => {
  async function sessionFor(steps: DialogStep[]) {
    const fake = new FakeSocketTransport(["* OK ready"], [...greetingAndAuth, ...steps]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error(`connect fehlgeschlagen: ${r.detail}`);
    return { fake, s: r.session };
  }
  const eml = new TextEncoder().encode("From: a@b\r\nSubject: x\r\n\r\nHallo\r\n");

  it("kuendigt die Groesse an, wartet auf die Continuation und schickt dann die Bytes", async () => {
    const { fake, s } = await sessionFor([
      { expect: new RegExp(`^a003 APPEND "Sent" \\(\\\\Seen\\) \\{${String(eml.byteLength)}\\}$`), send: ["+ Ready for literal data"] },
      { expect: /^$/, send: ["a003 OK [APPENDUID 1 7] Append completed"] },
    ]);
    expect(await s.append("Sent", eml, ["\\Seen"])).toEqual({ ok: true });
    // Die Bytes gehen NACH der Continuation raus, nicht davor.
    const idx = fake.written.findIndex((l) => l.startsWith("a003 APPEND"));
    expect(idx).toBeGreaterThanOrEqual(0);
    expect(fake.written.slice(idx + 1).join("\n")).toContain("Subject: x");
  });

  it("kodiert den Ordnernamen und meldet folder-missing bei NO", async () => {
    const { fake, s } = await sessionFor([
      { expect: /^a003 APPEND "Gel&APY-scht" /, send: ["a003 NO [TRYCREATE] Mailbox doesn't exist"] },
    ]);
    expect(await s.append("Gelöscht", eml)).toMatchObject({ ok: false, code: "folder-missing" });
    expect(fake.written.some((l) => l.includes("Gel&APY-scht"))).toBe(true);
  });

  it("schickt die Bytes NICHT, wenn der Server statt der Continuation ablehnt", async () => {
    const { fake, s } = await sessionFor([
      { expect: /^a003 APPEND /, send: ["a003 NO Over quota"] },
    ]);
    const r = await s.append("Sent", eml);
    expect(r.ok).toBe(false);
    expect(fake.written.join("\n")).not.toContain("Subject: x");
  });
});

// M3-Nachlese, Abdeckungsluecken: der STARTTLS-Zweig wird in der Konten-UI angeboten und war
// vollstaendig ungetestet — der Fake-Transport kann `upgrade: true` seit M3, benutzt hatte es
// niemand. Fuer einen Nutzer mit einem Server ohne implizites TLS lief also ungeprueter Code.
describe("imapConnect — STARTTLS", () => {
  const starttls = { ...base, port: 143, tls: "starttls" as const };

  it("schickt STARTTLS, hebt die Verbindung an und authentifiziert erst danach", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 STARTTLS$/, send: ["a001 OK begin TLS"], upgrade: true },
      { expect: /^a002 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR", "a002 OK done"] },
      { expect: /^a003 AUTHENTICATE PLAIN /, send: ["a003 OK authenticated"] },
    ]);
    const r = await imapConnect(fake, starttls);
    expect(r.ok).toBe(true);
    expect(fake.secure).toBe(true);
    // Die Reihenfolge ist die Zusage: kein Passwort auf der Leitung vor dem Upgrade.
    const idxTls = fake.written.findIndex((l) => l.includes("STARTTLS"));
    const idxAuth = fake.written.findIndex((l) => l.includes("AUTHENTICATE"));
    expect(idxTls).toBeGreaterThanOrEqual(0);
    expect(idxAuth).toBeGreaterThan(idxTls);
  });

  it("bricht mit 'tls-required' ab, wenn der Server STARTTLS ablehnt — ohne Zugangsdaten zu senden", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 STARTTLS$/, send: ["a001 NO not available"] },
    ]);
    const r = await imapConnect(fake, starttls);
    expect(r).toMatchObject({ ok: false, code: "tls-required" });
    expect(fake.secure).toBe(false);
    expect(fake.written.some((l) => l.includes("AUTHENTICATE") || l.includes("LOGIN"))).toBe(false);
    expect(fake.written.some((l) => l.includes("geheim"))).toBe(false);
  });
});

// M3-Nachlese: Greeting-nicht-OK, existsFrom-Rueckfall und logout() waren ungeprueft.
describe("imapConnect — Randfaelle des Verbindungsaufbaus", () => {
  it("lehnt ein Greeting ab, das weder OK noch PREAUTH ist", async () => {
    const fake = new FakeSocketTransport(["* BYE server too busy"], []);
    const r = await imapConnect(fake, base);
    expect(r).toMatchObject({ ok: false, code: "protocol" });
    if (r.ok) throw new Error("unreachable");
    expect(r.detail).toContain("Greeting nicht OK");
    // Kein Kommando nach einem abgelehnten Greeting — auch kein CAPABILITY.
    expect(fake.written).toEqual([]);
  });

  it("akzeptiert PREAUTH als Greeting", async () => {
    const fake = new FakeSocketTransport(["* PREAUTH IMAP4rev1 logged in"], [
      { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR", "a001 OK done"] },
      { expect: /^a002 AUTHENTICATE PLAIN /, send: ["a002 OK authenticated"] },
    ]);
    expect((await imapConnect(fake, base)).ok).toBe(true);
  });

  it("meldet exists 0, wenn EXAMINE keine EXISTS-Zeile schickt", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      ...greetingAndAuth,
      { expect: /^a003 EXAMINE /, send: ["* OK [UIDVALIDITY 42] ok", "a003 OK done"] },
    ]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    const ex = await r.session.examine("Vault");
    expect(ex).toEqual({ ok: true, uidValidity: 42, exists: 0 });
  });

  it("schliesst die Verbindung auch dann, wenn LOGOUT scheitert", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], greetingAndAuth);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    // Kein Dialog-Step fuer LOGOUT: das Kommando laeuft ins Leere und wirft.
    await r.session.logout();
    expect(fake.closed).toBe(true);
  });
});

// M3-Nachlese: jeder einzelne Read steht unter Timeout, die Sammelschleife um ihn herum nicht.
// Ein Server, der ohne Pause untagged Antworten schickt, haelt damit jeden Read innerhalb der
// Frist und laesst das Array trotzdem unbegrenzt wachsen. In einem Modul, das MAX_LITERAL_BYTES
// ausdruecklich gegen "einen defekten oder feindlichen Server" begruendet, war das inkonsistent.
describe("imapConnect — Obergrenze fuer untagged Antworten", () => {
  it("bricht ab, wenn ein Kommando mehr untagged Antworten bekommt als vorgesehen", async () => {
    const flut = Array.from({ length: MAX_UNTAGGED_PER_COMMAND + 1 }, (_, i) => `* ${String(i + 1)} EXISTS`);
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: [...flut, "a001 OK done"] },
    ]);
    const r = await imapConnect(fake, base);
    expect(r).toMatchObject({ ok: false, code: "protocol" });
    if (r.ok) throw new Error("unreachable");
    expect(r.detail).toMatch(/untagged/i);
  });

  it("laesst eine grosse, aber legitime Antwort durch", async () => {
    const viele = Array.from({ length: 500 }, (_, i) => `* ${String(i + 1)} EXISTS`);
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: [...viele, "* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR", "a001 OK done"] },
      { expect: /^a002 AUTHENTICATE PLAIN /, send: ["a002 OK authenticated"] },
    ]);
    expect((await imapConnect(fake, base)).ok).toBe(true);
  });
});

// M3-Nachlese, zwei Uneinheitlichkeiten im selben Modul:
describe("imapConnect — einheitliche Konventionen", () => {
  // `line` kommt OHNE Tag (command setzt es davor), `masked` musste es bisher MITBRINGEN. Wer das
  // verwechselte, bekam eine Log-Zeile ohne Tag — harmlos, aber genau die Sorte Falle, die man
  // erst beim Debuggen bemerkt. Jetzt tragen beide Parameter dieselbe Form.
  it("loggt die maskierte Zeile MIT Tag, ohne dass der Aufrufer es mitgibt", async () => {
    const lines: string[] = [];
    const fake = new FakeSocketTransport(["* OK ready"], greetingAndAuth);
    await imapConnect(fake, { ...base, log: (l) => lines.push(l) });
    expect(lines).toContain("C: a002 AUTHENTICATE PLAIN ****");
    expect(lines.some((l) => l.includes("geheim"))).toBe(false);
  });

  // uidFetchMessageIds verglich numerisch, uidFetchBody als Zeichenkette. Beide Wege treffen im
  // Normalfall dasselbe, aber nur der numerische ist gegen eine fuehrende Null robust.
  it("ordnet eine FETCH-Antwort auch dann zu, wenn der Server die UID mit fuehrender Null schreibt", async () => {
    const body = new TextEncoder().encode("Message-ID: <x@y>\r\n\r\nHallo\r\n");
    const fake = new FakeSocketTransport(["* OK ready"], [
      ...greetingAndAuth,
      {
        expect: /^a003 UID FETCH 7 \(BODY\.PEEK\[\]\)$/,
        send: [`* 1 FETCH (UID 007 BODY[] {${String(body.byteLength)}}`, body, ")", "a003 OK done"],
      },
    ]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    expect(await r.session.uidFetchBody(7)).not.toBeNull();
  });
});

const authWithMove: DialogStep[] = [
  { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR UIDPLUS MOVE", "a001 OK done"] },
  { expect: /^a002 AUTHENTICATE PLAIN /, send: ["a002 OK authenticated"] },
];

describe("imapConnectWritable", () => {
  it("oeffnet einen Ordner mit SELECT (nicht EXAMINE) und liefert UIDVALIDITY", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      ...authWithMove,
      { expect: /^a003 SELECT "INBOX"$/, send: ["* 4 EXISTS", "* OK [UIDVALIDITY 99] .", "a003 OK [READ-WRITE] selected"] },
    ]);
    const r = await imapConnectWritable(fake, base);
    expect(r.ok).toBe(true);
    if (!r.ok) throw new Error("unreachable");
    const sel = await r.session.select("INBOX");
    expect(sel).toMatchObject({ ok: true, uidValidity: 99, exists: 4 });
    expect(fake.written.some((l) => /^a003 SELECT /.test(l))).toBe(true);
    expect(fake.written.some((l) => /EXAMINE/.test(l))).toBe(false);
  });

  it("meldet folder-missing, wenn SELECT mit NO beantwortet wird", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      ...authWithMove,
      { expect: /^a003 SELECT "Fehlt"$/, send: ["a003 NO Mailbox does not exist"] },
    ]);
    const r = await imapConnectWritable(fake, base);
    if (!r.ok) throw new Error("unreachable");
    expect(await r.session.select("Fehlt")).toMatchObject({ ok: false, code: "folder-missing" });
  });
});

describe("uidMove", () => {
  async function writable(steps: DialogStep[]) {
    const fake = new FakeSocketTransport(["* OK ready"], [...authWithMove, ...steps]);
    const r = await imapConnectWritable(fake, base);
    if (!r.ok) throw new Error("unreachable");
    return { fake, session: r.session };
  }

  it("verschiebt und meldet Erfolg, wenn COPYUID belegt ist", async () => {
    const { session, fake } = await writable([
      { expect: /^a003 UID MOVE 7 "Vault"$/, send: ["a003 OK [COPYUID 99 7 12] Move completed"] },
    ]);
    expect(await session.uidMove(7, "Vault")).toEqual({ ok: true });
    expect(fake.written.some((l) => /^a003 UID MOVE 7 "Vault"$/.test(l))).toBe(true);
  });

  it("akzeptiert eine untagged EXPUNGE-Zeile als Beleg", async () => {
    const { session } = await writable([
      { expect: /^a003 UID MOVE 7 "Vault"$/, send: ["* 3 EXPUNGE", "a003 OK Move completed"] },
    ]);
    expect(await session.uidMove(7, "Vault")).toEqual({ ok: true });
  });

  it("meldet 'gone' bei OK OHNE Beleg — RFC 6851: eine UID ohne Treffer ergibt OK", async () => {
    const { session } = await writable([
      { expect: /^a003 UID MOVE 7 "Vault"$/, send: ["a003 OK Move completed"] },
    ]);
    expect(await session.uidMove(7, "Vault")).toMatchObject({ ok: false, code: "gone" });
  });

  it("meldet 'protocol' bei NO", async () => {
    const { session } = await writable([
      { expect: /^a003 UID MOVE 7 "Fehlt"$/, send: ["a003 NO [TRYCREATE] Mailbox does not exist"] },
    ]);
    expect(await session.uidMove(7, "Fehlt")).toMatchObject({ ok: false, code: "protocol" });
  });

  it("meldet 'unsupported' ohne MOVE-Capability und sendet NICHTS", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: ["* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR", "a001 OK done"] },
      { expect: /^a002 AUTHENTICATE PLAIN /, send: ["a002 OK authenticated"] },
    ]);
    const r = await imapConnectWritable(fake, base);
    if (!r.ok) throw new Error("unreachable");
    expect(await r.session.uidMove(7, "Vault")).toMatchObject({ ok: false, code: "unsupported" });
    expect(fake.written.some((l) => /UID MOVE/.test(l))).toBe(false);
  });
});

// A1 (Welle 36, Uebernahme): UID COPY ist die erste Schreibstelle auf dem Server ausser APPEND/MOVE und nur
// an der schreibenden Session. Kein SELECT noetig: COPY wirkt im ausgewaehlten Zustand, also auch nach EXAMINE.
describe("uidCopy", () => {
  async function writable(steps: DialogStep[], capabilities = "IMAP4rev1 AUTH=PLAIN SASL-IR UIDPLUS MOVE") {
    const fake = new FakeSocketTransport(["* OK ready"], [
      { expect: /^a001 CAPABILITY$/, send: [`* CAPABILITY ${capabilities}`, "a001 OK done"] },
      { expect: /^a002 AUTHENTICATE PLAIN /, send: ["a002 OK authenticated"] },
      ...steps,
    ]);
    const r = await imapConnectWritable(fake, base);
    if (!r.ok) throw new Error("unreachable");
    return { fake, session: r.session };
  }

  it("kopiert nach EXAMINE eine UID in den Zielordner und meldet Erfolg bei COPYUID, ohne SELECT", async () => {
    const { session, fake } = await writable([
      { expect: /^a003 EXAMINE "INBOX"$/, send: ["* 4 EXISTS", "* OK [UIDVALIDITY 99] .", "a003 OK [READ-ONLY] done"] },
      { expect: /^a004 UID COPY 9 "Vault"$/, send: ["a004 OK [COPYUID 99 9 21] Copy completed"] },
    ]);
    await session.examine("INBOX");
    expect(await session.uidCopy(9, "Vault")).toEqual({ ok: true });
    expect(fake.written.some((l) => /\b(SELECT|STORE|EXPUNGE|MOVE)\b/.test(l))).toBe(false);
  });

  it("schreibt den Zielnamen modifiziertes UTF-7 (Umlaut)", async () => {
    const { session, fake } = await writable([
      { expect: /^a003 UID COPY 9 "Vault\/&AOQ-"$/, send: ["a003 OK [COPYUID 99 9 21] Copy completed"] },
    ]);
    expect(await session.uidCopy(9, "Vault/ä")).toEqual({ ok: true });
    expect(fake.written).toContain("a003 UID COPY 9 \"Vault/&AOQ-\"");
  });

  it("meldet 'gone' bei OK ohne COPYUID, wenn der Server UIDPLUS kennt (eine UID ohne Treffer ergibt OK)", async () => {
    const { session } = await writable([
      { expect: /^a003 UID COPY 9 "Vault"$/, send: ["a003 OK Copy completed"] },
    ]);
    expect(await session.uidCopy(9, "Vault")).toMatchObject({ ok: false, code: "gone" });
  });

  it("nimmt OK ohne COPYUID an, wenn der Server UIDPLUS nicht kennt", async () => {
    const { session } = await writable(
      [{ expect: /^a003 UID COPY 9 "Vault"$/, send: ["a003 OK Copy completed"] }],
      "IMAP4rev1 AUTH=PLAIN SASL-IR",
    );
    expect(await session.uidCopy(9, "Vault")).toEqual({ ok: true });
  });

  it("gibt NO als Wert zurueck: TRYCREATE heisst folder-missing, sonst protocol", async () => {
    const { session } = await writable([
      { expect: /^a003 UID COPY 9 "Fehlt"$/, send: ["a003 NO [TRYCREATE] Mailbox does not exist"] },
      { expect: /^a004 UID COPY 9 "Voll"$/, send: ["a004 NO [OVERQUOTA] Quota exceeded"] },
    ]);
    expect(await session.uidCopy(9, "Fehlt")).toMatchObject({ ok: false, code: "folder-missing", detail: expect.stringContaining("Mailbox does not exist") as unknown });
    expect(await session.uidCopy(9, "Voll")).toMatchObject({ ok: false, code: "protocol", detail: expect.stringContaining("Quota") as unknown });
  });

  it("gibt BAD als Wert zurueck (protocol), wirft nicht", async () => {
    const { session } = await writable([
      { expect: /^a003 UID COPY 9 "Vault"$/, send: ["a003 BAD Command not valid in this state"] },
    ]);
    expect(await session.uidCopy(9, "Vault")).toMatchObject({ ok: false, code: "protocol" });
  });

  it("sendet nichts bei einer UID, die keine positive ganze Zahl ist", async () => {
    const { session, fake } = await writable([]);
    expect(await session.uidCopy(0, "Vault")).toMatchObject({ ok: false, code: "gone" });
    expect(await session.uidCopy(1.5, "Vault")).toMatchObject({ ok: false, code: "gone" });
    expect(fake.written.some((l) => /COPY/.test(l))).toBe(false);
  });

  it("steht der lesenden Session nicht zur Verfuegung (Typ-Riegel)", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], greetingAndAuth);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    // @ts-expect-error uidCopy gehoert nur zur ImapWriteSession
    expect(r.session.uidCopy).toBeUndefined();
  });
});

describe("uidFetchHeaders", () => {
  it("liefert Flags und Header-Bytes je UID", async () => {
    const header = "From: a@example.invalid\r\nSubject: Hallo\r\n\r\n";
    const fake = new FakeSocketTransport(["* OK ready"], [
      ...greetingAndAuth,
      {
        // buildUidSet() (core/imap/commands.ts) komprimiert aufeinanderfolgende UIDs zu einem
        // Bereich (5:6) statt einer Liste (5,6) — dieselbe Funktion, die uidFetchMessageIds
        // schon nutzt (dort mit 7,9 unbeobachtet, weil nicht konsekutiv).
        expect: /^a003 UID FETCH 5:6 \(FLAGS BODY\.PEEK\[HEADER\.FIELDS \(FROM SUBJECT DATE MESSAGE-ID\)\]\)$/,
        send: [
          `* 1 FETCH (UID 5 FLAGS (\\Seen) BODY[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)] {${header.length}}`,
          new TextEncoder().encode(header),
          ")",
          `* 2 FETCH (UID 6 FLAGS () BODY[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)] {${header.length}}`,
          new TextEncoder().encode(header),
          ")",
          "a003 OK done",
        ],
      },
    ]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    const rows = await r.session.uidFetchHeaders([5, 6]);
    expect(rows.size).toBe(2);
    expect(rows.get(5)?.flags).toEqual(["\\Seen"]);
    expect(rows.get(6)?.flags).toEqual([]);
    expect(new TextDecoder().decode(rows.get(5)!.header)).toContain("Subject: Hallo");
  });

  it("nutzt PEEK und setzt damit kein \\Seen", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      ...greetingAndAuth,
      { expect: /^a003 UID FETCH 5 /, send: ["a003 OK done"] },
    ]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    await r.session.uidFetchHeaders([5]);
    expect(fake.written.some((l) => /BODY\.PEEK\[HEADER\.FIELDS/.test(l))).toBe(true);
    expect(fake.written.some((l) => /BODY\[HEADER/.test(l))).toBe(false);
  });

  it("liefert eine leere Map fuer eine leere UID-Liste, ohne zu senden", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [...greetingAndAuth]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    expect((await r.session.uidFetchHeaders([])).size).toBe(0);
    expect(fake.written.some((l) => /UID FETCH/.test(l))).toBe(false);
  });
});

describe("uidFetchThreadHeaders (A1)", () => {
  const felder = "FROM SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES";

  it("holt die sechs Felder per BODY.PEEK und liefert die Header-Bytes je UID, ohne FLAGS", async () => {
    const header = "From: a@example.invalid\r\nSubject: Re: Hallo\r\nIn-Reply-To: <a@example.invalid>\r\n\r\n";
    const fake = new FakeSocketTransport(["* OK ready"], [
      ...greetingAndAuth,
      {
        expect: new RegExp(`^a003 UID FETCH 5:6 \\(BODY\\.PEEK\\[HEADER\\.FIELDS \\(${felder}\\)\\]\\)$`),
        send: [
          `* 1 FETCH (UID 5 BODY[HEADER.FIELDS (${felder})] {${header.length}}`,
          new TextEncoder().encode(header),
          ")",
          `* 2 FETCH (UID 6 BODY[HEADER.FIELDS (${felder})] {${header.length}}`,
          new TextEncoder().encode(header),
          ")",
          "a003 OK done",
        ],
      },
    ]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    const rows = await r.session.uidFetchThreadHeaders([5, 6]);
    expect([...rows.keys()]).toEqual([5, 6]);
    expect(new TextDecoder().decode(rows.get(5)!)).toContain("In-Reply-To: <a@example.invalid>");
    expect(fake.written.some((l) => /BODY\[HEADER/.test(l))).toBe(false);
  });

  it("sendet bei einer leeren UID-Liste nichts", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [...greetingAndAuth]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    expect((await r.session.uidFetchThreadHeaders([])).size).toBe(0);
    expect(fake.written.some((l) => /UID FETCH/.test(l))).toBe(false);
  });

  it("laesst uidFetchHeaders (Posteingang) bei seinen vier Feldern", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      ...greetingAndAuth,
      { expect: /^a003 UID FETCH 5 \(FLAGS BODY\.PEEK\[HEADER\.FIELDS \(FROM SUBJECT DATE MESSAGE-ID\)\]\)$/, send: ["a003 OK done"] },
    ]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    await r.session.uidFetchHeaders([5]);
  });

  it("wirft bei abgelehntem FETCH", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [...greetingAndAuth, { expect: /^a003 UID FETCH 5 /, send: ["a003 NO nope"] }]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    await expect(r.session.uidFetchThreadHeaders([5])).rejects.toThrow(/FETCH/);
  });
});

describe("listMailboxes (LIST, nur lesend)", () => {
  it("fragt unter dem Vorsatz mit * und liest Name, Trennzeichen und Merkmale (quoted, Atom, Literal, modified UTF-7)", async () => {
    const literal = new TextEncoder().encode('Vault/mit "Anfuehrung"');
    const fake = new FakeSocketTransport(["* OK ready"], [
      ...greetingAndAuth,
      {
        expect: /^a003 LIST "" "Vault\*"$/,
        send: [
          '* LIST (\\HasChildren) "/" "Vault"',
          '* LIST (\\HasNoChildren \\Marked) "/" Vault/Alt',
          '* LIST (\\Noselect) "/" "Vault/Entw&APw-rfe"',
          `* LIST () "/" {${String(literal.byteLength)}}`, literal, "",
          '* LIST () NIL "Vaultx"',
          "a003 OK done",
        ],
      },
    ]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    expect(await r.session.listMailboxes("Vault")).toEqual([
      { name: "Vault", delimiter: "/", flags: ["\\HasChildren"] },
      { name: "Vault/Alt", delimiter: "/", flags: ["\\HasNoChildren", "\\Marked"] },
      { name: "Vault/Entwürfe", delimiter: "/", flags: ["\\Noselect"] },
      { name: 'Vault/mit "Anfuehrung"', delimiter: "/", flags: [] },
      { name: "Vaultx", delimiter: null, flags: [] },
    ]);
  });

  it("kodiert den Vorsatz und liefert null, wenn der Server LIST ablehnt", async () => {
    const fake = new FakeSocketTransport(["* OK ready"], [
      ...greetingAndAuth,
      { expect: /^a003 LIST "" "Entw&APw-rfe\*"$/, send: ["a003 NO nein"] },
    ]);
    const r = await imapConnect(fake, base);
    if (!r.ok) throw new Error("unreachable");
    expect(await r.session.listMailboxes("Entwürfe")).toBeNull();
  });
});

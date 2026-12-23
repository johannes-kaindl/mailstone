// Test-IMAP fuer die Store-Aufnahmen (`scripts/listing.ts`): liest erfundene `.eml` aus einem Ordner und spricht nur das Subset,
// das Mailstone benutzt. Abgeleitet vom vendorten `scripts/vendor/testing/fake-imap.mjs` (feste Mails im Code), der unveraendert bleibt.
// Kein TLS, bindet ausschliesslich an 127.0.0.1. Nie fuer echte Postfaecher.
//
// DIR=<wurzel> PORT=<n> node scripts/listing-imap.mjs
//   <wurzel>/<Ordner>/<uid>-<name>.eml   ein Unterverzeichnis ist ein Serverordner, die fuehrende Zahl die UID
//   <wurzel>/.uidvalidity                wahlweise; wird je Kommando gelesen
// Der Ordner wird bei jedem Kommando neu gelesen. `UID MOVE` verschiebt die Datei. Flags gibt es nicht: keine Mail ist gelesen,
// und kein Kommando setzt eine. Jede Kommandozeile geht als `< …` nach stdout (Anmeldung maskiert).
import { existsSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

const PORT = Number(process.env.PORT ?? 0);
const DIR = process.env.DIR ?? "";
const HOST = "127.0.0.1";

if (DIR === "" || !existsSync(DIR)) {
  console.error("DIR fehlt oder gibt es nicht");
  process.exit(2);
}

/** Ordnerpfad zu einem Servernamen, `null` wenn es ihn nicht gibt oder der Name aus der Wurzel fuehrt. */
function ordner(name) {
  const teile = name.split("/");
  if (teile.some((t) => t === "" || t.startsWith("."))) return null;
  const pfad = join(DIR, ...teile);
  return existsSync(pfad) && statSync(pfad).isDirectory() ? pfad : null;
}

function mails(pfad) {
  return readdirSync(pfad)
    .map((datei) => ({ datei, uid: Number(/^(\d+)-.*\.eml$/.exec(datei)?.[1] ?? 0) }))
    .filter((m) => m.uid > 0)
    .sort((a, b) => a.uid - b.uid)
    .map((m) => ({ ...m, raw: readFileSync(join(pfad, m.datei), "utf8").replace(/\r?\n/g, "\r\n") }));
}

/** Alle Ordner unter `vorsatz`, er selbst eingeschlossen (`LIST "" "<vorsatz>*"`). */
function unterordner(vorsatz) {
  const alle = readdirSync(DIR, { recursive: true }).map(String).filter((p) => ordner(p) !== null);
  return alle.filter((p) => p.startsWith(vorsatz)).sort();
}

const uidValidity = () => {
  const datei = join(DIR, ".uidvalidity");
  return existsSync(datei) ? Number(readFileSync(datei, "utf8").trim()) : 1;
};

/** `1,3,5:7` als Menge. */
function uidMenge(text) {
  const menge = new Set();
  for (const teil of text.split(",")) {
    const [a, b] = teil.split(":").map(Number);
    for (let i = a; i <= (b ?? a); i++) menge.add(i);
  }
  return menge;
}

const unquote = (s) => s.replace(/^"|"$/g, "").replace(/\\(.)/g, "$1");

function antworte(socket, line, sitzung) {
  const [tag, ...rest] = line.split(" ");
  const zeile = rest.join(" ");
  const cmd = zeile.toUpperCase();
  console.log(`< ${cmd.startsWith("AUTHENTICATE ") || cmd.startsWith("LOGIN ") ? `${rest[0]} ****` : zeile}`);
  const ok = (text = "done") => socket.write(`${tag} OK ${text}\r\n`);

  if (cmd === "CAPABILITY") {
    socket.write("* CAPABILITY IMAP4rev1 AUTH=PLAIN SASL-IR\r\n");
    ok();
  } else if (cmd.startsWith("AUTHENTICATE PLAIN")) {
    ok("[CAPABILITY IMAP4rev1 UIDPLUS MOVE] authenticated");
  } else if (cmd.startsWith("EXAMINE ") || cmd.startsWith("SELECT ")) {
    const pfad = ordner(unquote(zeile.slice(zeile.indexOf(" ") + 1)));
    if (pfad === null) {
      sitzung.pfad = null;
      socket.write(`${tag} NO [NONEXISTENT] Mailbox does not exist\r\n`);
      return;
    }
    sitzung.pfad = pfad;
    sitzung.schreibbar = cmd.startsWith("SELECT ");
    socket.write(`* ${String(mails(pfad).length)} EXISTS\r\n* OK [UIDVALIDITY ${String(uidValidity())}] UIDs valid\r\n`);
    ok(sitzung.schreibbar ? "[READ-WRITE] done" : "[READ-ONLY] done");
  } else if (cmd.startsWith("LIST ")) {
    const t = /^LIST "" "((?:[^"\\]|\\.)*)\*"$/i.exec(zeile);
    if (!t) {
      socket.write(`${tag} BAD arguments\r\n`);
      return;
    }
    for (const name of unterordner(unquote(t[1]))) socket.write(`* LIST () "/" "${name}"\r\n`);
    ok();
  } else if (sitzung.pfad === null) {
    if (cmd === "LOGOUT") {
      socket.write("* BYE\r\n");
      ok();
      socket.end();
    } else socket.write(`${tag} BAD no mailbox selected\r\n`);
  } else if (cmd === "UID SEARCH ALL") {
    socket.write(`* SEARCH ${mails(sitzung.pfad).map((m) => m.uid).join(" ")}\r\n`);
    ok();
  } else if (cmd.startsWith("UID MOVE ")) {
    const t = /^UID MOVE (\d+) (.+)$/i.exec(zeile);
    const ziel = t ? ordner(unquote(t[2])) : null;
    const mail = t ? mails(sitzung.pfad).find((m) => m.uid === Number(t[1])) : undefined;
    if (!sitzung.schreibbar || ziel === null || !mail) {
      socket.write(`${tag} NO cannot move\r\n`);
      return;
    }
    const neu = mails(ziel).reduce((h, m) => Math.max(h, m.uid), 0) + 1;
    renameSync(join(sitzung.pfad, mail.datei), join(ziel, mail.datei.replace(/^\d+/, String(neu))));
    ok(`[COPYUID ${String(uidValidity())} ${String(mail.uid)} ${String(neu)}] moved`);
  } else if (cmd.startsWith("UID FETCH ")) {
    const menge = uidMenge(rest[2] ?? "");
    for (const m of mails(sitzung.pfad)) {
      if (!menge.has(m.uid)) continue;
      const kopf = `* ${String(m.uid)} FETCH (UID ${String(m.uid)} `;
      if (!cmd.includes("BODY")) {
        socket.write(`${kopf}FLAGS ())\r\n`);
        continue;
      }
      const ganz = cmd.includes("BODY.PEEK[]");
      const felder = /HEADER\.FIELDS \(([^)]*)\)/.exec(cmd)?.[1] ?? "";
      const bytes = Buffer.from(ganz ? m.raw : `${m.raw.split("\r\n\r\n")[0]}\r\n\r\n`, "utf8");
      const flags = /\(FLAGS /.test(cmd) ? "FLAGS () " : "";
      const label = ganz ? "BODY[]" : `BODY[HEADER.FIELDS (${felder})]`;
      socket.write(`${kopf}${flags}${label} {${String(bytes.length)}}\r\n`);
      socket.write(bytes);
      socket.write(")\r\n");
    }
    ok();
  } else if (cmd === "LOGOUT") {
    socket.write("* BYE\r\n");
    ok();
    socket.end();
  } else {
    socket.write(`${tag} BAD unknown command\r\n`);
  }
}

const server = net.createServer((socket) => {
  const sitzung = { pfad: null, schreibbar: false };
  let puffer = "";
  socket.write("* OK listing-imap ready\r\n");
  socket.on("error", () => socket.destroy());
  socket.on("data", (chunk) => {
    puffer += chunk.toString("utf8");
    for (let nl = puffer.indexOf("\r\n"); nl !== -1; nl = puffer.indexOf("\r\n")) {
      const line = puffer.slice(0, nl);
      puffer = puffer.slice(nl + 2);
      antworte(socket, line, sitzung);
    }
  });
});
server.listen(PORT, HOST, () => console.log(`listening on ${HOST}:${String(server.address().port)}`));

/**
 * GUI-Smoke-Treiber — fährt die Verdrahtungs-Prüfpunkte aus `docs/SMOKE.md`
 * (§ „Verdrahtungs-Handprobe (Bestand seit M4/M5: …)“ — NICHT die weiter unten stehenden
 * „M5 Task 8“/„M5 Task 9“, das sind die TaskNotes-Abschnitte) gegen ein **laufendes**
 * Obsidian statt von Hand.
 *
 * Warum getrackt (CORE-TEST-02 b): Am 2026-09-02 lief diese Runde schon einmal von Hand,
 * mit einem Treiber, der nur im Session-Scratchpad lag. Sie belegte zehn Punkte, die kein
 * Unit-Test erreicht — und wäre beim nächsten Mal wieder Handarbeit gewesen. Ein Werkzeug,
 * das nur einmal existiert, ist keine Praxis.
 *
 * Was er prüft, das der vendorte `Plugin`-Mock strukturell nicht kann: `registerView`, die
 * Ribbon-Umstellung (der Mock verwirft Titel **und** Callback von `addRibbonIcon`), das
 * `onLayoutReady`-Gate, und alles Sichtbare — ob ein Element Pixel hat, wo ein Knopf sitzt,
 * ob eine Animation läuft.
 *
 * ## Voraussetzung
 *
 * Der Port ist PFLICHT (`--port <n>`, dokumentierter Wert dieses Rezepts: 9436); der Treiber hat
 * keinen Default und fasst die regulaere Instanz nie an. Gemessen wird in einer **Zweitinstanz**
 * (eigenes Profil, eigener Port) — nie in der Instanz, an der eine andere Session haengt, und nie
 * mit `quit`:
 *
 * Lauf: `tools/obsidian-cdp/messlauf.sh` (Dach, README § Messlauf in einem Aufruf) startet die Zweitinstanz, hält den Lock (`--exclusive focus`, davor, mit `export`)
 * und räumt auf; das Rezept steht nur dort. Für diesen Treiber: `REPO=mailstone PORT=9436 OHNE_SETUP=1` (Port als Vorschlag, jeder freie geht).
 *
 * Weitere Läufe (als `SMOKE_ARGS`):
 *   --vault mailstone --keep
 *
 * Besonderheiten dieses Treibers (aus dem früheren Rezept übernommen):
 *   OBSIDIAN_PLUGIN_DIR="$STAGING_VAULTS_DIR/mailstone/.obsidian/plugins/mailstone" npm run deploy
 *
 * Vertrauensdialog und Restricted Mode erledigt der Treiber selbst (`bereiteInstanzVor`); je
 * Messlauf ein frischer Prozess (eine Zweitinstanz altert). Bilanz in vier Zustaenden (CORE-TEST-19,
 * `createBilanz`): die Soll-Liste `NAMEN` ist der Nenner, ein nie erreichter Punkt zaehlt als
 * „nichts gemessen“ (Exit 1), ein Abbruch ist Exit 2. Der Staging-Vault `mailstone` ist von Hand
 * eingerichtet (kein Fixture) und traegt `calendar-notes`, `mailstone`, `tasknotes`.
 *
 * ## Warum dieser Smoke kein echtes Postfach anfasst
 *
 * Die zehn Punkte prüfen **Verdrahtung**, nicht Postfach-Logik — dafür genügt, dass ein Lauf
 * *stattfindet*, nicht dass er gelingt. Der Treiber legt sich deshalb ein eigenes Testkonto
 * an, das auf `127.0.0.1` zeigt, und räumt es hinterher weg. Zwei Gegenstellen, beide vom
 * Treiber selbst hergestellt und damit deterministisch:
 *
 * - **toter Port** (niemand lauscht) → `ECONNREFUSED`, der Lauf endet in Millisekunden.
 *   Das ist die Gegenstelle für „hat ein Lauf stattgefunden?“ (V3, V6).
 * - **Schweige-Server** (nimmt die Verbindung an und sendet nie etwas) → der Lauf hängt bis
 *   zur Frist und ist damit lang genug, um die Lauf-Anzeige zu messen (V10). Danach schließt
 *   der Treiber den Server, der Client bekommt seinen Abbruch und der Lauf endet sofort —
 *   ohne dass jemand 30 s wartet.
 *
 * Für diese zehn Punkte braucht es keinen erfolgreichen Sync. Punkte, die einen brauchen (z. B. V27), legen ihr Konto mit `tls: "none"` auf Loopback nur im Speicher
 * an (die Settings-UI bietet unverschlüsseltes IMAP nie an) und starten den vendorten Fake-IMAP aus `scripts/vendor/testing/`. Der Dialog gegen einen echten Socket
 * ist zusätzlich in den Integrationstests der App im Kit (obsidian-kit `tests/apps/mailstone/integration/`) abgedeckt.
 */

import { spawn } from "node:child_process";
import { connect, createServer, type Server } from "node:net";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { attachTo, beimAbbruch, bereiteInstanzVor, clearNotices, clickReal, istAbgebrochen, pollUntil, releaseAlwaysOnTop, requireVisible, schliesseDialog, schliesseEinstellungen, type Cdp } from "../../../tools/obsidian-cdp/cdp.js";
import { createBilanz, parseArgs, runDriver } from "../../../tools/obsidian-cdp/bilanz.js";
import { requireEigenerBuild } from "../../../tools/obsidian-cdp/vault.js";
import { capture } from "../../../tools/obsidian-cdp/shot.js";

// `import.meta.url` zeigt nach dem esbuild-Buendeln auf `.gui-smoke.mjs` im Repo-Root
// (esbuild schreibt `outfile` ohne Pfadpraefix dorthin, s. package.json), NICHT auf
// `scripts/` — HERE ist deshalb schon die Repo-Wurzel (Muster: calendar-notes/scripts/
// gui-smoke.ts).
const REPO_ROOT = resolve(fileURLToPath(new URL(".", import.meta.url)));

const PLUGIN_ID = "mailstone";
const VIEW_TYPE = "mailstone-cockpit";
/** Beschriftung des Ribbon-Symbols bei englischer Oberflaeche (`view.title`, seit Welle 39 der Gegenstand-Titel, vorher „Mailstone“). */
const RIBBON_TITEL = "Mail cockpit";
/** Konto-Id des Testkontos. Distinkt genug, dass ein Rest im Vault als Testrest erkennbar ist. */
const SMOKE_ACCOUNT_ID = "gui-smoke-testkonto";
// `deleteSecret` statt `setSecret(id, "")`: das Leeren lässt den Meta-Eintrag im Schlüsselbund stehen (Task „Treiber-Skripte räumen ihren Platzhalter-Schlüssel nicht ab“).
const SECRET_WEG = (idAusdruck: string): string =>
  `{ const s = app.secretStorage; if (typeof s.deleteSecret === "function") await s.deleteSecret(${idAusdruck}); else await s.setSecret(${idAusdruck}, ""); }`;
/** Fremder Plugin-Slot, den `readTaskNotesApi` abtastet (`obsidian/tasknotes-bridge.ts` der vendorten App).
 *  Ein Stub genuegt: die Bruecke prueft nur `apiVersion`, `tasks.create` und `model.config`
 *  (typeof-Pruefung, kein `hasCapability`) — ein echtes TaskNotes braucht dieser Treiber nicht. */
const TASKNOTES_PLUGIN_ID = "tasknotes";
/** Pfad der Mail-Notiz, die T-A..T-D fuer `checkCallback`/`probeFor` brauchen (Spec § 3: das
 *  Kommando gilt fuer jede Notiz mit gesetztem `mail_id`-Feld). */
const TASKNOTES_NOTIZ_PFAD = "gui-smoke-tasknotes-notiz.md";

// Soll-Liste (Nenner) in Laufreihenfolge; die ID ist Teil des Namens, damit die Rot-Zeile der Bilanz sie nennt.
const NAMEN = {
  V4: "V4 genau ein View-Type",
  V8: "V8 Kommandoname nennt die Handlung",
  V26: "V26 Haupt-Öffner heißt „Open sidebar“, die Ansicht trägt den Gegenstand-Titel (§11)",
  V25: "V25 Import fragt den Ordner im Suchdialog (pickFolder), Escape importiert nichts",
  V10: "V10 Lauf-Anzeige dreht in der Kopfzeile, nicht in der Kontozeile",
  V3a: "V3a Ribbon öffnet, ohne einen Lauf zu starten",
  V3b: "V3b Befehlspalette startet weiterhin einen Lauf",
  V2: "V2 „Alle synchronisieren“ hat Pixel und sitzt im Inhalt",
  V6: "V6 Register überlebt den Neustart und liegt neben den übrigen Feldern",
  V1: "V1 Erstöffnen zeigt ein sichtbares Cockpit (kein 0×0)",
  V5a: "V5a Startup-Gate aus: Ansicht bleibt zu",
  V5b: "V5b Startup-Gate an: Ansicht öffnet sich von selbst",
  V7: "V7 kaputtes Register kippt den Start nicht",
  V9: "V9 Empty-State-CTA öffnet den eigenen Einstellungs-Tab",
  V9b: "V9b Die Hilfe-Zeile steht als erste Zeile im Tab, mit Text-Knopf und Icon-Knopf",
  V11: "V11 Inbox-Tab existiert, ist klickbar und zeigt seinen Inhalt",
  V12: "V12 leerer Ordner zeigt Empty-State mit Handlungsangebot",
  V13: "V13 Tab-Wahl übersteht Wechsel hin und zurück (mount-once)",
  "T-A": "T-A mail.createTask fehlt ohne TaskNotes",
  "T-B": "T-B mail.createTask erscheint mit TaskNotes-Stub",
  "T-C": "T-C Modal zeigt Titel-Feld und Faelligkeit als Datumsfeld",
  "T-D": "T-D Bestaetigung ruft tasks.create am Stub",
  "T-E": "T-E dritter Posteingangs-Knopf nur mit TaskNotes",
  V21: "V21 API haengt am Plugin, Flaeche genau apiVersion+send+status",
  V22: "V22 status() antwortet synchron und meldet not-configured ohne Identitaet",
  V23: "V23 send() ohne Identitaet liefert not-configured und oeffnet kein Modal",
  V24: "V24 Erstkontakt oeffnet das Modal, Abbrechen liefert declined",
  V27: "V27 Unterordner: zwei Ebenen werden gespiegelt, eine verschobene Mail zieht Notiz und .eml nach",
  V28: "V28 Markierungen: Stern und Schlagwort landen im Frontmatter, eine Änderung am Server zieht der nächste Lauf nach",
  V29: "V29 .eml-Import zeigt eine Vorschau, Abbrechen schreibt nichts",
  V30: "V30 Importieren legt Notizen an, der Zweitlauf hat nichts zu schreiben, eine geänderte Quelle wird als Aktualisierung gezeigt",
  V31: "V31 „Letzten .eml-Import zurücknehmen“ fragt nach, Abbrechen lässt alles, Bestätigen holt zurück",
  V32: "V32 500 .eml: Vorschau bleibt bedienbar, Import und Rücknahme laufen durch",
  V33: "V33 Verbindungstest: gute Gegenstellen ergeben zwei grüne Zeilen",
  V34: "V34 Verbindungstest: falsches Passwort und fehlender Ordner werden in der Zeile benannt",
  V35: "V35 Verbindungstest: toter Port ergibt zwei Fehlerzeilen ohne Passwort",
  V36: "V36 Befehlsvorschau zeigt den Feld-Diff, Abbrechen schreibt nichts, Ausführen setzt das Feld",
  V37: "V37 Ein von zwei Importen genutzter Anhang (Text und Binär) bleibt, solange die zweite Notiz bleibt; ohne sie geht er",
  V38: "V38 Test-Mail mit zwei Konten: die Absenderwahl kommt an (Meldung des Versands statt stillem Abbruch)",
  V39: "V39 Konten-Dialog: das Passwort steht in einem maskierten Feld mit Zeigen-Knopf",
  V41: "V41 SMTP-Gegenstelle sieht EHLO mailstone.local",
  V42: "V42 Import einer einzelnen Mail meldet „Imported 1 mail“ (Einzahl)",
  V43: "V43 Notiz aus feindlicher HTML-Mail: keine unsicheren Ziele (javascript:, data:, Fernbild, iframe, dataviewjs)",
  V44: "V44 Notiz aus feindlicher Klartext-Mail: keine unsicheren Ziele",
  V45: "V45 HTML-Mail mit cid-Bild: kein rohes cid:, Platzhalter „(Inline-Bild: …)“ in der Notiz, das Bild bleibt in der .eml (kein Anhang)",
  V40: "V40 Update von 0.22.1: ein vorhandenes Konto-Passwort wird nach dem Neustart weiter gelesen, der alte Eintrag bleibt",
  V46: "V46 Konto von außen auf anderen Server gestellt (Name und Port): keine Anmeldung mit dem gespeicherten Passwort, eine Meldung fragt nach dem passenden",
  V47: "V47 Konto von außen auf einen anderen Port am selben Rechner gestellt: das gespeicherte Passwort gilt weiter, ohne Rückfrage",
  V48: "V48 Konto von außen von 127.0.0.1 auf localhost gestellt: keine Anmeldung, eine Meldung fragt nach dem Passwort",
  V49: "V49 Die Rückfrage beim Entfernen eines Kontos nennt den bleibenden selbst gewählten Schlüsselbund-Eintrag",
  V50: "V50 Übernahme: ein mit der veröffentlichten Fassung gespeichertes Konto gleicht mit der neuen ohne neue Eingabe ab",
} as const;
type PunktId = keyof typeof NAMEN;
/** `--nur-zugang` fährt nur diese Punkte (schneller Lauf, Gegenprobe gegen einen alten Bau). Gegenprobe-Punkte sind V46 und V49;
 *  V47 und V48 halten die Server-Regel fest (ein Server ist sein Hostname) und dürfen gegen einen alten Bau grün oder rot sein, V50 braucht `--alt-bau`. */
const ZUGANG_PUNKTE: readonly PunktId[] = ["V46", "V47", "V48", "V49", "V50"];
const NUR_ZUGANG = process.argv.includes("--nur-zugang");
const bilanz = createBilanz({ punkte: NUR_ZUGANG ? ZUGANG_PUNKTE.map((id) => NAMEN[id]) : Object.values(NAMEN) });

function pruefe(id: PunktId, ok: boolean, detail: string): void {
  bilanz.record(NAMEN[id], ok, detail);
}

/** Der Gegenstand des Punkts wurde nicht erreicht (Vorbedingung/Zugang fehlt) — „nichts gemessen“, nicht rot. */
function nichtErreicht(id: PunktId, grund: string): void {
  bilanz.unmeasured(NAMEN[id], grund);
}

// ── Argumente ───────────────────────────────────────────────────────────────────────────

const ARGS = parseArgs(process.argv.slice(2));

// Der Port ist PFLICHT: ein Default 9222 traefe die reguelaere Instanz (Dach-AGENTS § Staging-Vaults).
const PORT_ARG = ARGS.value("--port");
const PORT = Number(PORT_ARG);
const VAULT = ARGS.value("--vault") ?? "mailstone";
const KEEP = ARGS.has("--keep");
const BILDER = ARGS.value("--bilder");
/** Ordner mit dem veröffentlichten Bau (`main.js`, `manifest.json`, `styles.css`) für V50. */
const ALT_BAU = ARGS.value("--alt-bau");

/** Aufnahme nach `--bilder <ordner>` (ohne Flag: nichts), hell und dunkel; das Thema wird im Hauptfenster `cdp` gewechselt, aufgenommen wird `ziel`.
 *  Ein Fehler hier faerbt keinen Prüfpunkt. */
async function bild(cdp: Cdp, name: string, ziel: Cdp = cdp): Promise<void> {
  if (!BILDER) return;
  const vorher = await evaluieren<string>(cdp, `return app.vault.getConfig("theme") ?? "obsidian";`).catch(() => "obsidian");
  try {
    mkdirSync(BILDER, { recursive: true });
    for (const [thema, kurz] of [["moonstone", "hell"], ["obsidian", "dunkel"]]) {
      await evaluieren(cdp, `app.changeTheme(${JSON.stringify(thema)}); return true;`);
      await warte(600);
      writeFileSync(join(BILDER, `${name}-${kurz}.png`), await capture(ziel));
    }
  } catch (e) {
    console.log(`  Bild ${name} nicht aufgenommen: ${String(e)}`);
  } finally {
    await evaluieren(cdp, `app.changeTheme(${JSON.stringify(vorher)}); return true;`).catch(() => undefined);
    await warte(300);
  }
}

// ── Renderer-Helfer ─────────────────────────────────────────────────────────────────────

/** Auswertung im Renderer. Der Ausdruck läuft in einem async-Funktionsrumpf — `return` nötig. */
async function evaluieren<T>(cdp: Cdp, ausdruck: string): Promise<T> {
  return cdp.evaluate<T>(ausdruck);
}

/**
 * Fenster neu laden — **mit Beleg**, dass es passiert ist.
 *
 * Ohne Beleg ist der Fehlerausgang grün, nicht rot: antwortet nach dem `reload`-Befehl noch
 * der alte Renderer, sieht die Probe den Neustart nie und misst trotzdem etwas Plausibles.
 * Die Marke unten überlebt den Übergang nicht — erst ihr Verschwinden *plus* ein wieder
 * geladenes Plugin gilt als vollzogen (Lektion `_docs/LESSONS.md` 2026-09-02).
 */
async function neuLaden(cdp: Cdp, marke: string): Promise<void> {
  await evaluieren(
    cdp,
    `window.__smokeMarke = ${JSON.stringify(marke)}; app.commands.executeCommandById("app:reload"); return true;`,
  );
  const frist = Date.now() + 60_000;
  while (Date.now() < frist) {
    const zustand = await evaluieren<{ marke: string | null; geladen: boolean }>(
      cdp,
      `return {
         marke: window.__smokeMarke ?? null,
         geladen: !!app?.plugins?.plugins?.[${JSON.stringify(PLUGIN_ID)}],
       };`,
    ).catch(() => ({ marke: marke, geladen: false }));
    if (zustand.marke === null && zustand.geladen) {
      await evaluieren(cdp, `await new Promise(r => app.workspace.onLayoutReady(r)); return true;`);
      // Das Startup-Gate hängt an `onLayoutReady`; erst danach steht fest, ob die Ansicht
      // von selbst aufgeht. Eine Messung direkt am Ereignis misst das Rennen mit.
      await warte(1500);
      // Der Fokus überlebt den Neustart nicht zuverlässig, und ein nicht fokussiertes
      // Fenster rendert verzögert: die Sidebar wurde danach mit 24 statt 300 px gemessen.
      await requireVisible(cdp);
      return;
    }
    await warte(500);
  }
  throw new Error(`Neustart „${marke}“ nicht belegt: Marke blieb stehen oder Plugin lud nicht`);
}

function warte(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/** Sichtbare Meldungen des Prüflings — gehört an jeden roten Punkt (CORE-TEST-14). */
async function klartext(cdp: Cdp): Promise<string> {
  const text = await evaluieren<string>(
    cdp,
    `const v = app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)})[0]?.view;
     const inhalt = v?.containerEl?.querySelector(".view-content")?.innerText ?? "(keine Ansicht)";
     const toasts = [...document.querySelectorAll(".notice")].map(n => n.innerText).join(" | ");
     return inhalt.replace(/\\n/g, " · ") + (toasts ? "  [Meldungen: " + toasts + "]" : "");`,
  ).catch(() => "(Klartext nicht lesbar)");
  return text.slice(0, 300);
}

/** Cockpit öffnen und die View-Instanz zurückgeben — Existenz vor Eigenschaft. */
async function cockpitOeffnen(cdp: Cdp): Promise<void> {
  await evaluieren(cdp, `app.commands.executeCommandById("${PLUGIN_ID}:open-cockpit"); return true;`);
  await warte(1200);
}

async function cockpitSchliessen(cdp: Cdp): Promise<void> {
  await evaluieren(
    cdp,
    `app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)}).forEach(l => l.detach());
     await app.workspace.saveLayout();
     return true;`,
  );
}

/**
 * Wartet, bis das **gespeicherte** Layout die Ansicht nicht mehr führt.
 *
 * Eine Sidebar-Leaf taucht nach einem Neustart auf zwei Wegen auf: durch das Startup-Gate
 * des Plugins *oder* durch Obsidians Layout-Gedächtnis (`workspace.json`). Wer nur den
 * ersten meint, muss den zweiten vorher ausschließen — sonst misst der Prüfpunkt die
 * Wiederherstellung und ist rot, obwohl das Gate korrekt arbeitet. `requestSaveLayout()`
 * genügt dafür nicht: es ist entprellt und war beim Neustart noch nicht durch.
 */
async function layoutOhneAnsichtGespeichert(cdp: Cdp): Promise<boolean> {
  const frist = Date.now() + 15_000;
  while (Date.now() < frist) {
    const drin = await evaluieren<boolean>(
      cdp,
      `const roh = await app.vault.adapter.read(app.vault.configDir + "/workspace.json");
       return roh.includes(${JSON.stringify(VIEW_TYPE)});`,
    );
    if (!drin) return true;
    await warte(500);
  }
  return false;
}

// ── Gegenstellen, die der Treiber selbst herstellt ──────────────────────────────────────

/** Port, auf dem niemand lauscht → `ECONNREFUSED`, ein Lauf endet in Millisekunden. */
const TOTER_PORT = 9;

/**
 * Nimmt die Verbindung an und sendet **nie** etwas: der Lauf hängt in seiner Frist und ist
 * damit lang genug, um die Lauf-Anzeige zu messen. `schliessen()` beendet ihn sofort.
 */
function schweigeServer(): Promise<{ port: number; schliessen: () => void }> {
  return new Promise((resolve, reject) => {
    const sockets: { destroy: () => void }[] = [];
    const server: Server = createServer((socket) => {
      sockets.push(socket);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const adresse = server.address();
      if (adresse === null || typeof adresse === "string") {
        reject(new Error("Schweige-Server lieferte keine Portnummer"));
        return;
      }
      resolve({
        port: adresse.port,
        schliessen: () => {
          for (const s of sockets) s.destroy();
          server.close();
        },
      });
    });
  });
}

// ── Testkonto ───────────────────────────────────────────────────────────────────────────

/**
 * Legt das Testkonto an bzw. richtet es auf eine Gegenstelle aus.
 *
 * Bewusst über die Plugin-API und `persist()` statt über einen Dateitausch: so läuft
 * derselbe Reparatur- und Serialisierungspfad wie im Normalbetrieb. Die Sicherung der
 * `data.json` steht trotzdem — `persist()` schreibt die Datei.
 */
async function testkontoSetzen(cdp: Cdp, port: number): Promise<void> {
  await evaluieren(
    cdp,
    `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
     const id = ${JSON.stringify(SMOKE_ACCOUNT_ID)};
     const konto = {
       id, label: "GUI-Smoke Testkonto",
       imap: { host: "127.0.0.1", port: ${String(port)}, tls: "implicit" },
       smtp: { host: "127.0.0.1", port: ${String(port)}, tls: "implicit" },
       username: "smoke@example.invalid", secretId: "mailstone-" + id,
       identities: [], defaultIdentityId: "",
       folders: { inbox: "INBOX", allowlist: "Vault", archive: "Archive", sent: "Sent" },
       // sync.enabled muss AN sein: "Alle synchronisieren" arbeitet nur ueber Konten mit
       // aktivierter Synchronisierung — der Pruefling sagt das im Klartext, wenn keines da
       // ist. Das Intervall ist absichtlich riesig: ein nie gelaufenes Konto ist sofort
       // faellig, danach aber fuer Stunden nicht mehr, und der Scheduler funkt nicht in
       // die Messung von V3a.
       sync: { enabled: true, intervalMin: 6000 },
     };
     p.settings.accounts = [konto];
     // Ohne hinterlegtes Passwort bricht der Lauf VOR dem Verbindungsaufbau ab — die
     // Gegenstelle wird dann nie erreicht und die Lauf-Anzeige ist nur Millisekunden da.
     app.secretStorage.setSecret(konto.secretId, "gui-smoke-kein-echtes-passwort");
     await p.saveSettings();
     return true;`,
  );
  await warte(400);
}

// ── Prüfpunkte ──────────────────────────────────────────────────────────────────────────

async function v4_genauEinViewType(cdp: Cdp): Promise<void> {
  const typen = await evaluieren<string[]>(
    cdp,
    `return Object.keys(app.viewRegistry.viewByType).filter(t => /mail/i.test(t));`,
  );
  pruefe("V4",
    typen.length === 1 && typen[0] === VIEW_TYPE,
    typen.length === 0 ? "kein View-Type registriert — registerView lief nicht" : typen.join(", "),
  );
}

async function v8_kommandoname(cdp: Cdp): Promise<void> {
  const name = await evaluieren<string | null>(
    cdp,
    `return app.commands.commands[${JSON.stringify(PLUGIN_ID + ":open-cockpit")}]?.name ?? null;`,
  );
  // Der Defekt, den dieser Punkt fängt, hieß „Mailstone: Mailstone“: ein Kommandoname, der
  // nur den Plugin-Namen wiederholt. Geprüft wird deshalb, dass hinter dem Präfix etwas
  // anderes steht — nicht der genaue Wortlaut, der übersetzbar bleibt.
  const rumpf = (name ?? "").replace(/^Mailstone:\s*/i, "").trim();
  pruefe("V8",
    name !== null && rumpf.length > 0 && !/^mailstone$/i.test(rumpf),
    name === null ? "Kommando open-cockpit nicht registriert" : `„${name}“`,
  );
}

/** UI-STANDARD §11 (Ausnahme Johannes 2026-12-23): der Haupt-Oeffner jeder App mit Seitenansicht heisst „Open sidebar“; die Ansicht behaelt
 *  ihren Gegenstand-Titel. Gelesen am registrierten Befehl und an `getDisplayText()` einer offenen Ansicht, nicht am Wortlaut im Quelltext. */
async function v26_oeffnerNenntAnsichtstitel(cdp: Cdp): Promise<void> {
  await cockpitOeffnen(cdp);
  const r = await pollUntil<{ name: string; titel: string }>(
    cdp,
    `const leaf = app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)})[0];
     const name = app.commands.commands[${JSON.stringify(PLUGIN_ID + ":open-cockpit")}]?.name ?? null;
     if (!leaf || !name) return null;
     return { name, titel: leaf.view.getDisplayText() };`,
    5000, 200,
  );
  if (r === null) { nichtErreicht("V26", "Ansicht oder Befehl open-cockpit nicht gefunden"); return; }
  const rumpf = r.name.replace(/^Mailstone:\s*/i, "").trim();
  const titel = r.titel.trim().toLowerCase();
  pruefe("V26", titel !== "mailstone" && rumpf === "Open sidebar", `Befehl „${r.name}“, Ansichtstitel „${r.titel}“`);
  await cockpitSchliessen(cdp);
}

/** Ordner, den V25 im Suchdialog erwartet; der Punkt legt ihn an und raeumt ihn wieder ab. */
const IMPORT_ORDNER = "gui-smoke-import-ordner";

/** K12 (Welle 39): der Befehl „.eml-Dateien aus einem Vault-Ordner importieren“ fragt den Ordner in Obsidians Suchdialog (`pickFolder`,
 *  `.prompt` mit `.suggestion-item`), der Platzhalter ist der bisherige Feldtext, und ein Abbruch (Escape) importiert nichts. Der Altdialog
 *  (`FolderPromptModal`) war ein `.modal` mit Textfeld und Knoepfen, kein `.prompt`: er macht den Punkt rot. */
async function v25_importOrdnerDialog(cdp: Cdp): Promise<void> {
  await evaluieren(cdp, `if (!app.vault.getFolderByPath(${JSON.stringify(IMPORT_ORDNER)})) await app.vault.createFolder(${JSON.stringify(IMPORT_ORDNER)}); return true;`);
  try {
    const vorher = await evaluieren<number>(cdp, `return app.vault.getMarkdownFiles().length;`);
    await evaluieren(cdp, `app.commands.executeCommandById(${JSON.stringify(PLUGIN_ID + ":import-eml-folder")}); return true;`);
    const dialog = await pollUntil<{ platzhalter: string; eintraege: string[]; altdialog: boolean }>(
      cdp,
      `const p = activeDocument.querySelector(".prompt");
       if (!p) return null;
       const items = [...p.querySelectorAll(".suggestion-item")].map((e) => e.textContent ?? "");
       if (items.length === 0) return null;
       return { platzhalter: p.querySelector("input")?.getAttribute("placeholder") ?? "", eintraege: items, altdialog: !!activeDocument.querySelector(".modal .setting-item input[type=text]") };`,
      5000, 200,
    );
    if (dialog === null) { pruefe("V25", false, "kein Suchdialog (.prompt mit Eintraegen) binnen 5 s"); return; }
    // Der Suchdialog ist `.prompt` in einem `.modal-container`, kein `.modal`: der Brücken-Baustein `schliesseDialog` sieht ihn nicht (Lauf
    // 2026-12-01: „Escape nicht gesendet“, der offene Dialog liess die folgenden Punkte rot). Geschlossen wird wie ein Nutzer: Klick auf den
    // Hintergrund, sonst Escape am Suchfeld.
    const zu = await evaluieren<{ weg: string }>(
      cdp,
      `const c = activeDocument.querySelector(".modal-container .prompt")?.closest(".modal-container");
       if (!c) return { weg: "schon zu" };
       const bg = c.querySelector(".modal-bg");
       if (bg) { bg.click(); return { weg: "Hintergrund" }; }
       c.querySelector("input")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true }));
       return { weg: "Escape" };`,
    );
    const geschlossen = await pollUntil<boolean>(cdp, `return !activeDocument.querySelector(".prompt");`, 3000, 100);
    if (geschlossen !== true) await schliesseDialog(cdp, { escapeRueckfall: true }).catch(() => undefined);
    // Der Abbruch meldet sich eine Makroaufgabe nach onClose; danach darf keine Notiz entstanden sein.
    await warte(500);
    const nachher = await evaluieren<number>(cdp, `return app.vault.getMarkdownFiles().length;`);
    const offen = await evaluieren<boolean>(cdp, `return !!activeDocument.querySelector(".prompt");`);
    const ok = dialog.platzhalter === "Vault folder containing .eml files" && dialog.eintraege.includes(IMPORT_ORDNER) && !dialog.altdialog && !offen && nachher === vorher;
    pruefe("V25", ok, `Platzhalter „${dialog.platzhalter}“, ${String(dialog.eintraege.length)} Ordner (${IMPORT_ORDNER} ${dialog.eintraege.includes(IMPORT_ORDNER) ? "dabei" : "fehlt"}), geschlossen über ${zu.weg}, danach offen: ${String(offen)}, Notizen ${String(vorher)} → ${String(nachher)}`);
  } finally {
    await evaluieren(cdp, `const f = app.vault.getFolderByPath(${JSON.stringify(IMPORT_ORDNER)}); if (f && f.children.length === 0) await app.vault.delete(f); return true;`).catch(() => undefined);
  }
}

async function v3_ribbonOeffnetNurUndPaletteLaeuft(cdp: Cdp): Promise<void> {
  await cockpitSchliessen(cdp);
  const vorher = await laufStand(cdp);

  const geklickt = await ribbonKlicken(cdp);
  if (!geklickt) {
    for (const id of ["V3a", "V3b"] as const) nichtErreicht(id, "Ribbon-Symbol nicht im DOM gefunden");
    return;
  }
  await warte(2500);
  const nachRibbon = await laufStand(cdp);
  const leaves = await evaluieren<number>(
    cdp,
    `return app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)}).length;`,
  );
  pruefe("V3a",
    leaves === 1 && nachRibbon === vorher,
    leaves !== 1
      ? `Ansicht nicht geöffnet (${String(leaves)} Leaves) — ${await klartext(cdp)}`
      : nachRibbon !== vorher
        ? `Ribbon hat einen Lauf gestartet (${String(vorher)} → ${String(nachRibbon)})`
        : `Leaves 0 → 1, Lauf-Zeitstempel unverändert`,
  );

  // Gegenprobe: die Befehlspalette startet weiterhin einen Lauf. Ohne sie wäre V3a auch
  // dann grün, wenn Läufe generell nicht mehr anlaufen.
  await evaluieren(cdp, `app.commands.executeCommandById("${PLUGIN_ID}:sync-mailbox"); return true;`);
  const nachPalette = await warteAufNeuenLauf(cdp, nachRibbon, 20_000);
  pruefe("V3b",
    nachPalette !== null,
    nachPalette === null
      ? `kein neuer Lauf binnen 20 s — ${await klartext(cdp)}`
      : `Lauf-Zeitstempel ${String(nachRibbon)} → ${String(nachPalette)}`,
  );
}

/** Zeitstempel des letzten Laufs für das Testkonto, oder `null` wenn es noch keinen gab. */
async function laufStand(cdp: Cdp): Promise<number | null> {
  return evaluieren<number | null>(
    cdp,
    `return app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].runState?.[${JSON.stringify(SMOKE_ACCOUNT_ID)}]?.at ?? null;`,
  );
}

/**
 * Wartet, bis kein Lauf mehr arbeitet (`busy` leer).
 *
 * Der Vorgaenger fragte „gibt es schon einen Lauf?" — und war damit sofort zufrieden,
 * waehrend der haengende Lauf weiterlief. Sein spaeterer Abschluss landete dann im
 * naechsten Pruefpunkt und wurde dort dem Ribbon-Klick zugerechnet: ein roter Punkt mit
 * einer Ursache aus einem anderen Abschnitt.
 */
async function laufBeendet(cdp: Cdp, frist: number): Promise<boolean> {
  const ende = Date.now() + frist;
  while (Date.now() < ende) {
    const beschaeftigt = await evaluieren<number>(
      cdp,
      `return Object.keys(app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].busy ?? {}).length;`,
    );
    if (beschaeftigt === 0) return true;
    await warte(300);
  }
  return false;
}

async function warteAufNeuenLauf(cdp: Cdp, vorher: number | null, frist: number): Promise<number | null> {
  const ende = Date.now() + frist;
  while (Date.now() < ende) {
    const jetzt = await laufStand(cdp);
    if (jetzt !== null && jetzt !== vorher) return jetzt;
    await warte(300);
  }
  return null;
}

async function ribbonKlicken(cdp: Cdp): Promise<boolean> {
  const ausdruck = `document.querySelector(".side-dock-ribbon-action[aria-label=\\"${RIBBON_TITEL}\\"]")`;
  const da = await evaluieren<boolean>(cdp, `return !!${ausdruck};`);
  if (!da) return false;
  // Echter Mausklick statt `element.click()`: ein synthetischer Klick trägt `isTrusted:false`
  // und läuft an Host-Pfaden vorbei, die an echten Zeigereingaben hängen.
  await clickReal(cdp, ausdruck, 150);
  return true;
}

async function v2_knopfPosition(cdp: Cdp): Promise<void> {
  const messung = await evaluieren<{ da: boolean; w: number; h: number; imInhalt: boolean } | null>(
    cdp,
    `const v = app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)})[0]?.view;
     const inhalt = v?.containerEl?.querySelector(".view-content");
     if (!inhalt) return null;
     const knopf = inhalt.querySelector(".mailstone-cockpit-sync-all");
     if (!knopf) return { da: false, w: 0, h: 0, imInhalt: false };
     const r = knopf.getBoundingClientRect(), i = inhalt.getBoundingClientRect();
     return { da: true, w: Math.round(r.width), h: Math.round(r.height),
              imInhalt: r.top >= i.top - 1 && r.bottom <= i.bottom + 1 && r.width > 0 && r.height > 0 };`,
  );
  pruefe("V2",
    messung !== null && messung.da && messung.imInhalt,
    messung === null
      ? "keine Ansicht offen"
      : !messung.da
        ? "Knopf nicht im DOM"
        : `${String(messung.w)}×${String(messung.h)} px, innerhalb der view-content: ${String(messung.imInhalt)}`,
  );
}

async function v1_sichtbarBeimErstoeffnen(cdp: Cdp): Promise<void> {
  // Die Szene: rechte Leiste eingeklappt, keine Ansicht im Layout, Startup-Gate aus. Erst so
  // misst der Ribbon-Klick das Erstöffnen und nicht eine Wiederherstellung aus dem Layout.
  await startupGateSetzen(cdp, false);
  await cockpitSchliessen(cdp);
  await evaluieren(cdp, `app.workspace.rightSplit.collapse(); await app.workspace.saveLayout(); return true;`);
  if (!(await layoutOhneAnsichtGespeichert(cdp))) {
    nichtErreicht("V5a", "Vorbedingung nicht herstellbar: workspace.json führt die Ansicht weiter");
    return;
  }
  await neuLaden(cdp, "v1");

  const vorher = await evaluieren<{ leaves: number; eingeklappt: boolean }>(
    cdp,
    `return { leaves: app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)}).length,
              eingeklappt: !!app.workspace.rightSplit.collapsed };`,
  );
  // Zugleich die erste Hälfte des Startup-Gates: mit `openSidebarOnStartup: false` bleibt zu.
  pruefe("V5a",
    vorher.leaves === 0 && vorher.eingeklappt,
    `Leaves ${String(vorher.leaves)}, rechte Leiste eingeklappt: ${String(vorher.eingeklappt)}`,
  );

  if (!(await ribbonKlicken(cdp))) {
    nichtErreicht("V1", "Ribbon-Symbol nicht im DOM gefunden");
    return;
  }
  await breiteStabil(cdp);
  const messung = await evaluieren<{ da: boolean; w: number; h: number; offen: boolean; leiste: number }>(
    cdp,
    `const v = app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)})[0]?.view;
     const leiste = Math.round(app.workspace.rightSplit.containerEl?.getBoundingClientRect().width ?? 0);
     const inhalt = v?.containerEl?.querySelector(".view-content");
     if (!inhalt) return { da: false, w: 0, h: 0, offen: !app.workspace.rightSplit.collapsed, leiste };
     const r = inhalt.getBoundingClientRect();
     return { da: true, w: Math.round(r.width), h: Math.round(r.height),
              offen: !app.workspace.rightSplit.collapsed, leiste };`,
  );
  // Der Fallstrick ist nicht „Element fehlt“, sondern „Element hat null Pixel“: das Kommando
  // meldet Erfolg, der Klick tut sichtbar nichts (REGISTRY § UI).
  // Nicht „mehr als null Pixel“, sondern „füllt die Seitenleiste“: ein Blatt von 24 px in
  // einer 300 px breiten Leiste besteht jede Schwelle über null und ist trotzdem unsichtbar.
  const fuelltLeiste = messung.leiste > 0 && messung.w >= messung.leiste - 40;
  pruefe("V1",
    messung.da && messung.offen && messung.h > 0 && fuelltLeiste,
    messung.da
      ? `${String(messung.w)}×${String(messung.h)} px in einer ${String(messung.leiste)} px breiten Leiste, offen: ${String(messung.offen)}` +
        (fuelltLeiste ? "" : " — die Ansicht füllt die Seitenleiste nicht")
      : `keine Ansicht nach dem Ribbon-Klick — ${await klartext(cdp)}`,
  );
}

/**
 * Wartet, bis die Breite der Ansicht zweimal hintereinander gleich ist.
 *
 * Die Seitenleiste klappt animiert auf. Wer direkt nach dem Klick misst, liest einen
 * Zwischenwert — gemessen wurden 24 px, wo 300 px stehen. Der Punkt bleibt dabei gruen
 * (24 > 0) und behauptet Sichtbarkeit fuer ein Blatt, das noch keine hat.
 */
async function breiteStabil(cdp: Cdp): Promise<void> {
  let vorherige = -1;
  const frist = Date.now() + 8000;
  while (Date.now() < frist) {
    const w = await evaluieren<number>(
      cdp,
      `const v = app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)})[0]?.view;
       const r = v?.containerEl?.querySelector(".view-content")?.getBoundingClientRect();
       return r ? Math.round(r.width) : 0;`,
    );
    if (w > 0 && w === vorherige) return;
    vorherige = w;
    await warte(400);
  }
}

async function v5b_startupGateAn(cdp: Cdp): Promise<void> {
  await startupGateSetzen(cdp, true);
  await cockpitSchliessen(cdp);
  await evaluieren(cdp, `app.workspace.rightSplit.collapse(); await app.workspace.saveLayout(); return true;`);
  if (!(await layoutOhneAnsichtGespeichert(cdp))) {
    nichtErreicht("V5b", "Vorbedingung nicht herstellbar: workspace.json führt die Ansicht weiter");
    return;
  }
  await neuLaden(cdp, "v5b");
  await breiteStabil(cdp);

  const messung = await evaluieren<{ leaves: number; w: number; h: number }>(
    cdp,
    `const v = app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)})[0]?.view;
     const r = v?.containerEl?.querySelector(".view-content")?.getBoundingClientRect();
     return { leaves: app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)}).length,
              w: r ? Math.round(r.width) : 0, h: r ? Math.round(r.height) : 0 };`,
  );
  pruefe("V5b",
    messung.leaves === 1 && messung.w > 0 && messung.h > 0,
    messung.leaves === 1
      ? `${String(messung.w)}×${String(messung.h)} px`
      : `${String(messung.leaves)} Leaves nach onLayoutReady — ${await klartext(cdp)}`,
  );
}

async function startupGateSetzen(cdp: Cdp, an: boolean): Promise<void> {
  await evaluieren(
    cdp,
    `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
     p.settings.openSidebarOnStartup = ${String(an)};
     await p.saveSettings();
     return true;`,
  );
  await warte(400);
}

async function v6_registerUeberlebtNeustart(cdp: Cdp, datenDatei: string): Promise<void> {
  const vorher = await laufStand(cdp);
  if (vorher === null) {
    nichtErreicht("V6", "vor dem Neustart gab es keinen Lauf zu merken");
    return;
  }
  // Erst gegen die Datei prüfen, dann gegen den Speicher: `persist()` kann im Objekt wirken,
  // ohne die Datei zu ändern — dann räumt der Smoke sichtbar auf und die Platte bleibt alt.
  const aufPlatte = JSON.parse(readFileSync(datenDatei, "utf8")) as Record<string, unknown>;
  const schluessel = Object.keys(aufPlatte);
  const nebeneinander = ["settings", "zoneHashes", "uidCache", "runState"].every((k) => schluessel.includes(k));
  // Hat sich nur der Zeitpunkt des Abgleichs geändert, schreibt die App höchstens stündlich: nach dem
  // Neustart gilt der Stand der Datei, und der darf bis zu eine Stunde hinter dem Speicher liegen.
  const platte = (aufPlatte.runState as Record<string, { at?: number }> | undefined)?.[SMOKE_ACCOUNT_ID]?.at ?? null;
  const imFenster = platte !== null && platte <= vorher && vorher - platte < 60 * 60_000;

  await neuLaden(cdp, "v6");
  const nachher = await laufStand(cdp);
  pruefe("V6",
    nachher === platte && imFenster && nebeneinander,
    nachher !== platte || !imFenster
      ? `Speicher ${String(vorher)}, Datei ${String(platte)}, nach Neustart ${String(nachher)} — Register nicht wiederhergestellt`
      : `Zeitstempel der Datei ${String(platte)} wiederhergestellt (${String(vorher - platte)} ms hinter dem Speicher); data.json führt ${schluessel.join(", ")}`,
  );
}

async function v7_kaputtesRegisterKipptDenStartNicht(cdp: Cdp, datenDatei: string): Promise<void> {
  const zeilen: string[] = [];
  await cdp.mitschnitt((z) => zeilen.push(z));

  const roh = JSON.parse(readFileSync(datenDatei, "utf8")) as Record<string, unknown>;
  roh.runState = "kaputt";
  writeFileSync(datenDatei, JSON.stringify(roh, null, 2));
  await neuLaden(cdp, "v7");
  await cockpitOeffnen(cdp);

  const zustand = await evaluieren<{ geladen: boolean; register: string; text: string }>(
    cdp,
    `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
     const v = app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)})[0]?.view;
     return { geladen: !!p, register: JSON.stringify(p?.runState ?? null),
              text: v?.containerEl?.querySelector(".view-content")?.innerText ?? "" };`,
  );
  const eigene = zeilen.filter((z) => /mailstone/i.test(z));
  // Zulässig ist mehr als ein Ausgang: das Register wird leer, ODER es fällt auf einen
  // brauchbaren Ersatz zurück. Falsch ist allein, dass der Start kippt oder laut scheitert.
  const registerRepariert = zustand.register === "{}" || zustand.register === "null";
  pruefe("V7",
    zustand.geladen && registerRepariert && eigene.length === 0,
    !zustand.geladen
      ? "Plugin lud nach dem Neustart nicht"
      : eigene.length > 0
        ? `Konsole meldet: ${eigene.slice(0, 2).join(" | ")}`
        : `runState → ${zustand.register}, Ansicht sagt „${zustand.text.replace(/\n/g, " · ").slice(0, 90)}", 0 Konsolenmeldungen`,
  );
}

async function v10_laufAnzeige(cdp: Cdp, schweigePort: number, schliessen: () => void): Promise<void> {
  await testkontoSetzen(cdp, schweigePort);
  await cockpitOeffnen(cdp);

  // Ein Lauf ist unter einer Sekunde durch, wenn die Gegenstelle sofort ablehnt — ein Blick
  // „während des Laufs“ verpasst die Anzeige dann und meldete fälschlich Stillstand. Deshalb
  // eine Abtastung über den ganzen Vorgang statt einer Stichprobe.
  await evaluieren(
    cdp,
    `const c = app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)})[0].view.containerEl.querySelector(".view-content");
     window.__smokeProben = [];
     window.__smokeTakt = setInterval(() => {
       const kopf = c.querySelector(".mailstone-cockpit-head");
       const zeile = c.querySelector(".mailstone-cockpit-row");
       const symbole = [...c.querySelectorAll("svg")].map(s => ({
         cls: String(s.getAttribute("class") || ""),
         imKopf: !!kopf && kopf.contains(s),
         inZeile: !!zeile && zeile.contains(s) && !(kopf && kopf.contains(s)),
         anim: getComputedStyle(s).animationName,
       }));
       window.__smokeProben.push({ symbole, zeilenStatus: zeile?.querySelector(".mailstone-cockpit-status")?.className ?? null });
     }, 20);
     return true;`,
  );

  await clickReal(cdp, `document.querySelector(".mailstone-cockpit-sync-all")`, 150);
  await warte(2500);

  const messung = await evaluieren<{
    proben: number;
    mitSymbol: number;
    imKopf: number;
    inZeile: number;
    hoechstensEines: boolean;
    animationen: string[];
  }>(
    cdp,
    `clearInterval(window.__smokeTakt);
     const p = window.__smokeProben ?? [];
     const mit = p.filter(f => f.symbole.some(s => /loader/.test(s.cls)));
     return {
       proben: p.length,
       mitSymbol: mit.length,
       imKopf: mit.filter(f => f.symbole.some(s => /loader/.test(s.cls) && s.imKopf)).length,
       inZeile: mit.filter(f => f.symbole.some(s => /loader/.test(s.cls) && s.inZeile)).length,
       hoechstensEines: mit.every(f => f.symbole.filter(s => /loader/.test(s.cls)).length <= 1),
       animationen: [...new Set(mit.flatMap(f => f.symbole.filter(s => /loader/.test(s.cls)).map(s => s.anim)))],
     };`,
  );

  // Eine Abtastung mit zu wenigen Proben hat den Vorgang nicht beobachtet, sondern
  // gestreift — dann ist der Punkt ungueltig, nicht bestanden.
  const GENUG_PROBEN = 40;
  const sichtbar = messung.mitSymbol > 0;
  const nurImKopf = messung.imKopf === messung.mitSymbol && messung.inZeile === 0;
  const bewegtSich = messung.animationen.some((a) => a !== "none" && a !== "");
  pruefe("V10",
    messung.proben >= GENUG_PROBEN && sichtbar && nurImKopf && messung.hoechstensEines && bewegtSich,
    messung.proben < GENUG_PROBEN
      ? `nur ${String(messung.proben)} Proben in 2,5 s (erwartet >${String(GENUG_PROBEN)}) — das Fenster hatte keinen Fokus, ` +
        `Chromium drosselt dann die Timer. Die Messung ist ungueltig, nicht bestanden.`
      : !sichtbar
      ? `kein loader-Symbol in ${String(messung.proben)} Proben — ${await klartext(cdp)}`
      : `${String(messung.mitSymbol)}/${String(messung.proben)} Proben mit Symbol, davon ${String(messung.imKopf)} in der Kopfzeile / ` +
        `${String(messung.inZeile)} in der Kontozeile, höchstens eines gleichzeitig: ${String(messung.hoechstensEines)}, ` +
        `animation-name: ${messung.animationen.join(",") || "(keine)"}`,
  );

  // Gegenstelle schließen: der hängende Lauf bekommt seinen Abbruch und endet sofort,
  // statt den Busy-Guard bis zur 30-s-Frist zu blockieren.
  schliessen();
  await laufBeendet(cdp, 35_000);
  await evaluieren(cdp, `delete window.__smokeProben; delete window.__smokeTakt; return true;`);
}

/**
 * Aktiver Tab im Einstellungs-**Fenster** (Obsidian ab 1.13).
 *
 * Der Fenstertitel ist lokalisiert und taugt nicht zur Auswahl — die Brücke unterscheidet
 * die Art deshalb an `window.app`. Gelesen wird das DOM des Fensters, nicht `app.setting`.
 */
async function aktiverEinstellungsTab(): Promise<string | null> {
  // Das Fenster wird durch den Klick neu erzeugt und steht nicht sofort in `/json/list` —
  // ein einzelner Blick ist ein Rennen, kein Prüfpunkt.
  let fenster = null;
  const frist = Date.now() + 12_000;
  while (fenster === null && Date.now() < frist) {
    fenster = await attachTo("settings", PORT, VAULT).catch(() => null);
    if (fenster === null) await warte(700);
  }
  if (!fenster) return null;
  try {
    return await fenster.evaluate<string | null>(
      `const aktiv = document.querySelector(".vertical-tab-nav-item.is-active");
       return aktiv ? aktiv.textContent : null;`,
    );
  } finally {
    fenster.close();
  }
}

async function v9_einstellungenOeffnenTrifftDenEigenenTab(cdp: Cdp): Promise<void> {
  // Der CTA erscheint nur ohne Konto — das ist zugleich der Empty-State-Prüfpunkt.
  await evaluieren(
    cdp,
    `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
     p.settings.accounts = []; await p.saveSettings(); return true;`,
  );
  await neuLaden(cdp, "v9");
  await cockpitOeffnen(cdp);

  // Einstieg ueber einen PLUGIN-EIGENEN Anker. Der naheliegende Weg — „der erste Knopf in
  // der Ansicht, der nicht `sync-all` ist" — traf Obsidians eigenen `view-action`-Knopf im
  // Kopf der Leaf: der Klick ging ins Leere, und der Punkt meldete einen Plugin-Defekt.
  const ctaAusdruck = `document.querySelector(".mailstone-cockpit-empty button")`;
  const ctaDa = await evaluieren<boolean>(cdp, `return !!${ctaAusdruck};`);
  if (!ctaDa) {
    pruefe("V9", false, `kein CTA im leeren Cockpit — ${await klartext(cdp)}`);
    return;
  }

  // Vorbelegung: einen FREMDEN Tab aktiv machen. Ohne sie wäre der Punkt auch dann grün,
  // wenn der CTA die Einstellungen bloß öffnet und der eigene Tab zufällig oben steht.
  await evaluieren(cdp, `app.setting.open(); app.setting.openTabById("appearance"); return true;`);
  await warte(1500);
  await schliesseEinstellungen(cdp);
  await warte(800);

  await clickReal(cdp, ctaAusdruck, 150);
  await warte(2000);

  // Ab Obsidian 1.13 sind die Einstellungen ein eigenes FENSTER. `app.setting.activeTab`
  // im Workspace-Renderer ist dort `null` — der Punkt las damit nicht den Tab, sondern die
  // Abwesenheit des Modals, und war rot bei intaktem Prüfling.
  const aktiv = await aktiverEinstellungsTab();
  // Verglichen wird der Anzeigename des Tabs (das Fenster-DOM führt keine Id). Er ist
  // lokalisiert, der Plugin-Name aber nicht — „Mailstone" steht in jeder Sprache dort.
  const eigener = aktiv !== null && /mailstone/i.test(aktiv);
  pruefe("V9",
    eigener,
    aktiv === null
      ? "kein Einstellungs-Fenster gefunden — öffnete der CTA die Einstellungen überhaupt?"
      : `aktiver Tab: „${aktiv}“${/darstellung|appearance/i.test(aktiv) ? " — der CTA hat den Tab nicht gewechselt" : ""}`,
  );
  await schliesseEinstellungen(cdp);
}

/** V9b · Hilfe-Zeile (UI-STANDARD §8): die ERSTE Zeile des Einstellungs-Tabs traegt einen Text-Knopf
 *  und den Icon-Knopf (`bug`, Tooltip als Name). Gemessen wird Position und Bedienung, nicht der
 *  Wortlaut — sprachfrei, damit der Punkt in einer EN- und einer DE-Instanz laeuft. */
async function v9b_hilfeZeile(cdp: Cdp): Promise<void> {
  await evaluieren(cdp, `app.setting.open(); app.setting.openTabById(${JSON.stringify(PLUGIN_ID)}); return true;`);
  await warte(1800);
  let fenster = null;
  const frist = Date.now() + 12_000;
  while (fenster === null && Date.now() < frist) {
    fenster = await attachTo("settings", PORT, VAULT).catch(() => null);
    if (fenster === null) await warte(700);
  }
  if (!fenster) {
    nichtErreicht("V9b", "kein Einstellungs-Fenster gefunden");
    return;
  }
  try {
    const hilfe = await fenster.evaluate<{ name: string; knoepfe: number; icon: string | null } | null>(
      `const erste = document.querySelector(".setting-item");
       if (!erste) return null;
       return {
         name: erste.querySelector(".setting-item-name")?.textContent?.trim() ?? "",
         knoepfe: erste.querySelectorAll("button").length,
         icon: erste.querySelector(".extra-setting-button")?.getAttribute("aria-label") ?? null,
       };`,
    );
    pruefe(
      "V9b",
      hilfe !== null && hilfe.name !== "" && hilfe.knoepfe === 1 && !!hilfe.icon,
      hilfe ? `erste Zeile „${hilfe.name}“ · Text-Knöpfe ${hilfe.knoepfe} · Icon „${hilfe.icon ?? "keiner"}“` : "kein Settings-DOM",
    );
  } finally {
    fenster.close();
    await schliesseEinstellungen(cdp);
  }
}

// ── Posteingang (Hub-Tabs: Cockpit / Inbox) ────────────────────────────────────────────
//
// Diese drei Punkte pruefen Verdrahtung wie die zehn davor — nicht Postfach-Logik (dafuer
// die Integrationstests der App im Kit gegen den erweiterten Fake-IMAP).
//
// Seit dem Nachlade-Fix (I2, Abschluss-Review) laedt der Tab sich beim ERSTEN
// Sichtbarwerden von selbst — ist zu diesem Zeitpunkt das Testkonto mit dem toten Port
// (TOTER_PORT) gesetzt, versucht `laden()` tatsaechlich eine Verbindung dorthin (die sofort
// mit ECONNREFUSED scheitert, also schnell bleibt) und die Inbox landet in "fehler", nicht
// in "leer". V12 verlaesst sich deshalb NICHT mehr auf einen impliziten "frischen"
// View-Zustand, sondern leert `settings.accounts` und klickt danach explizit
// "Aktualisieren" — der Knopf loest immer neu, unabhaengig vom Once-Gate des ersten Ladens.

/** Klickt einen Hub-Tab per `data-tab` und meldet, ob der Button ueberhaupt im DOM stand. */
async function tabKlicken(cdp: Cdp, tabId: string): Promise<boolean> {
  const ausdruck = `document.querySelector('.okit-hub-tab[data-tab="${tabId}"]')`;
  const da = await evaluieren<boolean>(cdp, `return !!${ausdruck};`);
  if (!da) return false;
  // Notices liegen oben rechts, genau ueber den Hub-Tabs der rechten Seitenleiste: eine stehende
  // Meldung (gemessen 2026-12-02, Obsidian 1.15.1: „Secrets are stored without encryption …") schluckte
  // den echten Klick, V11 stand deshalb rot, V12/V13 trafen den Tab nach ihrem Verschwinden.
  await clearNotices(cdp);
  // Echter Mausklick wie beim Ribbon — ein synthetischer Klick liefe an denselben
  // Host-Pfaden vorbei (s. `ribbonKlicken`).
  await clickReal(cdp, ausdruck, 150);
  return true;
}

async function v11_inboxTabOeffnetInhalt(cdp: Cdp): Promise<void> {
  await cockpitOeffnen(cdp);
  if (!(await tabKlicken(cdp, "inbox"))) {
    pruefe("V11", false, "Inbox-Tab nicht im DOM");
    return;
  }
  await warte(600);
  const messung = await evaluieren<{
    inboxDa: boolean;
    inboxVersteckt: boolean;
    inboxSichtbar: boolean;
    cockpitDa: boolean;
    cockpitVersteckt: boolean;
  }>(
    cdp,
    `const inbox = document.querySelector('.okit-hub-panel[data-tab="inbox"]');
     const cockpit = document.querySelector('.okit-hub-panel[data-tab="cockpit"]');
     const r = inbox ? inbox.getBoundingClientRect() : null;
     return {
       inboxDa: !!inbox,
       inboxVersteckt: !!inbox && inbox.classList.contains("is-hidden"),
       inboxSichtbar: !!r && r.width > 0 && r.height > 0,
       cockpitDa: !!cockpit,
       cockpitVersteckt: !!cockpit && cockpit.classList.contains("is-hidden"),
     };`,
  );
  pruefe("V11",
    messung.inboxDa && !messung.inboxVersteckt && messung.inboxSichtbar && messung.cockpitDa && messung.cockpitVersteckt,
    `Inbox da: ${String(messung.inboxDa)}, versteckt: ${String(messung.inboxVersteckt)}, sichtbar: ${String(messung.inboxSichtbar)} — ` +
      `Cockpit da: ${String(messung.cockpitDa)}, versteckt: ${String(messung.cockpitVersteckt)}`,
  );
}

async function v12_leererOrdnerZeigtEmptyState(cdp: Cdp): Promise<void> {
  // Konten explizit leeren statt sich auf "noch nie geladen" zu verlassen — so bleibt der
  // Punkt unabhaengig davon, ob ein frueherer Lauf schon einmal "Aktualisieren" geklickt hat.
  await evaluieren(
    cdp,
    `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
     p.settings.accounts = []; await p.saveSettings(); return true;`,
  );
  await warte(400);
  if (!(await tabKlicken(cdp, "inbox"))) {
    nichtErreicht("V12", "Inbox-Tab nicht im DOM");
    return;
  }
  // Seit dem Nachlade-Fix (I2) laedt der Tab sich selbst beim ERSTEN Sichtbarwerden — hier
  // ist er das schon durch V11, das zuvor mit dem toten Testkonto gegen den Tab klickte und
  // dabei einen Fehlerzustand hinterliess. `setTab` auf einen bereits aktiven Tab ist ein
  // No-Op (hub.ts), ein zweiter `tabKlicken`-Aufruf loest also KEIN erneutes `onShow` aus.
  // Der "Aktualisieren"-Knopf tut das immer, unabhaengig vom Once-Gate — deshalb hier explizit
  // geklickt, statt sich auf einen impliziten Tab-Wechsel zu verlassen.
  await clickReal(cdp, `document.querySelector(".mailstone-inbox-refresh")`, 150);
  await warte(600);
  const messung = await evaluieren<{ emptyDa: boolean; ctaDa: boolean; ctaSichtbar: boolean }>(
    cdp,
    `const leer = document.querySelector(".mailstone-inbox-empty");
     const cta = leer ? leer.querySelector("button") : null;
     const r = cta ? cta.getBoundingClientRect() : null;
     return { emptyDa: !!leer, ctaDa: !!cta, ctaSichtbar: !!r && r.width > 0 && r.height > 0 };`,
  );
  pruefe("V12",
    messung.emptyDa && messung.ctaDa && messung.ctaSichtbar,
    `Empty-State da: ${String(messung.emptyDa)}, CTA da: ${String(messung.ctaDa)}, CTA sichtbar: ${String(messung.ctaSichtbar)} — ${await klartext(cdp)}`,
  );
}

/**
 * Belegt das „mount-once"-Muster (hub.ts): der Panel-Div wird einmal gebaut und beim
 * Tab-Wechsel nur per `is-hidden` umgeblendet, nie neu erzeugt. Eine selbst gesetzte Marke
 * am DOM-Element ist der Beleg — ueberlebt sie den Hin-und-zurueck-Wechsel nicht, wurde das
 * Element zwischendurch ausgetauscht (Panel-Zustand ginge dann bei jedem Tab-Wechsel verloren:
 * Scrollposition, laufende Aktionen, alles).
 */
async function v13_tabWahlUeberlebtWechsel(cdp: Cdp): Promise<void> {
  if (!(await tabKlicken(cdp, "inbox"))) {
    nichtErreicht("V13", "Inbox-Tab nicht im DOM");
    return;
  }
  await warte(400);
  const marke = `smoke-${String(Date.now())}`;
  const gesetzt = await evaluieren<boolean>(
    cdp,
    `const inbox = document.querySelector('.okit-hub-panel[data-tab="inbox"]');
     if (!inbox) return false;
     inbox.dataset.smokeMarke = ${JSON.stringify(marke)};
     return true;`,
  );
  if (!gesetzt) {
    nichtErreicht("V13", "Inbox-Panel-Div nicht im DOM, Marke nicht gesetzt");
    return;
  }
  if (!(await tabKlicken(cdp, "cockpit"))) {
    nichtErreicht("V13", "Cockpit-Tab nicht im DOM (Ruecksprung nicht moeglich)");
    return;
  }
  await warte(400);
  if (!(await tabKlicken(cdp, "inbox"))) {
    nichtErreicht("V13", "Inbox-Tab beim Rueckwechsel nicht im DOM");
    return;
  }
  await warte(400);
  const messung = await evaluieren<{ markeDa: boolean; versteckt: boolean; sichtbar: boolean }>(
    cdp,
    `const inbox = document.querySelector('.okit-hub-panel[data-tab="inbox"]');
     const r = inbox ? inbox.getBoundingClientRect() : null;
     return {
       markeDa: !!inbox && inbox.dataset.smokeMarke === ${JSON.stringify(marke)},
       versteckt: !!inbox && inbox.classList.contains("is-hidden"),
       sichtbar: !!r && r.width > 0 && r.height > 0,
     };`,
  );
  pruefe(
    "V13",
    messung.markeDa && !messung.versteckt && messung.sichtbar,
    `Marke nach Hin-und-zurueck noch da: ${String(messung.markeDa)} (dasselbe DOM-Element = kein Neubau), ` +
      `versteckt: ${String(messung.versteckt)}, sichtbar: ${String(messung.sichtbar)}`,
  );
}

// ── TaskNotes-Kopplung (M5) ────────────────────────────────────────────────────────────
//
// Fuenf Pruefpunkte, alle mit einem STUB statt eines echten TaskNotes (Task-8-Brief): die
// Bruecke (`obsidian/tasknotes-bridge.ts` der vendorten App) prueft nur `apiVersion`/`tasks.create`/
// `model.config` per typeof — ein Objekt an genau dieser Stelle im Plugin-Register genuegt.
// `app.plugins.plugins` ist ein PLAIN OBJECT (kein Klassensystem), ein Eintrag darin laesst
// sich also ohne echtes Fremd-Plugin setzen und wieder entfernen.
//
// Ein Abbruch (Ctrl-C) INNERHALB dieses Abschnitts stellt den Slot ueber das Abbruch-Modul der
// Bruecke wieder her: `main()` meldet vor der ersten Mutation einen Schritt an (`beimAbbruch`),
// der `taskNotesOriginalWiederherstellen()` ruft. Vorher blieb der Stub im Slot einer FREMDEN
// Session stehen (`window.__smokeTaskNotesOriginal` lebt nur im Renderer und haette einen Reload
// nicht ueberlebt) — das Modul sperrt den Hauptzweig, der Schritt darf noch senden.

const TASKNOTES_SLOT = JSON.stringify(TASKNOTES_PLUGIN_ID);

/** Sichert den Vorzustand des Slots EINMAL, vor dem allerersten Zugriff dieses Abschnitts —
 *  gleich ob der erste Aufruf `an` oder `aus` setzt. Der Wert kann legitim `undefined` sein
 *  ("nichts installiert" ist ein gueltiger Vorzustand, kein "noch nicht gesichert"), deshalb
 *  ein eigener Waechter statt eines Vergleichs gegen `undefined`. */
const TASKNOTES_SICHERN = `if (!window.__smokeTaskNotesCaptured) {
     window.__smokeTaskNotesCaptured = true;
     window.__smokeTaskNotesOriginal = app.plugins.plugins[${TASKNOTES_SLOT}];
   }`;

/** Installiert den Stub bzw. macht den Slot fuer die Dauer einer Messung LEER — fuer die
 *  "ohne TaskNotes"-Haelfte von T-A/T-E.
 *
 *  Fix-Runde 1, Critical, ZWEITER Anlauf: die erste Reparatur sicherte den Vorzustand korrekt,
 *  behandelte `an: false` aber als "auf den Vorzustand zuruecksetzen" — und genau DAS bricht,
 *  sobald ein SPAETERER Task (T9) ein echtes, aktiviertes TaskNotes im selben Staging-Vault
 *  installiert: T-A rief `taskNotesStubSetzen(cdp, false)`, "zuruecksetzen" schrieb das echte
 *  Plugin unveraendert zurueck (es stand ja schon da), und `checkCallback(true)` sah folgerichtig
 *  weiter TaskNotes — T-A wurde rot, obwohl der Pruefling intakt war. Gemessen an genau dieser
 *  Konstellation (echtes TaskNotes 4.x jetzt im Vault `mailstone` installiert, `enabled: true`).
 *  „ohne TaskNotes" muss den Slot fuer die Dauer der Messung tatsaechlich LEEREN, unabhaengig
 *  davon, was vorher dort stand — der Vorzustand kommt erst am ENDE des ganzen Abschnitts
 *  zurueck, ueber `taskNotesOriginalWiederherstellen()`, nicht bei jedem einzelnen Toggle. */
async function taskNotesStubSetzen(cdp: Cdp, an: boolean): Promise<void> {
  await evaluieren(
    cdp,
    an
      ? `${TASKNOTES_SICHERN}
         window.__smokeTaskCreateCalls = [];
         app.plugins.plugins[${TASKNOTES_SLOT}] = {
           api: {
             apiVersion: 1,
             tasks: { create: (data) => { window.__smokeTaskCreateCalls.push(data); return Promise.resolve({ path: "Tasks/gui-smoke.md" }); } },
             model: { config: () => ({ defaults: { status: "open", priority: "normal", taskTag: "task" }, fieldMapping: {} }) },
           },
         };
         return true;`
      : `${TASKNOTES_SICHERN}
         delete app.plugins.plugins[${TASKNOTES_SLOT}];
         delete window.__smokeTaskCreateCalls;
         return true;`,
  );
}

/**
 * Einziger Ort, der den VORZUSTAND zurueckschreibt — genau einmal, am Ende des ganzen
 * TaskNotes-Abschnitts (`main()`s `finally`), nie zwischen zwei Prüfpunkten.
 *
 * Identitaetsvergleich (`===`), kein Struktur-/Feldvergleich: ein Stub kann strukturell wie
 * das Original aussehen (beide tragen `apiVersion`/`tasks.create`/`model.config`), und "welches
 * Objekt ist meins" darf deshalb nicht GERATEN werden — an einer Eigenschaft des Stubs, an der
 * Reihenfolge, oder daran, dass gerade eben etwas gesetzt wurde (der Fehler, der die erste
 * Reparatur von `local-image-generator`s Notice-Bug ueberlebt hat, 2026-09-02). Hier gibt es
 * nichts zu erraten: `window.__smokeTaskNotesOriginal` ist die tatsaechliche Referenz aus dem
 * einmaligen Sicherungs-Zugriff, keine Ableitung. `wiederhergestellt` ist deshalb ein echter
 * Beleg (Referenzgleichheit im selben Realm), keine Vermutung.
 */
async function taskNotesOriginalWiederherstellen(cdp: Cdp): Promise<{ beruehrt: boolean; wiederhergestellt: boolean }> {
  return evaluieren<{ beruehrt: boolean; wiederhergestellt: boolean }>(
    cdp,
    `if (!window.__smokeTaskNotesCaptured) return { beruehrt: false, wiederhergestellt: true };
     const original = window.__smokeTaskNotesOriginal;
     if (original === undefined) { delete app.plugins.plugins[${TASKNOTES_SLOT}]; }
     else { app.plugins.plugins[${TASKNOTES_SLOT}] = original; }
     const jetzt = app.plugins.plugins[${TASKNOTES_SLOT}];
     const wiederhergestellt = original === undefined ? jetzt === undefined : jetzt === original;
     delete window.__smokeTaskCreateCalls;
     delete window.__smokeTaskNotesCaptured;
     delete window.__smokeTaskNotesOriginal;
     return { beruehrt: true, wiederhergestellt };`,
  );
}

/** Legt die Mail-Notiz an, die `probeFor`/`checkCallback` fuer `mail.createTask` braucht
 *  (Spec § 3: jede Notiz mit `mail_id` gilt), und macht sie zur aktiven Datei — `checkCallback`
 *  liest `app.workspace.getActiveFile()` synchron. */
async function taskNotesNotizAnlegenUndOeffnen(cdp: Cdp): Promise<void> {
  await evaluieren(
    cdp,
    `const inhalt = "---\\nmail_id: gui-smoke-tasknotes-mail\\n---\\n\\nGUI-Smoke-Notiz fuer die TaskNotes-Kopplung.\\n";
     const bestehend = app.vault.getAbstractFileByPath(${JSON.stringify(TASKNOTES_NOTIZ_PFAD)});
     if (bestehend) await app.vault.delete(bestehend);
     const datei = await app.vault.create(${JSON.stringify(TASKNOTES_NOTIZ_PFAD)}, inhalt);
     await app.workspace.getLeaf(true).openFile(datei);
     return true;`,
  );
  // metadataCache aktualisiert das Frontmatter asynchron — probeFor() liest es aus dem Cache,
  // nicht aus der Datei selbst. Ohne die Wartezeit sah der allererste Pruefpunkt eine leere
  // Frontmatter-Zone und "kein Kommando" haette hier den falschen Grund gehabt.
  await warte(500);
}

async function taskNotesNotizAufraeumen(cdp: Cdp): Promise<void> {
  await evaluieren(
    cdp,
    `const datei = app.vault.getAbstractFileByPath(${JSON.stringify(TASKNOTES_NOTIZ_PFAD)});
     if (datei) await app.vault.delete(datei);
     return true;`,
  ).catch(() => undefined);
}

/** Was die Befehlspalette fuer dieses Kommando tatsaechlich zeigen wuerde — dieselbe Funktion,
 *  die Obsidian selbst vor dem Rendern jedes Eintrags aufruft (`checking: true`). */
async function createTaskCheckCallback(cdp: Cdp): Promise<boolean | null> {
  return evaluieren<boolean | null>(
    cdp,
    `const cmd = app.commands.commands[${JSON.stringify(PLUGIN_ID + ":mail-createTask")}];
     return cmd && typeof cmd.checkCallback === "function" ? cmd.checkCallback(true) : null;`,
  );
}

async function ta_kommandoFehltOhneTaskNotes(cdp: Cdp): Promise<void> {
  await taskNotesStubSetzen(cdp, false);
  const sichtbar = await createTaskCheckCallback(cdp);
  pruefe("T-A",
    sichtbar === false,
    sichtbar === null ? "Kommando nicht registriert" : `checkCallback(true) lieferte ${String(sichtbar)}`,
  );
}

async function tb_kommandoErscheintMitStub(cdp: Cdp): Promise<void> {
  await taskNotesStubSetzen(cdp, true);
  const sichtbar = await createTaskCheckCallback(cdp);
  pruefe("T-B",
    sichtbar === true,
    sichtbar === null ? "Kommando nicht registriert" : `checkCallback(true) lieferte ${String(sichtbar)}`,
  );
}

/** Sucht einen Setting-Item im obersten Modal ueber seinen Namen — `SchemaFormModal` uebergibt
 *  den Schluessel (`title`/`due`) unuebersetzt an `setName()` (schema-form-modal.ts). */
function settingControlAusdruck(feld: string): string {
  return `[...document.querySelectorAll(".modal .setting-item")]
            .find(el => el.querySelector(".setting-item-name")?.textContent === ${JSON.stringify(feld)})
            ?.querySelector(".setting-item-control")`;
}

async function tc_modalZeigtTitelUndFaelligkeit(cdp: Cdp): Promise<void> {
  await evaluieren(cdp, `app.commands.executeCommandById(${JSON.stringify(PLUGIN_ID + ":mail-createTask")}); return true;`);
  await warte(800);
  const messung = await evaluieren<{ modalDa: boolean; titelDa: boolean; faelligkeitDa: boolean; typDatum: boolean }>(
    cdp,
    `const modalDa = !!document.querySelector(".modal");
     const titel = ${settingControlAusdruck("Title")};
     const faelligkeit = ${settingControlAusdruck("Due date")};
     const dateInput = faelligkeit ? faelligkeit.querySelector("input[type=date]") : null;
     return {
       modalDa,
       titelDa: !!titel && !!titel.querySelector("input"),
       faelligkeitDa: !!faelligkeit,
       typDatum: !!dateInput,
     };`,
  );
  pruefe("T-C",
    messung.modalDa && messung.titelDa && messung.faelligkeitDa && messung.typDatum,
    !messung.modalDa
      ? `kein Modal offen — ${await klartext(cdp)}`
      : `Titel-Feld da: ${String(messung.titelDa)}, Faelligkeit-Feld da: ${String(messung.faelligkeitDa)}, ` +
        `als input[type=date]: ${String(messung.typDatum)}`,
  );
  // Das Modal bleibt fuer T-D offen — dort wird es ausgefuellt statt neu geoeffnet, sonst
  // pruefte T-D nur, dass IRGENDEIN Aufruf tasks.create trifft, nicht der aus dieser Eingabe.
}

async function td_bestaetigungRuftTasksCreate(cdp: Cdp): Promise<void> {
  const TITEL = "GUI-Smoke Aufgabe";
  const FAELLIGKEIT = "2026-12-31";
  const gefuellt = await evaluieren<boolean>(
    cdp,
    `const titelInput = (${settingControlAusdruck("Title")})?.querySelector("input");
     const faelligkeitInput = (${settingControlAusdruck("Due date")})?.querySelector("input[type=date]");
     if (!titelInput || !faelligkeitInput) return false;
     const setzen = (el, wert) => {
       const proto = Object.getPrototypeOf(el);
       Object.getOwnPropertyDescriptor(proto, "value").set.call(el, wert);
       el.dispatchEvent(new Event("input", { bubbles: true }));
     };
     setzen(titelInput, ${JSON.stringify(TITEL)});
     setzen(faelligkeitInput, ${JSON.stringify(FAELLIGKEIT)});
     return true;`,
  );
  if (!gefuellt) {
    nichtErreicht("T-D", "Formularfelder nicht gefunden — T-C muss davor gelaufen sein");
    return;
  }
  await clickReal(cdp, `document.querySelector(".modal .modal-button-container .mod-cta")`, 150);
  await warte(800);
  const planModalDa = await evaluieren<boolean>(cdp, `return !!document.querySelector(".modal");`);
  if (!planModalDa) {
    pruefe("T-D", false, `kein Vorschau-Modal nach dem Absenden — ${await klartext(cdp)}`);
    return;
  }
  await clickReal(cdp, `document.querySelector(".modal .modal-button-container .mod-cta")`, 150);
  await warte(800);
  const aufrufe = await evaluieren<{ title: string; due?: string; details?: string }[]>(
    cdp,
    `return window.__smokeTaskCreateCalls ?? [];`,
  );
  const treffer = aufrufe.find((a) => a.title === TITEL);
  // `details` traegt den Wikilink zurueck zur Mail-Notiz (tasknotes-bridge.ts: TaskNotes hat
  // kein eigenes Link-Feld) — ohne diese Zusicherung koennte der Rueckverweis verschwinden,
  // waehrend Titel und Faelligkeit unveraendert blieben, und T-D bliebe trotzdem gruen.
  const NOTIZ_NAME = TASKNOTES_NOTIZ_PFAD.replace(/\.md$/, "");
  pruefe("T-D",
    aufrufe.length === 1 && treffer !== undefined && treffer.due === FAELLIGKEIT && treffer.details === `[[${NOTIZ_NAME}]]`,
    aufrufe.length === 0
      ? `tasks.create wurde nicht gerufen — ${await klartext(cdp)}`
      : `${String(aufrufe.length)} Aufruf(e): ${JSON.stringify(aufrufe)}`,
  );
}

/** Baut eine feste Posteingangs-Zeile, unabhaengig vom echten IMAP-Weg (dieser Punkt braucht
 *  keinen Server) — `host.viewModel` ist eine PLAIN-
 *  OBJECT-Eigenschaft (`createInboxHost`, `inbox-host.ts`), also ohne echtes Fremd-Plugin
 *  ersetzbar. `canCreateTask()` bleibt die ECHTE Funktion und liest bei jedem Render frisch,
 *  ob der TaskNotes-Stub da ist — nur die Zeile selbst ist erfunden.
 */
async function inboxFesteZeileEinsetzen(cdp: Cdp): Promise<boolean> {
  return evaluieren<boolean>(
    cdp,
    `const view = app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)})[0]?.view;
     const host = view?.inboxHost;
     if (!host) return false;
     window.__smokeInboxHostOriginal = window.__smokeInboxHostOriginal ?? host.viewModel;
     host.viewModel = () => ({
       state: "gefuellt",
       rows: [{ uid: 12345, mailId: "gui-smoke-inbox-mail", from: "GUI-Smoke", subject: "GUI-Smoke Testmail",
                date: new Date().toISOString(), imVault: false, ungelesen: false }],
       fehlerCode: null,
       aktionenGrund: null,
     });
     return true;`,
  );
}

async function inboxAktionsKnoepfeMessen(cdp: Cdp): Promise<number> {
  if (!(await tabKlicken(cdp, "inbox"))) return -1;
  await warte(300);
  await clickReal(cdp, `document.querySelector(".mailstone-inbox-refresh")`, 150);
  await warte(500);
  return evaluieren<number>(
    cdp,
    `return document.querySelectorAll(".mailstone-inbox-row .mailstone-inbox-actions .mailstone-inbox-action").length;`,
  );
}

async function inboxHostWiederherstellen(cdp: Cdp): Promise<void> {
  await evaluieren(
    cdp,
    `const view = app.workspace.getLeavesOfType(${JSON.stringify(VIEW_TYPE)})[0]?.view;
     const host = view?.inboxHost;
     if (host && window.__smokeInboxHostOriginal) host.viewModel = window.__smokeInboxHostOriginal;
     delete window.__smokeInboxHostOriginal;
     return true;`,
  ).catch(() => undefined);
}

async function te_postfachKnopfNurMitTaskNotes(cdp: Cdp): Promise<void> {
  await cockpitOeffnen(cdp);
  if (!(await inboxFesteZeileEinsetzen(cdp))) {
    nichtErreicht("T-E", "kein Inbox-Host im offenen Cockpit gefunden");
    return;
  }
  try {
    await taskNotesStubSetzen(cdp, false);
    const ohne = await inboxAktionsKnoepfeMessen(cdp);
    await taskNotesStubSetzen(cdp, true);
    const mit = await inboxAktionsKnoepfeMessen(cdp);
    pruefe("T-E",
      ohne === 2 && mit === 3,
      ohne === -1 || mit === -1
        ? "Inbox-Tab nicht im DOM"
        : `Knoepfe ohne TaskNotes: ${String(ohne)}, mit TaskNotes: ${String(mit)} (erwartet 2 / 3)`,
    );
  } finally {
    await inboxHostWiederherstellen(cdp);
  }
}

// ── .eml-Import: Vorschau, Import, Rueckholweg ──────────────────────────────────────────

const EML_WURZEL = "gui-smoke-eml";
const EML_QUELLE = `${EML_WURZEL}/quelle`;
const EML_VIELE = `${EML_WURZEL}/viele`;
const EML_ZIEL = `${EML_WURZEL}/ziel`;
const VIELE_ANZAHL = 500;

const emlText = (id: string, betreff: string, text: string): string =>
  `From: a@example.org\r\nTo: b@example.org\r\nSubject: ${betreff}\r\nDate: Tue, 19 Aug 2026 16:00:00 +0200\r\nMessage-ID: <${id}>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${text}\r\n`;

type Vorschau = { heading: string; gruppen: string[]; hinweise: string[]; zeilen: number; knoepfe: string[] };

/** Startet den Befehl und waehlt den Ordner im Suchdialog. */
async function importStarten(cdp: Cdp, ordner: string): Promise<boolean> {
  await evaluieren(cdp, `app.commands.executeCommandById(${JSON.stringify(PLUGIN_ID + ":import-eml-folder")}); return true;`);
  const getippt = await pollUntil<boolean>(cdp, `const i = activeDocument.querySelector(".prompt input"); if (!i) return null; i.value = ${JSON.stringify(ordner)}; i.dispatchEvent(new Event("input", { bubbles: true })); return true;`, 5000, 100);
  if (getippt !== true) return false;
  return (await pollUntil<boolean>(cdp, `const e = [...activeDocument.querySelectorAll(".prompt .suggestion-item")].find((x) => x.textContent === ${JSON.stringify(ordner)}); if (!e) return null; e.click(); return true;`, 5000, 100)) === true;
}

const vorschauJs = `const m = activeDocument.querySelector(".mailstone-import-preview"); if (!m) return null;
  return { heading: m.querySelector(".okit-plan-heading")?.textContent ?? "", gruppen: [...m.querySelectorAll(".okit-plan-summary")].map((e) => e.textContent ?? ""),
    hinweise: [...m.querySelectorAll(".okit-plan-note, .okit-plan-reason")].map((e) => e.textContent ?? ""), zeilen: m.querySelectorAll(".okit-plan-row").length,
    knoepfe: [...m.querySelectorAll(".modal-button-container button")].map((b) => b.textContent ?? "") };`;

const vorschau = (cdp: Cdp, frist = 10_000): Promise<Vorschau | null> => pollUntil<Vorschau>(cdp, vorschauJs, frist, 100);
const vorschauZu = (cdp: Cdp): Promise<boolean | null> => pollUntil<boolean>(cdp, `return !activeDocument.querySelector(".mailstone-import-preview");`, 5000, 100);

/** Echter Klick auf den Knopf mit diesem Text im obersten Dialog. */
async function dialogKnopf(cdp: Cdp, text: string): Promise<boolean> {
  return clickReal(cdp, `[...activeDocument.querySelectorAll(".modal .modal-button-container button")].reverse().find((b) => b.textContent === ${JSON.stringify(text)})`, 150);
}

const meldungen = (cdp: Cdp): Promise<string> => evaluieren<string>(cdp, `return [...activeDocument.querySelectorAll(".notice")].map((n) => n.textContent ?? "").join(" | ");`);

/** Alle Vault-Dateien mit Stand: jede Aenderung am Vault faellt auf. */
const vaultStand = (cdp: Cdp): Promise<string> => evaluieren<string>(cdp, `return app.vault.getFiles().map((f) => f.path + ":" + f.stat.mtime + ":" + f.stat.size).sort().join("\\n");`);
const laufOrdner = (cdp: Cdp): Promise<number> => evaluieren<number>(cdp, `const d = app.vault.configDir + "/plugins/${PLUGIN_ID}/snapshots/by-run"; return (await app.vault.adapter.exists(d)) ? (await app.vault.adapter.list(d)).folders.length : 0;`);
const zielDateien = (cdp: Cdp): Promise<string[]> => evaluieren<string[]>(cdp, `return app.vault.getFiles().map((f) => f.path).filter((x) => x.startsWith(${JSON.stringify(EML_ZIEL + "/")})).sort();`);
const zielNotizen = async (cdp: Cdp): Promise<string[]> => (await zielDateien(cdp)).filter((x) => x.endsWith(".md"));
const notizenMit = (cdp: Cdp, text: string): Promise<number> => evaluieren<number>(cdp, `let n = 0; for (const f of app.vault.getMarkdownFiles()) if (f.path.startsWith(${JSON.stringify(EML_ZIEL + "/")}) && (await app.vault.read(f)).includes(${JSON.stringify(text)})) n++; return n;`);
const warteNotizen = (cdp: Cdp, zahl: number, frist: number): Promise<boolean | null> =>
  pollUntil<boolean>(cdp, `return app.vault.getMarkdownFiles().filter((f) => f.path.startsWith(${JSON.stringify(EML_ZIEL + "/")})).length === ${String(zahl)} ? true : null;`, frist, 200);

async function ruecknahmeFragen(cdp: Cdp): Promise<string | null> {
  await evaluieren(cdp, `app.commands.executeCommandById(${JSON.stringify(PLUGIN_ID + ":undo-eml-import")}); return true;`);
  return pollUntil<string>(cdp, `const m = [...activeDocument.querySelectorAll(".modal")].find((x) => [...x.querySelectorAll("button")].some((b) => b.textContent === "Undo import")); return m ? m.textContent : null;`, 8000, 100);
}

/** Wartet, bis eine Meldung mit diesem Text erscheint. */
const warteMeldung = (cdp: Cdp, teil: string, frist = 15_000): Promise<boolean | null> =>
  pollUntil<boolean>(cdp, `return [...activeDocument.querySelectorAll(".notice")].some((n) => (n.textContent ?? "").includes(${JSON.stringify(teil)})) ? true : null;`, frist, 150);

const PNG_1X1 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const FEIND_HTML = `<html><body><p>Hallo <a href="javascript:alert(1)">klick</a> <a href="data:text/html,x">daten</a> <a href="https://sicher.example/ok">ok</a></p><img src="http://evil.example/track.png"><img src="cid:logo1"><p>&lt;iframe src="https://evil.example/frame"&gt;&lt;/iframe&gt;</p><p>\`\`\`dataviewjs<br>dv.paragraph("x")<br>\`\`\`</p></body></html>`;
const emlHtmlFeind = (): string =>
  `From: a@example.org\r\nTo: b@example.org\r\nSubject: Feind HTML\r\nDate: Tue, 19 Aug 2026 16:00:00 +0200\r\nMessage-ID: <feind-html@example.org>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/related; boundary="B1"\r\n\r\n--B1\r\nContent-Type: text/html; charset=UTF-8\r\n\r\n${FEIND_HTML}\r\n--B1\r\nContent-Type: image/png; name="logo.png"\r\nContent-ID: <logo1>\r\nContent-Disposition: inline; filename="logo.png"\r\nContent-Transfer-Encoding: base64\r\n\r\n${PNG_1X1}\r\n--B1--\r\n`;
const FEIND_TEXT = "Klartext\n\n[klick](javascript:alert(1)) [d](data:text/html,x) [ok](https://sicher.example/ok)\n\n![t](http://evil.example/p.png)\n\n&lt;iframe src=\"https://evil.example/f\"&gt;&lt;/iframe&gt;\n\n```dataviewjs\nalert(1)\n```\n";

const UNSICHER: Array<[string, RegExp]> = [
  ["javascript:", /javascript:/i],
  ["data:text", /data:text/i],
  ["Fernbild", /!\[[^\]]*\]\(https?:\/\/evil/i],
  ["img-Tag", /<img\b/i],
  ["iframe", /<iframe/i],
  ["dataviewjs-Fence", /^\s*`{3,}\s*dataview/im],
];
async function emlFeindlich(cdp: Cdp): Promise<void> {
  const ordner = `${EML_WURZEL}/feind`;
  const q1 = `${ordner}/q1`;
  const q2 = `${ordner}/q2`;
  const ziel = `${ordner}/ziel`;
  const notizen = (): Promise<Array<{ pfad: string; text: string }>> =>
    evaluieren(cdp, `const out = []; for (const f of app.vault.getMarkdownFiles()) if (f.path.startsWith(${JSON.stringify(ziel + "/")})) out.push({ pfad: f.path, text: await app.vault.read(f) }); return out;`);
  try {
    await evaluieren(cdp, `
      const w = app.vault.getFolderByPath(${JSON.stringify(EML_WURZEL)}); if (w) await app.vault.delete(w, true);
      const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
      p.settings.accounts = [];
      p.settings.profile = { ...p.settings.profile, folder: ${JSON.stringify(ziel)}, yearSubfolder: false, saveEml: true, pseudonymize: "off", serverMarkers: false, keywordNames: "" };
      for (const o of [${JSON.stringify(EML_WURZEL)}, ${JSON.stringify(ordner)}, ${JSON.stringify(q1)}, ${JSON.stringify(q2)}]) await app.vault.createFolder(o);
      await app.vault.create(${JSON.stringify(q1 + "/h.eml")}, ${JSON.stringify(emlHtmlFeind())});
      await app.vault.create(${JSON.stringify(q2 + "/t.eml")}, ${JSON.stringify(emlText("feind-text@example.org", "Feind Text", FEIND_TEXT))});
      return true;`);
    await clearNotices(cdp);
    // HTML-Mail, genau eine Mail
    await importStarten(cdp, q1);
    const v1 = await vorschau(cdp);
    await dialogKnopf(cdp, "Import");
    const einzahl = await warteMeldung(cdp, "Imported 1 mail");
    const meld = await meldungen(cdp);
    await warte(800);
    const n1 = await notizen();
    const dateien = await evaluieren<string[]>(cdp, `return app.vault.getFiles().map((f) => f.path).filter((x) => x.startsWith(${JSON.stringify(ziel + "/")}) && !x.endsWith(".md") && !x.endsWith(".eml"));`);
    pruefe("V42", einzahl === true && /Imported 1 mail(?!s)/.test(meld), `Vorschau: ${v1 ? v1.gruppen.join(" · ") : "keine"}; Meldungen: „${meld}“`);
    const text1 = n1.map((n) => n.text).join("\n");
    const treffer1 = UNSICHER.filter(([, re]) => re.test(text1)).map(([n]) => n);
    console.log(`  Notiz HTML (${String(n1.length)} Datei):\n${text1.split("\n").map((z) => "    | " + z).join("\n")}`);
    pruefe("V43", n1.length === 1 && treffer1.length === 0, `Notizen: ${String(n1.length)}, unsichere Ziele: ${treffer1.join(", ") || "keine"}, https://sicher.example/ok bleibt: ${String(text1.includes("https://sicher.example/ok"))}`);
    const cidRoh = /cid:/i.test(text1);
    const emlInhalt = await evaluieren<string[]>(cdp, `const out = []; for (const f of app.vault.getFiles()) if (f.path.startsWith(${JSON.stringify(ziel + "/")}) && f.extension === "eml") out.push(await app.vault.read(f)); return out;`);
    const imEml = emlInhalt.some((t) => /Content-ID: <logo1>/i.test(t) && t.includes(PNG_1X1.slice(0, 40)));
    pruefe("V45", n1.length === 1 && !cidRoh && text1.includes("(Inline-Bild: logo1)") && dateien.length === 0 && imEml, `rohes cid: ${String(cidRoh)}; Platzhalter: ${String(text1.includes("(Inline-Bild: logo1)"))}; Anhangsdateien: ${JSON.stringify(dateien)}; Bild in der .eml: ${String(imEml)}`);
    if (n1[0]) {
      await evaluieren(cdp, `await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(${JSON.stringify(n1[0].pfad)}), { state: { mode: "preview" } }); return true;`);
      await warte(1200);
      await clearNotices(cdp);
      await evaluieren(cdp, `const v = activeDocument.querySelector(".workspace-leaf.mod-active .markdown-preview-view"); if (v) v.scrollTop = v.scrollHeight; return true;`);
      await warte(500);
      await bild(cdp, "feind-html-notiz");
    }
    // Klartext-Mail
    await clearNotices(cdp);
    await importStarten(cdp, q2);
    await vorschau(cdp);
    await dialogKnopf(cdp, "Import");
    await warteMeldung(cdp, "Imported 1 mail");
    await warte(800);
    const n2 = (await notizen()).filter((n) => !n1.some((m) => m.pfad === n.pfad));
    const text2 = n2.map((n) => n.text).join("\n");
    const treffer2 = UNSICHER.filter(([, re]) => re.test(text2)).map(([n]) => n);
    console.log(`  Notiz Klartext (${String(n2.length)} Datei):\n${text2.split("\n").map((z) => "    | " + z).join("\n")}`);
    pruefe("V44", n2.length === 1 && treffer2.length === 0, `Notizen: ${String(n2.length)}, unsichere Ziele: ${treffer2.join(", ") || "keine"}, https://sicher.example/ok bleibt: ${String(text2.includes("https://sicher.example/ok"))}`);
  } finally {
    await evaluieren(cdp, `const w = app.vault.getFolderByPath(${JSON.stringify(EML_WURZEL)}); if (w) await app.vault.delete(w, true); return true;`).catch(() => undefined);
  }
}

async function emlImport(cdp: Cdp): Promise<void> {
  const weg = `for (const w of [${JSON.stringify(EML_WURZEL)}]) { const f = app.vault.getFolderByPath(w); if (f) await app.vault.delete(f, true); }
    const d = app.vault.configDir + "/plugins/${PLUGIN_ID}/snapshots/by-run"; if (await app.vault.adapter.exists(d)) await app.vault.adapter.rmdir(d, true);
    if (await app.vault.adapter.exists(".trash/${EML_WURZEL}")) await app.vault.adapter.rmdir(".trash/${EML_WURZEL}", true);`;
  const mails = [1, 2, 3].map((n) => ({ pfad: `${EML_QUELLE}/q${String(n)}.eml`, text: emlText(`smoke-${String(n)}@example.org`, `Importmail ${String(n)}`, `Alter Text ${String(n)}`) }));
  const papierkorb = await evaluieren<string | null>(cdp, `const v = app.vault.getConfig("trashOption") ?? null; app.vault.setConfig("trashOption", "local"); return v;`);
  const ende = beimAbbruch(async () => { await evaluieren(cdp, `app.vault.setConfig("trashOption", ${JSON.stringify(papierkorb ?? "system")}); return true;`).catch(() => undefined); }, "Papierkorb-Einstellung zuruecksetzen");
  try {
    await evaluieren(
      cdp,
      `${weg}
       const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
       p.settings.accounts = [];
       p.settings.profile = { ...p.settings.profile, folder: ${JSON.stringify(EML_ZIEL)}, yearSubfolder: false, saveEml: true, pseudonymize: "off", serverMarkers: false, keywordNames: "" };
       for (const o of [${JSON.stringify(EML_WURZEL)}, ${JSON.stringify(EML_QUELLE)}, ${JSON.stringify(EML_VIELE)}]) await app.vault.createFolder(o);
       for (const m of ${JSON.stringify(mails)}) await app.vault.create(m.pfad, m.text);
       return true;`,
    );
    await clearNotices(cdp);

    // V29: Vorschau, dann Abbrechen.
    const standVorher = await vaultStand(cdp);
    const laeufeVorher = await laufOrdner(cdp);
    if (!(await importStarten(cdp, EML_QUELLE))) { pruefe("V29", false, "Ordner im Suchdialog nicht waehlbar"); return; }
    const v1 = await vorschau(cdp);
    if (v1 === null) { pruefe("V29", false, `keine Vorschau — ${await meldungen(cdp)}`); return; }
    await bild(cdp, "vorschau-neu");
    await dialogKnopf(cdp, "Cancel");
    const zu1 = await vorschauZu(cdp);
    await warte(800);
    const standNach = await vaultStand(cdp);
    const meldung1 = await meldungen(cdp);
    pruefe("V29",
      v1.heading === `Folder ${EML_QUELLE}` && v1.gruppen.join() === "New notes: 3" && v1.zeilen === 3 && v1.knoepfe.join() === "Cancel,Import" && zu1 === true &&
        standNach === standVorher && (await laufOrdner(cdp)) === laeufeVorher && !meldung1.includes("Imported"),
      `„${v1.heading}“, Gruppen ${v1.gruppen.join(" · ")}, ${String(v1.zeilen)} Zeilen, Knöpfe ${v1.knoepfe.join("/")}; nach Abbrechen Vault ${standNach === standVorher ? "unverändert" : "GEÄNDERT"}, Meldungen „${meldung1}“`);

    // V30: Import, Zweitlauf, geaenderte Quelle.
    await importStarten(cdp, EML_QUELLE);
    await vorschau(cdp);
    await dialogKnopf(cdp, "Import");
    const dreiDa = await warteNotizen(cdp, 3, 15_000);
    const hinweisDa = await warteMeldung(cdp, "Undo last .eml import");
    await bild(cdp, "nach-import");
    await clearNotices(cdp);
    const laeufeNach = await laufOrdner(cdp);
    await importStarten(cdp, EML_QUELLE);
    const v2 = await vorschau(cdp);
    await bild(cdp, "vorschau-nichts");
    await dialogKnopf(cdp, "Close");
    await vorschauZu(cdp);
    await evaluieren(cdp, `const f = app.vault.getAbstractFileByPath(${JSON.stringify(mails[0]!.pfad)}); await app.vault.modify(f, ${JSON.stringify(mails[0]!.text.replace("Alter Text 1", "Neuer Text 1"))}); return true;`);
    await importStarten(cdp, EML_QUELLE);
    const v3 = await vorschau(cdp);
    await bild(cdp, "vorschau-aktualisierung");
    await dialogKnopf(cdp, "Import");
    const neuDa = await pollUntil<boolean>(cdp, `for (const f of app.vault.getMarkdownFiles()) if (f.path.startsWith(${JSON.stringify(EML_ZIEL + "/")}) && (await app.vault.read(f)).includes("Neuer Text 1")) return true; return null;`, 15_000, 200);
    await warte(800);
    pruefe("V30",
      dreiDa === true && hinweisDa === true && laeufeNach === laeufeVorher + 1 && v2?.knoepfe.join() === "Close" && v2.hinweise.includes("There is nothing to write.") &&
        v3?.gruppen.join() === "Notes to update: 1" && neuDa === true && (await zielNotizen(cdp)).length === 3,
      `3 Notizen: ${String(dreiDa)}, Hinweis auf Rücknahme: ${String(hinweisDa)}, Sicherungen ${String(laeufeVorher)} → ${String(laeufeNach)}; Zweitlauf ${v2 ? `${v2.hinweise.join(" · ")} [${v2.knoepfe.join("/")}]` : "keine Vorschau"}; geänderte Quelle: ${v3?.gruppen.join() ?? "keine Vorschau"}, Notiz neu: ${String(neuDa)}`);

    // V31: Ruecknahme.
    await clearNotices(cdp);
    const frage1 = await ruecknahmeFragen(cdp);
    await bild(cdp, "ruecknahme-frage");
    const standVorAbbruch = await vaultStand(cdp);
    await dialogKnopf(cdp, "Cancel");
    await warte(800);
    const abbruchOk = (await vaultStand(cdp)) === standVorAbbruch && (await notizenMit(cdp, "Neuer Text 1")) === 1;
    await ruecknahmeFragen(cdp);
    await dialogKnopf(cdp, "Undo import");
    const m1 = await warteMeldung(cdp, "Import undone");
    await warte(500);
    const alt = await notizenMit(cdp, "Alter Text 1");
    const dreiNochDa = (await zielNotizen(cdp)).length;
    await clearNotices(cdp);
    await ruecknahmeFragen(cdp);
    await dialogKnopf(cdp, "Undo import");
    await warteMeldung(cdp, "Import undone");
    const weg2 = await warteNotizen(cdp, 0, 15_000);
    await warte(500);
    const restDateien = await zielDateien(cdp);
    await clearNotices(cdp);
    await evaluieren(cdp, `app.commands.executeCommandById(${JSON.stringify(PLUGIN_ID + ":undo-eml-import")}); return true;`);
    const nichts = await warteMeldung(cdp, "There is no .eml import to undo");
    await clearNotices(cdp);
    await importStarten(cdp, EML_QUELLE);
    const v4 = await vorschau(cdp);
    await dialogKnopf(cdp, "Cancel");
    await vorschauZu(cdp);
    pruefe("V31",
      frage1 !== null && abbruchOk && m1 === true && alt === 1 && dreiNochDa === 3 && weg2 === true && restDateien.length === 0 && nichts === true && v4?.gruppen.join() === "New notes: 3",
      `Rückfrage: ${frage1 === null ? "fehlt" : frage1.slice(0, 200)}; Abbruch unverändert: ${String(abbruchOk)}; 1. Rücknahme: alter Text ${String(alt)}, Notizen ${String(dreiNochDa)}; 2. Rücknahme: Notizen weg ${String(weg2)}, Rest ${JSON.stringify(restDateien)}; 3.: „nichts“ ${String(nichts)}; neuer Import danach: ${v4?.gruppen.join() ?? "keine Vorschau"}`);

    await befehlsvorschau(cdp);
    await emlViele(cdp);
    await geteilterAnhang(cdp);
  } finally {
    await evaluieren(cdp, `${weg} app.vault.setConfig("trashOption", ${JSON.stringify(papierkorb ?? "system")}); return true;`).catch(() => undefined);
    await ende.schliesse();
  }
}

/** V36: die Vorschau eines Einzel-Befehls (Kit `field-diff-modal`) an einer importierten Notiz; legt dafuer die drei Notizen neu an. */
async function befehlsvorschau(cdp: Cdp): Promise<void> {
  await clearNotices(cdp);
  await importStarten(cdp, EML_QUELLE);
  await vorschau(cdp);
  await dialogKnopf(cdp, "Import");
  if ((await warteNotizen(cdp, 3, 15_000)) !== true) { nichtErreicht("V36", "Notizen fuer die Befehlsvorschau nicht angelegt"); return; }
  await warte(1500);
  const pfad = (await zielNotizen(cdp))[0]!;
  await evaluieren(cdp, `await app.workspace.getLeaf(false).openFile(app.vault.getAbstractFileByPath(${JSON.stringify(pfad)})); return true;`);
  await warte(1000);
  await clearNotices(cdp);
  const lies = `return await app.vault.read(app.vault.getAbstractFileByPath(${JSON.stringify(pfad)}));`;
  const befehl = `app.commands.executeCommandById(${JSON.stringify(PLUGIN_ID + ":mail-stopFollowing")}); return true;`;
  type Diff = { zellen: string[]; knoepfe: string[]; breiten: number[]; text: string };
  const diffJs = `const t = activeDocument.querySelector(".modal .okit-diff-table"); if (!t) return null; const m = t.closest(".modal");
    return { zellen: [...t.querySelectorAll("th, td")].map((e) => e.textContent ?? ""), knoepfe: [...m.querySelectorAll(".modal-button-container button")].map((b) => b.textContent ?? ""),
      breiten: [...t.querySelectorAll("tbody td")].map((e) => Math.round(e.getBoundingClientRect().width)), text: m.textContent ?? "" };`;
  const vorher = await evaluieren<string>(cdp, lies);
  await evaluieren(cdp, befehl);
  const d1 = await pollUntil<Diff>(cdp, diffJs, 8000, 100);
  if (d1 === null) { pruefe("V36", false, `keine Befehlsvorschau — ${await meldungen(cdp)}`); return; }
  await bild(cdp, "befehlsvorschau");
  await dialogKnopf(cdp, d1.knoepfe[0]!);
  await warte(800);
  const abgebrochen = (await evaluieren<string>(cdp, lies)) === vorher;
  await evaluieren(cdp, befehl);
  const d2 = await pollUntil<Diff>(cdp, diffJs, 8000, 100);
  if (d2) await dialogKnopf(cdp, d2.knoepfe.at(-1)!);
  const gesetzt = await pollUntil<boolean>(cdp, `return (await app.vault.read(app.vault.getAbstractFileByPath(${JSON.stringify(pfad)}))).includes("mail_follow: false") ? true : null;`, 8000, 150);
  pruefe("V36",
    d1.zellen.join("|").includes("mail_follow") && d1.knoepfe.length === 2 && d1.breiten.every((b) => b >= 60) && abgebrochen && gesetzt === true,
    `Zellen ${d1.zellen.join(" | ")}; Knöpfe ${d1.knoepfe.join("/")}; Spaltenbreiten ${d1.breiten.join("/")} px; Abbrechen unverändert: ${String(abgebrochen)}; Ausführen setzt das Feld: ${String(gesetzt)}`);
  // Zurueck auf einen leeren Zielordner: die folgenden Punkte zaehlen Notizen.
  await evaluieren(cdp, `const f = app.vault.getFolderByPath(${JSON.stringify(EML_ZIEL)}); if (f) await app.vault.delete(f, true); return true;`);
  await warte(800);
}

/** V37: zwei Importe nutzen denselben Anhang. Bleibt die zweite Notiz, bleibt die Datei auch beim Zuruecknehmen des ersten Imports; Gegenprobe
 *  im selben Punkt: zeigt niemand mehr auf sie, geht sie (der Link-Index des echten Obsidian ist also vollstaendig genug, um das zu sagen).
 *  Jede Mail traegt zwei Anhaenge: „ABC“ und die JPEG-Anfangsbytes `FF D8 FF E0` (kein UTF-8). Nur der zweite geht den Byte-Weg des
 *  Schnappschusses (obsidian-kit 0.128.0 nahm ihn nicht zurueck, behoben in 0.129.1); an „ABC“ allein bleibt der Punkt dabei gruen. */
async function geteilterAnhang(cdp: Cdp): Promise<void> {
  const datei = "gui-smoke-geteilt.pdf";
  const binaer = "gui-smoke-geteilt.jpg";
  const namen = [datei, binaer];
  const ordner = [`${EML_WURZEL}/geteilt-1`, `${EML_WURZEL}/geteilt-2`];
  const mail = (n: number): string =>
    `From: a@example.org\r\nTo: b@example.org\r\nSubject: Geteilt ${String(n)}\r\nDate: Tue, 19 Aug 2026 16:00:00 +0200\r\nMessage-ID: <geteilt-${String(n)}@example.org>\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary="b"\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nText ${String(n)}\r\n--b\r\nContent-Type: application/pdf; name="${datei}"\r\nContent-Disposition: attachment; filename="${datei}"\r\nContent-Transfer-Encoding: base64\r\n\r\nQUJD\r\n--b\r\nContent-Type: image/jpeg; name="${binaer}"\r\nContent-Disposition: attachment; filename="${binaer}"\r\nContent-Transfer-Encoding: base64\r\n\r\n/9j/4A==\r\n--b--\r\n`;
  const anhaenge = (): Promise<string[]> => evaluieren<string[]>(cdp, `return app.vault.getFiles().filter((f) => ${JSON.stringify(namen)}.includes(f.name)).map((f) => f.name).sort();`);
  /** Die Bytes des Binaeranhangs auf der Platte, hexadezimal. */
  const bytes = (): Promise<string> => evaluieren<string>(cdp, `const f = app.vault.getFiles().find((x) => x.name === ${JSON.stringify(binaer)}); if (!f) return "fehlt";
    return [...new Uint8Array(await app.vault.readBinary(f))].map((b) => b.toString(16).padStart(2, "0")).join(" ");`);
  const leeren = `for (const f of app.vault.getFiles().filter((x) => ${JSON.stringify(namen)}.includes(x.name))) await app.vault.delete(f);
    const z = app.vault.getFolderByPath(${JSON.stringify(EML_ZIEL)}); if (z) await app.vault.delete(z, true);
    const d = app.vault.configDir + "/plugins/${PLUGIN_ID}/snapshots/by-run"; if (await app.vault.adapter.exists(d)) await app.vault.adapter.rmdir(d, true);`;
  const importieren = async (n: number): Promise<boolean> => {
    await clearNotices(cdp);
    await importStarten(cdp, ordner[n - 1]!);
    if ((await vorschau(cdp)) === null) return false;
    await dialogKnopf(cdp, "Import");
    const da = (await warteNotizen(cdp, n, 15_000)) === true;
    await warteMeldung(cdp, "Undo last .eml import");
    await warte(2000);
    return da;
  };
  const zuruecknehmen = async (): Promise<string | null> => {
    await clearNotices(cdp);
    const frage = await ruecknahmeFragen(cdp);
    if (frage === null) return null;
    await bild(cdp, "ruecknahme-geteilt");
    await dialogKnopf(cdp, "Undo import");
    await warteMeldung(cdp, "Import undone");
    await warte(1500);
    return frage;
  };
  const vorher = await evaluieren<boolean>(cdp, `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]; const v = p.settings.profile.saveAttachments;
    p.settings.profile = { ...p.settings.profile, saveAttachments: true };
    ${leeren}
    for (const o of ${JSON.stringify(ordner)}) await app.vault.createFolder(o);
    await app.vault.create(${JSON.stringify(`${ordner[0]!}/a.eml`)}, ${JSON.stringify(mail(1))});
    await app.vault.create(${JSON.stringify(`${ordner[1]!}/b.eml`)}, ${JSON.stringify(mail(2))});
    return v === true;`);
  try {
    if (!(await importieren(1)) || !(await importieren(2))) { pruefe("V37", false, `Import nicht gelaufen — ${await meldungen(cdp)}`); return; }
    const geteilt = await anhaenge();
    const geteiltBytes = await bytes();
    const zwei = await evaluieren<string | null>(cdp, `for (const f of app.vault.getMarkdownFiles()) if (f.path.startsWith(${JSON.stringify(EML_ZIEL + "/")}) && (await app.vault.read(f)).includes("Text 2")) return f.path; return null;`);
    if (!zwei) { pruefe("V37", false, `Notiz der zweiten Mail nicht gefunden: ${JSON.stringify(await zielNotizen(cdp))}`); return; }
    await evaluieren(cdp, `const f = app.vault.getAbstractFileByPath(${JSON.stringify(zwei)}); await app.vault.modify(f, (await app.vault.read(f)) + "\\nvon Hand\\n"); return true;`);
    await warte(2000);
    const frage = await zuruecknehmen();
    const bleibt = await anhaenge();
    const restNotizen = await zielNotizen(cdp);
    // Gegenprobe: ohne die zweite Notiz zeigt niemand mehr auf die Datei, dann geht sie mit ihrem Import.
    await evaluieren(cdp, `${leeren} return true;`);
    await warte(1000);
    if (!(await importieren(1))) { pruefe("V37", false, "Gegenprobe: Import nicht gelaufen"); return; }
    const frei = await zuruecknehmen();
    const nachFrei = await anhaenge();
    const beide = JSON.stringify([...namen].sort());
    pruefe("V37",
      JSON.stringify(geteilt) === beide && geteiltBytes === "ff d8 ff e0" && frage !== null && frage.includes("still links them") && namen.every((n) => frage.includes(n)) && JSON.stringify(bleibt) === beide && restNotizen.length === 1 && restNotizen[0] === zwei &&
        frei !== null && !frei.includes("still links them") && nachFrei.length === 0,
      `Anhänge nach zwei Importen: ${JSON.stringify(geteilt)}, Binärbytes ${geteiltBytes}; Rückfrage nennt sie unter „bleiben“: ${String(frage?.includes("still links them"))}; danach ${JSON.stringify(bleibt)}, Notizen ${JSON.stringify(restNotizen)}; Gegenprobe ohne zweite Notiz: übrig ${JSON.stringify(nachFrei)}, Hinweis „noch verlinkt“: ${String(frei?.includes("still links them"))}`);
  } finally {
    await evaluieren(cdp, `${leeren} const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]; p.settings.profile = { ...p.settings.profile, saveAttachments: ${String(vorher)} }; return true;`).catch(() => undefined);
  }
}

/** V32: ein Ordner mit 500 Mails. Gemessen werden Zeit bis zur Vorschau, das Aufklappen der grossen Gruppe, Import und Ruecknahme. */
async function emlViele(cdp: Cdp): Promise<void> {
  await clearNotices(cdp);
  const vorlage = emlText("viele-N@example.org", "Viele N", "Text N");
  await evaluieren(cdp, `for (let n = 0; n < ${String(VIELE_ANZAHL)}; n++) await app.vault.create(${JSON.stringify(EML_VIELE)} + "/v" + n + ".eml", ${JSON.stringify(vorlage)}.split("N@").join(n + "@").replace("Viele N", "Viele " + n).replace("Text N", "Text " + n)); return true;`);
  await warte(1500);
  const t0 = Date.now();
  if (!(await importStarten(cdp, EML_VIELE))) { pruefe("V32", false, "Ordner im Suchdialog nicht waehlbar"); return; }
  const v = await vorschau(cdp, 60_000);
  const bisVorschau = Date.now() - t0;
  if (v === null) { pruefe("V32", false, `keine Vorschau binnen 60 s — ${await meldungen(cdp)}`); return; }
  const klapp = await evaluieren<{ ms: number; sichtbar: boolean; knopfSichtbar: boolean; hoehe: number }>(cdp,
    `const m = activeDocument.querySelector(".mailstone-import-preview"); const s = m.querySelector(".okit-plan-summary"); const t = performance.now(); s.click();
     await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
     const ms = Math.round(performance.now() - t); const zeile = m.querySelector(".okit-plan-row"); const body = m.querySelector(".mailstone-import-body"); body.scrollTop = body.scrollHeight;
     const k = [...m.querySelectorAll(".modal-button-container button")].at(-1).getBoundingClientRect();
     return { ms, sichtbar: zeile.getBoundingClientRect().height > 0, knopfSichtbar: k.height > 0 && k.bottom <= activeWindow.innerHeight, hoehe: Math.round(body.getBoundingClientRect().height) };`);
  await bild(cdp, "vorschau-500");
  const t1 = Date.now();
  await dialogKnopf(cdp, "Import");
  const alle = await warteNotizen(cdp, VIELE_ANZAHL, 120_000);
  const importMs = Date.now() - t1;
  await warteMeldung(cdp, "Undo last .eml import", 60_000);
  await clearNotices(cdp);
  const t2 = Date.now();
  const frage = await ruecknahmeFragen(cdp);
  const frageMs = Date.now() - t2;
  const t3 = Date.now();
  await dialogKnopf(cdp, "Undo import");
  const zurueck = await warteNotizen(cdp, 0, 120_000);
  await warteMeldung(cdp, "Import undone", 120_000);
  const undoMs = Date.now() - t3;
  pruefe("V32",
    v.gruppen.join() === `New notes: ${String(VIELE_ANZAHL)}` && v.zeilen === VIELE_ANZAHL && klapp.sichtbar && klapp.knopfSichtbar && alle === true && frage !== null && zurueck === true,
    `Vorschau nach ${String(bisVorschau)} ms (${String(v.zeilen)} Zeilen), Aufklappen ${String(klapp.ms)} ms, Knöpfe im Fenster: ${String(klapp.knopfSichtbar)} (Rollbereich ${String(klapp.hoehe)} px); Import ${String(importMs)} ms, Rückfrage nach ${String(frageMs)} ms, Rücknahme ${String(undoMs)} ms, alle Notizen: ${String(alle)}, danach weg: ${String(zurueck)}`);
}

// ── Verbindungstest (Gegenstellen: scripts/vendor/testing/, Quelle im Kit) ─────────

const FAKE_SMTP_PORT = PORT + 3000;
const PROBE_KONTO = SMOKE_ACCOUNT_ID + "-probe";
const GUTES_PASSWORT = "gui-smoke-kein-echtes-passwort";
const FALSCHES_PASSWORT = "falsches-passwort";

async function fakeStarten(skript: string, env: Record<string, string>): Promise<{ ende: () => Promise<void> }> {
  const kind = spawn(process.execPath, [join(REPO_ROOT, "scripts/vendor/testing", skript)], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  const ende = beimAbbruch(async () => { kind.kill(); }, `${skript} beenden`);
  await new Promise<void>((bereit, scheitert) => {
    const frist = setTimeout(() => scheitert(new Error(`${skript} startet nicht`)), 5000);
    kind.stdout.on("data", (d) => { if (String(d).includes("listening")) { clearTimeout(frist); bereit(); } });
  });
  return { ende: () => ende.schliesse() };
}

type Zeile = { klassen: string; text: string };
type Probe = { imap: Zeile; smtp: Zeile; seite: string; maskiert: boolean };

type Suche = <T>(js: string, ms: number) => Promise<{ wo: Cdp; wert: T } | null>;

/** Klickt in der Zeile `name` der Kontenliste den Knopf, auf den `passt` (über `x`) zutrifft; geht erst auf die Unterseite „Connection“, solange die Zeile fehlt. */
const zeileKlicken = (name: string, passt: string): string =>
  `const z = [...document.querySelectorAll(".setting-item")].find((e) => e.querySelector(".setting-item-name")?.textContent === ${JSON.stringify(name)});
   const b = z && [...z.querySelectorAll("button, .clickable-icon")].find((x) => ${passt}); if (b) { b.click(); return true; }
   if (!z) document.querySelectorAll(".setting-item.mod-navigable").forEach((e) => { if (e.querySelector(".setting-item-name")?.textContent === "Connection") e.click(); }); return null;`;

/** Öffnet den Einstellungs-Tab frisch gezeichnet, gibt `aktion` eine Suche über Einstellungs- und Hauptfenster und schließt danach. */
async function inDenEinstellungen<R>(cdp: Cdp, aktion: (suche: Suche, ziele: Cdp[]) => Promise<R>): Promise<R> {
  // Die Kontenliste des Tabs entsteht aus dem Stand beim Zeichnen: neu zeichnen, sonst oeffnet „Edit“ ein Konto von vorhin.
  await evaluieren(cdp, `app.setting.open(); app.setting.openTabById(${JSON.stringify(PLUGIN_ID)});
    app.setting.pluginTabs.find((t) => t.id === ${JSON.stringify(PLUGIN_ID)})?.update?.(); return true;`);
  await warte(1500);
  let fenster: Cdp | null = null;
  const frist = Date.now() + 12_000;
  while (fenster === null && Date.now() < frist) {
    fenster = await attachTo("settings", PORT, VAULT).catch(() => null);
    if (fenster === null) await warte(700);
  }
  const ziele = fenster ? [fenster, cdp] : [cdp];
  const suche: Suche = async <T>(js: string, ms: number) => {
    const bis = Date.now() + ms;
    while (Date.now() < bis) {
      for (const wo of ziele) {
        const wert = await wo.evaluate<T | null>(js).catch(() => null);
        if (wert !== null && wert !== undefined) return { wo, wert };
      }
      await warte(200);
    }
    return null;
  };
  try {
    return await aktion(suche, ziele);
  } finally {
    fenster?.close();
    await schliesseEinstellungen(cdp);
    await warte(500);
  }
}

/** Richtet das Testkonto im Speicher ein, oeffnet seinen Dialog ueber die Einstellungen und drueckt „Test connection“. */
async function verbindungstest(cdp: Cdp, opts: { imapPort: number; smtpPort: number; passwort: string; archiv: string }, bildName?: string): Promise<Probe | null> {
  await evaluieren(cdp,
    `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]; const id = ${JSON.stringify(PROBE_KONTO)};
     p.settings.accounts = [{ id, label: "GUI-Smoke Probe", imap: { host: "127.0.0.1", port: ${String(opts.imapPort)}, tls: "none" },
       smtp: { host: "127.0.0.1", port: ${String(opts.smtpPort)}, tls: "none" }, username: "smoke@example.invalid", secretId: "mailstone-" + id,
       identities: [], defaultIdentityId: "", folders: { inbox: "INBOX", allowlist: "Vault", archive: ${JSON.stringify(opts.archiv)}, sent: "Sent" },
       sync: { enabled: false, intervalMin: 6000, followThreads: false, subfolders: false } }];
     app.secretStorage.setSecret("mailstone-" + id, ${JSON.stringify(opts.passwort)});
     return true;`);
  return inDenEinstellungen(cdp, async (suche, ziele) => {
    const offen = await suche<boolean>(zeileKlicken("GUI-Smoke Probe", `x.textContent === "Edit"`), 8000);
    if (!offen) {
      for (const wo of ziele) console.log(`  Probe: kein „Edit“ — Knöpfe: ${String(await wo.evaluate(`[...document.querySelectorAll("button")].map((b) => b.textContent || b.getAttribute("aria-label")).slice(0, 40).join("|")`).catch((e: unknown) => String(e)))}`);
      return null;
    }
    const getippt = await suche<boolean>(`const m = document.querySelector(".mailstone-probe")?.closest(".modal"); if (!m) return null; const b = [...m.querySelectorAll("button")].find((x) => x.textContent === "Test connection"); if (!b) return null; b.click(); return true;`, 8000);
    if (!getippt) return null;
    const ergebnis = await suche<Probe>(
      `const z = (p) => { const e = document.querySelector(".mailstone-probe-" + p); return e && /is-(ok|error|warning)/.test(e.className) ? { klassen: e.className, text: e.textContent ?? "" } : null; };
       const imap = z("imap"), smtp = z("smtp"); return imap && smtp ? { imap, smtp, seite: document.body.innerText, maskiert: !!document.querySelector('.modal input[type="password"][aria-label="Password"]') } : null;`, 25_000);
    if (ergebnis && bildName) {
      await getippt.wo.evaluate(`document.querySelector(".mailstone-probe").scrollIntoView({ block: "center" })`).catch(() => undefined);
      await warte(300);
      await bild(cdp, bildName, getippt.wo);
    }
    await suche<boolean>(`const m = document.querySelector(".mailstone-probe")?.closest(".modal"); if (!m) return null; [...m.querySelectorAll("button")].find((x) => x.textContent === "Cancel").click(); return true;`, 3000);
    return ergebnis?.wert ?? null;
  });
}

const zeigt = (z: Probe | null): string => (z ? `IMAP „${z.imap.text}“ [${z.imap.klassen.replace(/.*(is-\w+).*/, "$1")}], SMTP „${z.smtp.text}“ [${z.smtp.klassen.replace(/.*(is-\w+).*/, "$1")}]` : "keine zwei Ergebniszeilen");
const ist = (z: Zeile, phase: "ok" | "error" | "warning"): boolean => z.klassen.includes(`is-${phase}`);

async function verbindungstests(cdp: Cdp): Promise<void> {
  const imap = await fakeStarten("fake-imap.mjs", { PORT: String(FAKE_IMAP_PORT) });
  const smtp = await fakeStarten("fake-smtp.mjs", { PORT: String(FAKE_SMTP_PORT), FAKE_SMTP_DIR: join(tmpdir(), `mailstone-smoke-smtp-${String(PORT)}`) });
  try {
    const gut = { imapPort: FAKE_IMAP_PORT, smtpPort: FAKE_SMTP_PORT, passwort: GUTES_PASSWORT, archiv: "Archive" };
    const a = await verbindungstest(cdp, gut, "probe-gut");
    pruefe("V39", a !== null && a.maskiert, a === null ? "kein Dialog" : a.maskiert ? "maskiertes Passwortfeld im Dialog" : "kein maskiertes Feld „Password“");
    pruefe("V33", a !== null && ist(a.imap, "ok") && ist(a.smtp, "ok") && a.imap.text.includes("INBOX") && !a.seite.includes(GUTES_PASSWORT), zeigt(a));
    {
      const ehloLog = join(tmpdir(), `mailstone-smoke-smtp-${String(PORT)}`, "ehlo.log");
      const zeilen = existsSync(ehloLog) ? readFileSync(ehloLog, "utf8").split("\n").filter(Boolean) : [];
      pruefe("V41", zeilen.length > 0 && zeilen.every((z) => z.trim() === "EHLO mailstone.local"), `EHLO-Zeilen der Gegenstelle: ${JSON.stringify(zeilen)}`);
    }
    const falsch = await verbindungstest(cdp, { ...gut, passwort: FALSCHES_PASSWORT }, "probe-falsches-passwort");
    const fehlt = await verbindungstest(cdp, { ...gut, archiv: "Fehlt" }, "probe-fehlender-ordner");
    pruefe("V34",
      falsch !== null && ist(falsch.imap, "error") && ist(falsch.smtp, "ok") && !falsch.seite.includes(FALSCHES_PASSWORT) &&
        fehlt !== null && !ist(fehlt.imap, "ok") && fehlt.imap.text.includes("Fehlt") && ist(fehlt.smtp, "ok"),
      `falsches Passwort: ${zeigt(falsch)}; fehlender Ordner: ${zeigt(fehlt)}`);
    const tot = await verbindungstest(cdp, { ...gut, imapPort: TOTER_PORT, smtpPort: TOTER_PORT }, "probe-toter-port");
    pruefe("V35", tot !== null && ist(tot.imap, "error") && ist(tot.smtp, "error") && !tot.imap.text.includes("Set a password") && !tot.seite.includes(GUTES_PASSWORT), zeigt(tot));
  } finally {
    await evaluieren(cdp, `${SECRET_WEG(JSON.stringify("mailstone-" + PROBE_KONTO))} return true;`).catch(() => undefined);
    await imap.ende();
    await smtp.ende();
  }
}

// ── Test-Mail mit zwei Absendern und Passwort-Zeile ─────────────────────────────────────

const ABSENDER = [SMOKE_ACCOUNT_ID + "-eins", SMOKE_ACCOUNT_ID + "-zwei"];

async function v38_absenderwahl(cdp: Cdp): Promise<void> {
  // Beide Konten zeigen auf den toten Port: es wird nichts gesendet, die Meldung des Fehlschlags belegt, dass die Wahl ankam.
  await evaluieren(cdp,
    `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
     p.settings.accounts = ${JSON.stringify(ABSENDER)}.map((id) => ({ id, label: id, imap: { host: "127.0.0.1", port: ${String(TOTER_PORT)}, tls: "none" },
       smtp: { host: "127.0.0.1", port: ${String(TOTER_PORT)}, tls: "none" }, username: "smoke@example.invalid", secretId: "mailstone-" + id,
       identities: [{ id: "i", address: id + "@example.invalid", name: id }], defaultIdentityId: "i",
       folders: { inbox: "INBOX", allowlist: "Vault", archive: "Archive", sent: "Sent" }, sync: { enabled: false, intervalMin: 6000, followThreads: false, subfolders: false } }));
     for (const k of p.settings.accounts) app.secretStorage.setSecret(k.secretId, "gui-smoke-kein-echtes-passwort");
     return true;`);
  try {
    await clearNotices(cdp);
    await evaluieren(cdp, `app.commands.executeCommandById("${PLUGIN_ID}:send-test-mail"); return true;`);
    const zeilen = await pollUntil<number>(cdp, `const n = activeDocument.querySelectorAll(".prompt .suggestion-item").length; return n > 0 ? n : null;`, 5000, 100);
    if (zeilen !== null) await clickReal(cdp, `activeDocument.querySelectorAll(".prompt .suggestion-item")[1]`, 150);
    const meldung = await pollUntil<string>(cdp, `const t = [...activeDocument.querySelectorAll(".notice")].map((n) => n.textContent ?? "").join(" | "); return t ? t : null;`, 20_000, 150);
    pruefe("V38", zeilen === 2 && meldung !== null, `${String(zeilen)} Zeilen, Meldung: ${meldung ?? "keine (stiller Abbruch)"}`);
    await clearNotices(cdp);
  } finally {
    for (const id of ABSENDER) await evaluieren(cdp, `${SECRET_WEG(JSON.stringify("mailstone-" + id))} return true;`).catch(() => undefined);
    await evaluieren(cdp, `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settings.accounts = []; return true;`).catch(() => undefined);
  }
}

/** Ein Konto wie aus 0.22.1 (kein Vault-Salz, Kennung `mailstone-<id>`): nach dem Neustart zeigt es auf den festen Eintrag mit demselben Wert. */
async function v40_passwortUebernahme(cdp: Cdp): Promise<void> {
  const id = SMOKE_ACCOUNT_ID + "-alt";
  const alt = "mailstone-" + id;
  const wert = "gui-smoke-altes-passwort";
  const plugin = `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]`;
  await evaluieren(cdp,
    `const p = ${plugin};
     p.settings.vaultSalt = "";
     p.settings.accounts = [{ id: ${JSON.stringify(id)}, label: "Alt", imap: { host: "127.0.0.1", port: ${String(TOTER_PORT)}, tls: "none" },
       smtp: { host: "127.0.0.1", port: ${String(TOTER_PORT)}, tls: "none" }, username: "smoke@example.invalid", secretId: ${JSON.stringify(alt)},
       identities: [], defaultIdentityId: "", folders: { inbox: "INBOX", allowlist: "Vault", archive: "Archive", sent: "Sent" }, sync: { enabled: false, intervalMin: 6000, followThreads: false, subfolders: false } }];
     app.secretStorage.setSecret(${JSON.stringify(alt)}, ${JSON.stringify(wert)});
     await p.saveSettings();
     return true;`);
  let neu = alt;
  try {
    await neuLaden(cdp, "v40");
    const r = await evaluieren<{ kennung: string; gelesen: boolean; altDa: boolean }>(cdp,
      `const a = ${plugin}.settings.accounts[0]; const s = app.secretStorage;
       return { kennung: a?.secretId ?? "", gelesen: !!a && s.getSecret(a.secretId) === ${JSON.stringify(wert)}, altDa: s.getSecret(${JSON.stringify(alt)}) === ${JSON.stringify(wert)} };`);
    neu = r.kennung || alt;
    pruefe("V40", r.gelesen && r.altDa && r.kennung !== alt, `Kennung ${r.kennung}, Wert ${r.gelesen ? "gelesen" : "NICHT gelesen"}, alter Eintrag ${r.altDa ? "erhalten" : "WEG"}`);
  } finally {
    for (const k of new Set([alt, neu])) await evaluieren(cdp, `${SECRET_WEG(JSON.stringify(k))} return true;`).catch(() => undefined);
    await evaluieren(cdp, `${plugin}.settings.accounts = []; await ${plugin}.saveSettings(); return true;`).catch(() => undefined);
  }
}

// ── Konto, Server und Passwort (zwei Fake-IMAP, Änderung von außen, Übernahme) ──────────

const ZUGANG_KONTO = SMOKE_ACCOUNT_ID + "-zugang";
const ZUGANG_LABEL = "GUI-Smoke Zugang";
const ZUGANG_ORDNER = "GuiSmokeZugang";
const EIGENER_EINTRAG = "gui-smoke-eigener-eintrag";
const ZUGANG_A = PORT + 1;
const ZUGANG_B = PORT + 2;
const PLUGIN_JS = `app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]`;

type ZaehlFake = { anmeldungen: () => number; ende: () => Promise<void> };

/** Fake-IMAP, der mitzählt, wie oft sich jemand mit Zugangsdaten anmeldet (er protokolliert sie maskiert). */
async function zaehlFake(port: number): Promise<ZaehlFake> {
  const kind = spawn(process.execPath, [join(REPO_ROOT, "scripts/vendor/testing/fake-imap.mjs")], { env: { ...process.env, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  const ende = beimAbbruch(async () => { kind.kill(); }, "Fake-IMAP beenden");
  let aus = "";
  await new Promise<void>((bereit, scheitert) => {
    const frist = setTimeout(() => scheitert(new Error(`Fake-IMAP startet nicht auf ${String(port)}`)), 5000);
    kind.stdout.on("data", (d) => { aus += String(d); if (aus.includes("listening on")) { clearTimeout(frist); bereit(); } });
  });
  return { anmeldungen: () => (aus.match(/\[fake-imap\] < \S+ (AUTHENTICATE|LOGIN)\b/g) ?? []).length, ende: () => ende.schliesse() };
}

/** Setzt genau ein Konto (ohne Passwort) und speichert; der IMAP-Server ist `host:port`, SMTP zeigt auf den toten Port. */
async function zugangKonto(cdp: Cdp, id: string, host: string, port: number, secretId = "mailstone-" + id): Promise<void> {
  await evaluieren(cdp,
    `const p = ${PLUGIN_JS};
     p.settings.accounts = [{ id: ${JSON.stringify(id)}, label: ${JSON.stringify(ZUGANG_LABEL)}, imap: { host: ${JSON.stringify(host)}, port: ${String(port)}, tls: "none" },
       smtp: { host: "127.0.0.1", port: ${String(TOTER_PORT)}, tls: "none" }, username: "smoke@example.invalid", secretId: ${JSON.stringify(secretId)},
       identities: [], defaultIdentityId: "", folders: { inbox: "INBOX", allowlist: "Vault", archive: "Archive", sent: "Sent" },
       sync: { enabled: false, intervalMin: 6000, followThreads: false, subfolders: false } }];
     p.settings.profile = { ...p.settings.profile, folder: ${JSON.stringify(ZUGANG_ORDNER)}, pseudonymize: "off" };
     await p.saveSettings(); return true;`);
  await warte(400);
}

/** `loadSettings` setzt IMAP beim Einlesen auf TLS zurück; der Fake spricht Klartext (Loopback), deshalb nur im Speicher. */
const ohneTls = (cdp: Cdp): Promise<boolean> => evaluieren<boolean>(cdp, `const a = ${PLUGIN_JS}.settings.accounts[0]; a.imap.tls = "none"; a.smtp.tls = "none"; return true;`);

type Lauf = { ok: boolean; code?: string };
const abgleich = (cdp: Cdp, id: string): Promise<Lauf> =>
  evaluieren<Lauf>(cdp, `const r = await ${PLUGIN_JS}.syncService.syncAccount(${JSON.stringify(id)}); return { ok: r.ok, code: r.code };`);

/** Tippt das Passwort in den Konto-Dialog und bestätigt mit „OK“, wie die Person es tut. `true`, wenn der Schlüsselbund es danach unter der Kennung des Kontos führt. */
async function passwortImDialog(cdp: Cdp): Promise<boolean> {
  await inDenEinstellungen(cdp, async (suche) => {
    if (!(await suche<boolean>(zeileKlicken(ZUGANG_LABEL, `x.textContent === "Edit"`), 8000))) return false;
    return (await suche<boolean>(
      `const i = document.querySelector('.modal input[type="password"][aria-label="Password"]'); if (!i) return null;
       i.value = ${JSON.stringify(GUTES_PASSWORT)}; i.dispatchEvent(new Event("input", { bubbles: true })); i.dispatchEvent(new Event("change", { bubbles: true }));
       const b = [...i.closest(".modal").querySelectorAll("button")].find((x) => x.textContent === "OK"); if (!b) return null; b.click(); return true;`, 8000)) !== null;
  });
  return (await pollUntil<boolean>(cdp, `const a = ${PLUGIN_JS}.settings.accounts[0]; return app.secretStorage.getSecret(a.secretId) === ${JSON.stringify(GUTES_PASSWORT)} ? true : null;`, 5000, 100)) === true;
}

/** „Test connection“ im Konto-Dialog; liefert die IMAP-Zeile und schließt mit „Cancel“. */
async function imapTestImDialog(cdp: Cdp): Promise<Zeile | null> {
  return inDenEinstellungen(cdp, async (suche) => {
    if (!(await suche<boolean>(zeileKlicken(ZUGANG_LABEL, `x.textContent === "Edit"`), 8000))) return null;
    if (!(await suche<boolean>(`const m = document.querySelector(".mailstone-probe")?.closest(".modal"); const b = m && [...m.querySelectorAll("button")].find((x) => x.textContent === "Test connection"); if (!b) return null; b.click(); return true;`, 8000))) return null;
    const zeile = await suche<Zeile>(`const e = document.querySelector(".mailstone-probe-imap"); return e && /is-(ok|error|warning)/.test(e.className) ? { klassen: e.className, text: e.textContent ?? "" } : null;`, 25_000);
    await suche<boolean>(`const m = document.querySelector(".mailstone-probe")?.closest(".modal"); if (!m) return null; [...m.querySelectorAll("button")].find((x) => x.textContent === "Cancel").click(); return true;`, 3000);
    return zeile?.wert ?? null;
  });
}

async function zugangSecretsWeg(cdp: Cdp): Promise<void> {
  await evaluieren(cdp, `for (const a of ${PLUGIN_JS}.settings.accounts) for (const k of [a.secretId, a.previousSecretId]) if (k) ${SECRET_WEG("k")} return true;`).catch(() => undefined);
}

/** Schreibt `data.json` neu, wie es der Sync vom anderen Gerät tut, und wartet, bis das Plugin den Stand hat. Liefert den Weg, auf dem er ankam. */
async function serverVonAussen(cdp: Cdp, datenDatei: string, host: string, port: number): Promise<string | null> {
  const stand = JSON.parse(readFileSync(datenDatei, "utf8")) as { settings: { accounts: { imap: { host: string; port: number } }[] } };
  const imap = stand.settings.accounts[0]?.imap;
  if (!imap) return null;
  imap.host = host;
  imap.port = port;
  writeFileSync(datenDatei, JSON.stringify(stand, null, 2));
  const da = `const i = ${PLUGIN_JS}.settings.accounts[0]?.imap; return i && i.host === ${JSON.stringify(host)} && i.port === ${String(port)} ? true : null;`;
  if ((await pollUntil<boolean>(cdp, da, 8000, 200)) === true) return "onExternalSettingsChange von Obsidian";
  await evaluieren(cdp, `await ${PLUGIN_JS}.onExternalSettingsChange(); return true;`);
  return (await pollUntil<boolean>(cdp, da, 5000, 200)) === true ? "onExternalSettingsChange vom Treiber aufgerufen" : null;
}

type Aenderung = { punkt: PunktId; id: string; host: string; port: number; ziel: ZaehlFake; derselbe: boolean };

/** Passwort für Server A speichern, Server von außen ändern, dann Abgleich und Verbindungstest: was kommt am neuen Ziel an, und wird gefragt? */
async function nachAenderungVonAussen(cdp: Cdp, datenDatei: string, a: ZaehlFake, o: Aenderung): Promise<void> {
  try {
    await zugangKonto(cdp, o.id, "127.0.0.1", ZUGANG_A);
    const gespeichert = await passwortImDialog(cdp);
    await ohneTls(cdp);
    const vorA = a.anmeldungen();
    const erster = await abgleich(cdp, o.id);
    if (!gespeichert || !erster.ok || a.anmeldungen() === vorA) {
      nichtErreicht(o.punkt, `Ausgangslage fehlt: gespeichert=${String(gespeichert)}, Abgleich ${JSON.stringify(erster)}`);
      return;
    }
    await clearNotices(cdp);
    await warte(1500);
    const vorher = o.ziel.anmeldungen();
    const weg = await serverVonAussen(cdp, datenDatei, o.host, o.port);
    if (weg === null) { nichtErreicht(o.punkt, "die Änderung von außen kam nicht im Plugin an"); return; }
    const gefragt = (await pollUntil<boolean>(cdp, `return [...activeDocument.querySelectorAll(".notice")].some((n) => /another device changed the server/.test(n.textContent ?? "")) ? true : null;`, 3000, 100)) === true;
    await ohneTls(cdp);
    const lauf = await abgleich(cdp, o.id);
    const test = await imapTestImDialog(cdp);
    await warte(500);
    const angemeldet = o.ziel.anmeldungen() - vorher;
    const befund = `${weg}; neues Ziel ${o.host}:${String(o.port)}: ${String(angemeldet)} Anmeldungen, Abgleich ${lauf.ok ? "ok" : String(lauf.code)}, Test „${test?.text ?? "keine Zeile"}“, Rückfrage-Meldung ${gefragt ? "ja" : "nein"}`;
    if (o.derselbe) {
      pruefe(o.punkt, lauf.ok && angemeldet > 0 && !gefragt && test !== null && ist(test, "ok"), befund);
    } else if (angemeldet !== 0 || !gefragt || test === null || ist(test, "ok")) {
      pruefe(o.punkt, false, befund);
    } else {
      // Gegenprobe im Punkt: nach der Eingabe erreicht die Anmeldung das neue Ziel, die null Anmeldungen davor lagen also nicht an der Gegenstelle.
      await passwortImDialog(cdp);
      await ohneTls(cdp);
      const vorEingabe = o.ziel.anmeldungen();
      await abgleich(cdp, o.id);
      const erreicht = o.ziel.anmeldungen() > vorEingabe;
      pruefe(o.punkt, erreicht, `${befund}; nach neuer Eingabe ${erreicht ? "Anmeldung" : "KEINE Anmeldung"} dort`);
    }
  } finally {
    await zugangSecretsWeg(cdp);
    await clearNotices(cdp).catch(() => undefined);
  }
}

async function v49_rueckfrageBeimEntfernen(cdp: Cdp): Promise<void> {
  const id = ZUGANG_KONTO + "-entfernen";
  const wert = "gui-smoke-eigener-wert";
  await evaluieren(cdp, `app.secretStorage.setSecret(${JSON.stringify(EIGENER_EINTRAG)}, ${JSON.stringify(wert)}); return true;`);
  try {
    await zugangKonto(cdp, id, "127.0.0.1", ZUGANG_A, EIGENER_EINTRAG);
    await evaluieren(cdp, `await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); return true;`);
    await warte(1500);
    const text = await inDenEinstellungen(cdp, async (suche) => {
      if (!(await suche<boolean>(zeileKlicken(ZUGANG_LABEL, `/delete|remove/i.test(x.getAttribute("aria-label") ?? "")`), 8000))) return null;
      const frage = await suche<string>(`const m = [...document.querySelectorAll(".modal")].find((x) => /Remove this account/.test(x.textContent ?? "")); return m ? m.textContent : null;`, 5000);
      await suche<boolean>(`const m = [...document.querySelectorAll(".modal")].find((x) => /Remove this account/.test(x.textContent ?? "")); const b = m && [...m.querySelectorAll("button")].find((x) => x.textContent === "Remove"); if (!b) return null; b.click(); return true;`, 3000);
      return frage?.wert ?? null;
    });
    const danach = await pollUntil<boolean>(cdp, `return ${PLUGIN_JS}.settings.accounts.length === 0 ? true : null;`, 5000, 100);
    const bleibt = await evaluieren<boolean>(cdp, `return app.secretStorage.getSecret(${JSON.stringify(EIGENER_EINTRAG)}) === ${JSON.stringify(wert)};`);
    if (text === null) { nichtErreicht("V49", "keine Rückfrage zum Entfernen erreicht"); return; }
    pruefe("V49", /keychain entry you picked yourself stays/.test(text) && danach === true && bleibt, `Rückfrage „${text}“; Konto ${danach === true ? "entfernt" : "noch da"}, selbst gewählter Eintrag ${bleibt ? "bleibt" : "WEG"}`);
  } finally {
    await zugangSecretsWeg(cdp);
    await evaluieren(cdp, `${SECRET_WEG(JSON.stringify(EIGENER_EINTRAG))} return true;`).catch(() => undefined);
  }
}

/** Konto und Passwort mit dem veröffentlichten Bau (`--alt-bau <ordner>`) speichern, dann den gebauten Stand in dasselbe Profil und denselben Vault legen. */
async function v50_uebernahme(cdp: Cdp, a: ZaehlFake, pluginOrdner: string): Promise<void> {
  if (ALT_BAU === undefined) { nichtErreicht("V50", "--alt-bau <ordner mit main.js, manifest.json, styles.css der veröffentlichten Fassung> fehlt"); return; }
  const id = ZUGANG_KONTO + "-uebernahme";
  const dateien = ["main.js", "manifest.json", "styles.css"];
  const legen = (von: string): void => { for (const d of dateien) copyFileSync(join(von, d), join(pluginOrdner, d)); };
  const neuStarten = `await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); return true;`;
  try {
    legen(ALT_BAU);
    // Das Gerät soll so dastehen wie vor dem Update: ohne das Verzeichnis, das frühere Punkte dieses Laufs angelegt haben.
    await evaluieren(cdp, `await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); app.saveLocalStorage("${PLUGIN_ID}-secrets", null); await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); return true;`);
    await warte(1500);
    await zugangKonto(cdp, id, "127.0.0.1", ZUGANG_A);
    const gespeichert = await passwortImDialog(cdp);
    await ohneTls(cdp);
    const alt = await abgleich(cdp, id);
    if (!gespeichert || !alt.ok) { nichtErreicht("V50", `veröffentlichte Fassung: gespeichert=${String(gespeichert)}, Abgleich ${JSON.stringify(alt)}`); return; }
    legen(REPO_ROOT);
    await clearNotices(cdp);
    await neuLaden(cdp, "v50");
    await ohneTls(cdp);
    const vorher = a.anmeldungen();
    const neu = await abgleich(cdp, id);
    const meldung = await meldungen(cdp);
    const angemeldet = a.anmeldungen() - vorher;
    const gleich = readFileSync(join(ALT_BAU, "main.js"), "utf8") === readFileSync(join(REPO_ROOT, "main.js"), "utf8");
    pruefe("V50", neu.ok && angemeldet > 0 && !/password/i.test(meldung), `alt: Abgleich ok; neu: ${neu.ok ? "ok" : String(neu.code)}, ${String(angemeldet)} Anmeldungen, Meldungen „${meldung}“${gleich ? " (beide Baue gleich)" : ""}`);
  } finally {
    await zugangSecretsWeg(cdp);
    legen(REPO_ROOT);
    await evaluieren(cdp, neuStarten).catch(() => undefined);
    await warte(1000);
  }
}

async function zugangPruefen(cdp: Cdp, datenDatei: string, pluginOrdner: string): Promise<void> {
  const profil = await evaluieren<string>(cdp, `return JSON.stringify(${PLUGIN_JS}.settings.profile);`);
  const a = await zaehlFake(ZUGANG_A);
  const b = await zaehlFake(ZUGANG_B);
  try {
    await nachAenderungVonAussen(cdp, datenDatei, a, { punkt: "V46", id: ZUGANG_KONTO + "-server", host: "localhost", port: ZUGANG_B, ziel: b, derselbe: false });
    await nachAenderungVonAussen(cdp, datenDatei, a, { punkt: "V47", id: ZUGANG_KONTO + "-port", host: "127.0.0.1", port: ZUGANG_B, ziel: b, derselbe: true });
    await nachAenderungVonAussen(cdp, datenDatei, a, { punkt: "V48", id: ZUGANG_KONTO + "-name", host: "localhost", port: ZUGANG_A, ziel: a, derselbe: false });
    await v49_rueckfrageBeimEntfernen(cdp);
    await v50_uebernahme(cdp, a, pluginOrdner);
  } finally {
    await evaluieren(cdp, `const p = ${PLUGIN_JS}; p.settings.accounts = []; p.settings.profile = JSON.parse(${JSON.stringify(profil)}); await p.saveSettings();
      const f = app.vault.getAbstractFileByPath(${JSON.stringify(ZUGANG_ORDNER)}); if (f) await app.vault.delete(f, true); return true;`).catch(() => undefined);
    await a.ende();
    await b.ende();
  }
}

// ── Lauf ────────────────────────────────────────────────────────────────────────────────

/** Die offene CDP-Verbindung, damit der Abbruchpfad sie schliessen kann.
 *
 *  Gemessen 2026-09-05: nach einem Abbruch NACH `attachTo` (hier: `requireEigenerBuild`
 *  wirft, weil im Vault ein anderer Build liegt) druckte der Treiber seine Meldung und lief
 *  DANACH ACHT MINUTEN weiter — 0 % CPU, wartend. Der offene Socket haelt Nodes Event-Loop am
 *  Leben; `process.exitCode` beendet nichts, es setzt nur den Code fuer ein Ende, das nie
 *  kommt. Sichtbar wird das erst, wenn jemand die Ausgabe pipet (dann steht sie bis zum Ende
 *  im Puffer und der Lauf sieht aus wie haengend) — im Terminal liest man die Meldung und
 *  haelt den Prozess fuer fertig, waehrend er den Debug-Port belegt.
 *
 *  Der Erfolgspfad schliesst im `finally` weiter unten; das hier deckt die Abbrueche davor. */
let offeneVerbindung: Cdp | null = null;

/**
 * Versand-Plugin-API (Task 6 der Versand-API-Runde).
 *
 * Der Aufruf aus dem RENDERER ist exakt der Weg eines fremden Plugins — Unit-Tests koennen
 * strukturell nicht zeigen, dass der Vertrag am echten Plugin-Objekt haengt und die
 * Renderer-Grenze JSON-tauglich uebersteht.
 *
 * ⚠️ Der erfolgreiche Versand wird hier bewusst NICHT gefahren: er verschickte echte Mail.
 * Geprueft werden Flaeche, `status()`, der `not-configured`-Pfad und der Modal-Pfad mit
 * Abbruch. Der Versand selbst ist durch die SendService-Tests aus M2 gedeckt (inkl. des
 * Echt-Versandtests gegen mailbox.org).
 *
 * Das Smoke-Testkonto traegt `identities: []` (s. testkontoSetzen) — ohne Identitaet liefert
 * `transportAccounts` eine leere Liste und die API meldet `not-configured`. V23 nutzt genau
 * das; V24 setzt fuer seinen Lauf eine Identitaet und nimmt sie danach zurueck.
 */
async function versandApiPruefen(cdp: Cdp): Promise<void> {
  // Zustandsfrei: haengt die API ueberhaupt am Plugin-Objekt?
  const flaeche = await evaluieren<string>(
    cdp,
    `const a = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}]?.api;
     return a ? Object.keys(a).sort().join(",") : "keine api";`,
  );
  // Flaechen-Waechter: faellt jemand auf die Idee, das interne Objekt durchzureichen
  // (`this.api = this.facade`), faellt es genau hier auf.
  pruefe("V21",
    flaeche === "apiVersion,send,status", `Flaeche: ${flaeche}`);

  // ── Vorzustand sichern ──────────────────────────────────────────────────────────────
  // ⚠️ Dieser Abschnitt stellt JEDEN Zustand selbst her, den er misst, statt sich auf einen
  // frueheren Pruefpunkt zu verlassen. Der erste Entwurf tat das Gegenteil: er suchte das
  // Smoke-Testkonto und setzte ihm eine Identitaet. Gemessen 2026-09-06 war zu diesem
  // Zeitpunkt ein ANDERES Konto aktiv, das `find` lief ins Leere, der ungeprueft
  // gebliebene Rueckgabewert verschwieg es — und V24 fiel aus einem Grund durch, der nichts
  // mit dem Prueflings-Verhalten zu tun hatte.
  // Gemessen 2026-09-06: zum Zeitpunkt dieses Abschnitts ist `settings.accounts` LEER — ein
  // frueherer Pruefpunkt raeumt sie ab. Deshalb bringt dieser Abschnitt sein eigenes Konto mit,
  // statt eines vorzufinden: er setzt die ganze Liste, misst, und stellt die vorherige Liste
  // exakt wieder her.
  const vorherigeKonten = await evaluieren<string>(
    cdp,
    `return JSON.stringify(app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].settings.accounts);`,
  );
  const API_KONTO_ID = "gui-smoke-api-konto";

  try {
    // ── Ohne Identitaet: not-configured, und ZWINGEND kein Modal ────────────────────────
    const geleert = await evaluieren<boolean>(
      cdp,
      `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
       p.settings.accounts = [{
         id: ${JSON.stringify(API_KONTO_ID)}, label: "GUI-Smoke API-Konto",
         imap: { host: "127.0.0.1", port: 1, tls: "implicit" },
         smtp: { host: "127.0.0.1", port: 1, tls: "implicit" },
         username: "api@example.invalid", secretId: "mailstone-" + ${JSON.stringify(API_KONTO_ID)},
         identities: [], defaultIdentityId: "",
         folders: { inbox: "INBOX", allowlist: "Vault", archive: "Archive", sent: "Sent" },
         sync: { enabled: false, intervalMin: 6000 },
       }];
       await p.saveSettings();
       return p.settings.accounts.length === 1 && p.settings.accounts[0].identities.length === 0;`,
    );
    if (!geleert) throw new Error("V22/V23: eigenes Konto ohne Identitaet liess sich nicht herstellen — Messung ungueltig");
    await warte(300);

    const status = await evaluieren<string>(
      cdp, `return JSON.stringify(app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].api.status());`);
    pruefe("V22",
      status.includes('"ready":false') && status.includes("not-configured"), status);

    // Den Nutzer zu fragen, was er nicht entscheiden kann, waere Klickweg ohne Ertrag.
    const modalsVor = await evaluieren<number>(cdp, `return document.querySelectorAll(".modal-container").length;`);
    const ohneKonto = await evaluieren<string>(
      cdp,
      `return JSON.stringify(await app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].api.send({
         callerId: "gui-smoke-fremd", to: ["probe@example.invalid"], subject: "Smoke", body: "Text" }));`,
    );
    const modalsNach = await evaluieren<number>(cdp, `return document.querySelectorAll(".modal-container").length;`);
    pruefe("V23",
      ohneKonto.includes("not-configured") && modalsVor === modalsNach,
      `${ohneKonto}, Modals ${String(modalsVor)} -> ${String(modalsNach)}`);

    // ── Mit Identitaet: das Modal muss aufgehen ─────────────────────────────────────────
    const gesetzt = await evaluieren<boolean>(
      cdp,
      `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
       const k = p.settings.accounts.find(a => a.id === ${JSON.stringify(API_KONTO_ID)});
       if (!k) return false;
       k.identities = [{ id: "smoke", address: "smoke@example.invalid", name: "GUI-Smoke" }];
       k.defaultIdentityId = "smoke";
       await p.saveSettings();
       return p.api.status().ready === true;`,
    );
    if (!gesetzt) throw new Error("V24: sendefaehiger Zustand liess sich nicht herstellen — Messung ungueltig");
    await warte(300);

    await evaluieren(
      cdp,
      `window.__ms_probe = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].api.send({
         callerId: "gui-smoke-fremd", to: ["probe@example.invalid"], subject: "Smoke", body: "Textzeile" });
       return true;`,
    );
    const modalDa = await pollUntil<boolean>(
      cdp, `return !!document.querySelector(".mailstone-consent-body");`, 8000, 200);
    if (modalDa !== true) {
      pruefe("V24", false, "kein Modal binnen 8 s");
      await evaluieren(cdp, `delete window.__ms_probe; return true;`).catch(() => undefined);
    } else {
      await clickReal(
        cdp,
        `[...document.querySelectorAll(".modal-button-container button")].find(b => /Abbrechen|Cancel/.test(b.textContent))`,
        150,
      );
      const ausgang = await evaluieren<string>(cdp, `const r = await window.__ms_probe; delete window.__ms_probe; return JSON.stringify(r);`);
      pruefe("V24",
        ausgang.includes("declined"), ausgang);
    }
  } finally {
    // Zurueckgeben, was da war — und am Ergebnis belegen, nicht annehmen (dieselbe Doktrin
    // wie beim TaskNotes-Slot weiter oben). Ein fehlgeschlagener Restore darf nicht
    // stillschweigend durchrutschen.
    const zurueck = await evaluieren<boolean>(
      cdp,
      `const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
       p.settings.accounts = JSON.parse(${JSON.stringify(vorherigeKonten)});
       await p.saveSettings();
       return JSON.stringify(p.settings.accounts) === ${JSON.stringify(vorherigeKonten)};`,
    ).catch(() => false);
    if (!zurueck) {
      throw new Error(
        "Versand-API-Abschnitt: Kontenliste NICHT auf den Vorzustand zurueckgesetzt — " +
          "der Vault-Zustand ist veraendert.",
      );
    }
  }
}

// ── Unterordner (Gegenstelle: fake-imap aus dem Kit, Postfach `Baum` mit zwei Ebenen) ────

/** Fester Abstand zum CDP-Port: parallele Laeufe anderer Ports kollidieren nicht. */
const FAKE_IMAP_PORT = PORT + 2000;
const BAUM_KONTO = SMOKE_ACCOUNT_ID + "-baum";
const BAUM_ORDNER = "GuiSmokeBaum";

/** Handelt am Fake wie ein Mailprogramm: eine eigene Verbindung, SELECT, dann ein UID-Kommando. */
function handleImFake(ordnerName: string, kommando: string): Promise<void> {
  const schritte = [`m1 SELECT "${ordnerName}"`, `m2 ${kommando}`];
  return new Promise((fertig, scheitert) => {
    const s = connect(FAKE_IMAP_PORT, "127.0.0.1");
    let puffer = "";
    let n = 0;
    const frist = setTimeout(() => { s.destroy(); scheitert(new Error(`Fake-IMAP antwortet nicht: ${puffer}`)); }, 5000);
    s.on("error", scheitert);
    s.on("data", (d) => {
      puffer += d.toString("utf8");
      const erwartet = n === 0 ? /^\* OK/m : new RegExp(`^m${String(n)} OK`, "m");
      if (!erwartet.test(puffer)) return;
      puffer = "";
      const naechster = schritte[n];
      n += 1;
      if (naechster === undefined) { clearTimeout(frist); s.end(); fertig(); } else s.write(`${naechster}\r\n`);
    });
  });
}

async function v27_unterordner(cdp: Cdp): Promise<void> {
  const kind = spawn(process.execPath, [join(REPO_ROOT, "scripts/vendor/testing/fake-imap.mjs")], { env: { ...process.env, PORT: String(FAKE_IMAP_PORT) }, stdio: ["ignore", "pipe", "pipe"] });
  const ende = beimAbbruch(async () => { kind.kill(); }, "Fake-IMAP beenden");
  const weg = `const f = app.vault.getFolderByPath(${JSON.stringify(BAUM_ORDNER)}); if (f) await app.vault.delete(f, true);`;
  try {
    await new Promise<void>((bereit, scheitert) => {
      const frist = setTimeout(() => scheitert(new Error("Fake-IMAP startet nicht")), 5000);
      kind.stdout.on("data", (d) => { if (String(d).includes("listening on")) { clearTimeout(frist); bereit(); } });
    });
    // Nur im Speicher (kein saveSettings): `tls: "none"` bietet die Oberflaeche nie an und `loadSettings` wuerde es reparieren.
    await evaluieren(
      cdp,
      `${weg}
       const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
       const id = ${JSON.stringify(BAUM_KONTO)};
       p.settings.accounts = [{ id, label: "GUI-Smoke Baum", imap: { host: "127.0.0.1", port: ${String(FAKE_IMAP_PORT)}, tls: "none" },
         smtp: { host: "127.0.0.1", port: ${String(FAKE_IMAP_PORT)}, tls: "none" }, username: "smoke@example.invalid", secretId: "mailstone-" + id,
         identities: [], defaultIdentityId: "", folders: { inbox: "INBOX", allowlist: "Baum", archive: "Archive", sent: "Sent" },
         sync: { enabled: false, intervalMin: 6000, followThreads: false, subfolders: true } }];
       p.settings.profile = { ...p.settings.profile, folder: ${JSON.stringify(BAUM_ORDNER)}, yearSubfolder: true, saveEml: true, pseudonymize: "off", serverMarkers: true, keywordNames: "" };
       app.secretStorage.setSecret("mailstone-" + id, "gui-smoke-kein-echtes-passwort");
       return true;`,
    );
    const lauf = (): Promise<{ ok: boolean; counts?: Record<string, number>; code?: string; detail?: string }> =>
      evaluieren(cdp, `return await app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}].syncService.syncAccount(${JSON.stringify(BAUM_KONTO)});`);
    const stand = `return app.vault.getFiles().filter((f) => f.path.startsWith(${JSON.stringify(BAUM_ORDNER + "/")}))
       .map((f) => ({ path: f.path, source: app.metadataCache.getFileCache(f)?.frontmatter?.mail_source ?? "", id: app.metadataCache.getFileCache(f)?.frontmatter?.mail_id ?? "" }));`;
    type Datei = { path: string; source: string; id: string };
    const erster = await lauf();
    const nachErstem = await pollUntil<Datei[]>(cdp, `const s = await (async () => { ${stand} })(); return s.filter((d) => d.id !== "").length === 3 ? s : null;`, 10000, 200);
    const ordner = (d: Datei[]): string[] => d.filter((x) => x.id !== "").map((x) => x.path.slice(0, x.path.lastIndexOf("/"))).sort();
    const soll = [`${BAUM_ORDNER}/2026`, `${BAUM_ORDNER}/Projekt A/2026`, `${BAUM_ORDNER}/Projekt A/Tief/2026`].sort();
    if (!erster.ok || nachErstem === null || JSON.stringify(ordner(nachErstem)) !== JSON.stringify(soll)) {
      pruefe("V27", false, `erster Lauf ${JSON.stringify(erster)}, Ordner ${JSON.stringify(nachErstem && ordner(nachErstem))}`);
      return;
    }
    await handleImFake("Baum/Projekt A", `UID MOVE 1 "Baum/Projekt A/Tief"`);
    const zweiter = await lauf();
    const neu = await pollUntil<Datei[]>(cdp, `const s = await (async () => { ${stand} })(); const n = s.find((d) => d.id === "ebene-eins@example.net"); return n && n.source.endsWith("/Tief") ? s : null;`, 10000, 200);
    const notiz = neu?.find((d) => d.id === "ebene-eins@example.net");
    const emlDort = neu?.some((d) => d.path.startsWith(`${BAUM_ORDNER}/Projekt A/Tief/2026/_eml/`) && notiz && d.path.endsWith(notiz.path.slice(notiz.path.lastIndexOf("/") + 1).replace(/\.md$/, ".eml")));
    const altLeer = neu?.every((d) => d.path.slice(0, d.path.lastIndexOf("/")) !== `${BAUM_ORDNER}/Projekt A/2026`);
    const ok = zweiter.ok && zweiter.counts?.["moved"] === 1 && zweiter.counts?.["detached"] === 0 && zweiter.counts?.["created"] === 0 &&
      notiz?.path.startsWith(`${BAUM_ORDNER}/Projekt A/Tief/2026/`) === true && notiz.source === `${BAUM_KONTO}/Baum/Projekt A/Tief` && emlDort === true && altLeer === true;
    pruefe("V27", ok, `Lauf 1: ${String(erster.counts?.["created"])} neu in ${soll.join(" | ")}; nach UID MOVE: ${JSON.stringify(zweiter.counts)}, Notiz ${notiz?.path ?? "?"} (${notiz?.source ?? "?"}), .eml mit=${String(emlDort)}, alter Ordner leer=${String(altLeer)}`);

    // Markierungen: die Wurzel-Mail traegt im Fake Stern, `$label1` und `Projekt-X`.
    const marken = `const f = app.vault.getMarkdownFiles().find((f) => f.path.startsWith(${JSON.stringify(BAUM_ORDNER + "/")}) && app.metadataCache.getFileCache(f)?.frontmatter?.mail_id === "wurzel@example.net");
       const fm = f && app.metadataCache.getFileCache(f)?.frontmatter; return fm ? { stern: fm.mail_flagged ?? null, worte: fm.mail_keywords ?? null, beantwortet: fm.mail_answered ?? null } : null;`;
    type Marken = { stern: unknown; worte: unknown; beantwortet: unknown };
    const vorher = await evaluieren<Marken | null>(cdp, marken);
    await handleImFake("Baum", "UID STORE 1 FLAGS (\\Answered Projekt-Y)");
    const dritter = await lauf();
    const nachher = await pollUntil<Marken>(cdp, `const m = await (async () => { ${marken} })(); return m && m.beantwortet === true ? m : null;`, 10000, 200);
    const vorherOk = vorher?.stern === true && JSON.stringify(vorher.worte) === JSON.stringify(["Important", "Projekt-X"]) && vorher.beantwortet === null;
    const nachherOk = nachher?.stern === false && JSON.stringify(nachher.worte) === JSON.stringify(["Projekt-Y"]) && dritter.counts?.["marked"] === 1;
    pruefe("V28", vorherOk && nachherOk, `neu: ${JSON.stringify(vorher)}; nach UID STORE: ${JSON.stringify(nachher)}, Zähler ${JSON.stringify(dritter.counts)}`);
  } finally {
    await evaluieren(cdp, `${weg} ${SECRET_WEG(JSON.stringify("mailstone-" + BAUM_KONTO))} return true;`).catch(() => undefined);
    await ende.schliesse();
  }
}

async function main(): Promise<void> {
  if (PORT_ARG === undefined || !Number.isInteger(PORT)) {
    throw new Error("--port <n> fehlt. Dieser Treiber hat keinen Standardport; die Zweitinstanz-Anleitung steht im Dateikopf.");
  }
  const cdp = await attachTo("workspace", PORT, VAULT);
  offeneVerbindung = cdp;
  if (!cdp) {
    throw new Error(
      `Kein Obsidian-Fenster für Vault „${VAULT}“ auf Port ${String(PORT)}. ` +
        `Läuft Obsidian mit --remote-debugging-port? Fehlt nur der Vault: open "obsidian://open?vault=${VAULT}"`,
    );
  }

  // Frisches Profil: Vertrauensdialog bestaetigen, Restricted Mode aufheben, Plugin laden — nur im eigenen
  // Staging-Vault (heisst wie das Repo); ein fremdes Fenster bleibt unberuehrt.
  const instanz = await bereiteInstanzVor(cdp, { pluginIds: [PLUGIN_ID], nurVault: VAULT, sprache: "en" });
  console.log(`Instanz vorbereitet: ${instanz.hinweis}`);
  if (instanz.plugins[PLUGIN_ID] === "fehlt") throw new Error(`Plugin „${PLUGIN_ID}“ ist nicht geladen — ${instanz.hinweis}`);

  const konfigVerzeichnis = await evaluieren<string>(cdp, `return app.vault.configDir;`);
  const vaultPfad = await evaluieren<string>(cdp, `return app.vault.adapter.basePath;`);
  const datenDatei = join(vaultPfad, konfigVerzeichnis, "plugins", PLUGIN_ID, "data.json");
  const rettung = `${datenDatei}.smoke-rettung`;

  // Vor JEDER Messung: laeuft dieser Lauf gegen den eigenen Build? `manifest.version` ist
  // dafuer strukturell blind (Store- und Repo-Build tragen dieselbe Nummer) — Fix-Runde 1,
  // Task 8: ein Zwischenlauf gegen einen alten deployten Stand faerbte alle fuenf neuen
  // TaskNotes-Punkte rot mit "Kommando nicht registriert", obwohl der Pruefling intakt war.
  // Zweiarmig (mit REPO_ROOT/main.js): der einarmige Aufruf koennte nur eine Store-Installation
  // *positiv* erkennen (nosourcemap-Suffix) und liesse einen alten EIGENEN Deploy als
  // "ungeklaert" durch — genau der Fehlfall von oben.
  requireEigenerBuild(
    join(vaultPfad, konfigVerzeichnis, "plugins", PLUGIN_ID, "main.js"),
    join(REPO_ROOT, "main.js"),
  );

  // Vorwerte AUSSERHALB des try: das `finally` muss sie auch nach einem Abbruch sehen.
  let originalRoh: string | null = null;
  let server: { port: number; schliessen: () => void } | null = null;

  if (existsSync(datenDatei)) {
    originalRoh = readFileSync(datenDatei, "utf8");
    // Rettungskopie neben die Datei: das `finally` läuft bei Ctrl-C oder einem Absturz des
    // Node-Prozesses nicht mehr, und was dann im Vault steht, ist eine Testfixtur.
    copyFileSync(datenDatei, rettung);
  }

  // Alles, was dieser Lauf am Wirt verändert, räumt EIN Schritt zurück: der Normalweg im `finally`
  // (`zustand.schliesse()`) und Ctrl-C/SIGTERM über das Abbruch-Modul der Brücke. Er ist idempotent
  // und wartet im Abbruch nicht (Frist 1 s). Die Mutation auf der Node-Seite (`data.json`) sperrt das
  // Modul nicht; sie liegt deshalb hier, hinter der Rettungskopie, und die Reihenfolge ist dieselbe wie
  // im Normalweg.
  const zustandZurueck = async (): Promise<void> => {
    server?.schliessen();
    server = null;
    await releaseAlwaysOnTop(cdp).catch(() => undefined);
    await evaluieren(
      cdp,
      `${SECRET_WEG(JSON.stringify("mailstone-" + SMOKE_ACCOUNT_ID))} return true;`,
    ).catch(() => undefined);
    if (originalRoh !== null && !KEEP) {
      // Reihenfolge zaehlt: das Plugin schreibt seinen Speicherstand beim Entladen zurueck.
      // Wer die Datei zuerst herstellt und dann neu laedt, laesst genau diesen Schreibvorgang
      // hinterher drueberlaufen — der Vergleich sah trotzdem "byte-gleich", weil er zu frueh
      // mass. Gemessene Folge: ein absichtlich kaputt gesetztes Register (V7) blieb im Vault.
      // Deshalb erst abschalten, dann herstellen, dann wieder einschalten.
      await evaluieren(cdp, `await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)}); return true;`).catch(
        () => undefined,
      );
      if (!istAbgebrochen()) await warte(1000);
      writeFileSync(datenDatei, originalRoh);
      await evaluieren(cdp, `await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)}); return true;`).catch(
        () => undefined,
      );
      if (!istAbgebrochen()) await warte(2000);
      if (istAbgebrochen()) {
        const zurueck = readFileSync(datenDatei, "utf8");
        console.log(`  data.json zurückgeschrieben: ${zurueck === originalRoh ? "byte-gleich" : "ABWEICHUNG — Rettungskopie bleibt liegen"}`);
        if (zurueck === originalRoh && existsSync(rettung)) rmSync(rettung);
      }
    }
  };
  const zustand = beimAbbruch(zustandZurueck, "Wirt-Zustand zurücksetzen (data.json, Schlüsselbund, Fokus)");

  try {
    // Ohne Fokus drosselt Chromium die Timer dieses Fensters auf etwa einen Tick pro
    // Sekunde und rendert verzoegert: die Abtastung in V10 verliert dann 95 % ihrer Proben
    // und Groessen werden mitten in der Sidebar-Animation abgelesen. Beide Male bleibt der
    // Punkt gruen und misst das Falsche.
    await requireVisible(cdp);
    // Obsidian haelt `main.js` im Speicher: ein frisches `npm run deploy` wirkt erst nach
    // einem Plugin-Neuladen. Ohne das misst der erste Pruefpunkt den Stand von vorhin —
    // in der ersten Gegenprobe blieb V10 genau deshalb gruen, obwohl der geprueft Fix
    // ausgebaut war. Der Neustart weiter unten kaeme zu spaet.
    await evaluieren(
      cdp,
      `await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)});
       await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)});
       return true;`,
    );
    await warte(1500);
    const version = await deployteVersion(cdp, vaultPfad, konfigVerzeichnis);
    console.log(`Vault: ${VAULT} · deployte Version: ${version}\n`);

    if (!NUR_ZUGANG) {
      console.log("── Registrierung (ohne Neustart messbar)");
      await v4_genauEinViewType(cdp);
      await v8_kommandoname(cdp);
      await v26_oeffnerNenntAnsichtstitel(cdp);
      await v25_importOrdnerDialog(cdp);
      console.log("");

      console.log("── Lauf-Anzeige (Gegenstelle: Schweige-Server)");
      server = await schweigeServer();
      await v10_laufAnzeige(cdp, server.port, server.schliessen);
      server = null;
      console.log("");

      console.log("── Läufe und Register (Gegenstelle: toter Port)");
      await testkontoSetzen(cdp, TOTER_PORT);
      await v3_ribbonOeffnetNurUndPaletteLaeuft(cdp);
      await v2_knopfPosition(cdp);
      await v6_registerUeberlebtNeustart(cdp, datenDatei);
      console.log("");

      console.log("── Sichtbarkeit und Startup-Gate (mit Neustarts)");
      await v1_sichtbarBeimErstoeffnen(cdp);
      await v5b_startupGateAn(cdp);
      console.log("");

      console.log("── Defensive Pfade");
      await v7_kaputtesRegisterKipptDenStartNicht(cdp, datenDatei);
      await v9_einstellungenOeffnenTrifftDenEigenenTab(cdp);
      await v9b_hilfeZeile(cdp);
      console.log("");

      console.log("── Posteingang (Hub-Tabs)");
      await v11_inboxTabOeffnetInhalt(cdp);
      await v12_leererOrdnerZeigtEmptyState(cdp);
      await v13_tabWahlUeberlebtWechsel(cdp);
      console.log("");

      console.log("── TaskNotes-Kopplung (M5, Stub statt echtem Nachbarplugin)");
      // Anmelden VOR der ersten Mutation. Idempotent: `taskNotesOriginalWiederherstellen` loescht die
      // Sicherung im Renderer, ein zweiter Aufruf (Abbruch UND `finally`) findet nichts mehr vor.
      const taskNotesZustand = beimAbbruch(async () => {
        await taskNotesNotizAufraeumen(cdp);
        const r = await taskNotesOriginalWiederherstellen(cdp);
        if (r.beruehrt) console.log(`  TaskNotes-Slot: ${r.wiederhergestellt ? "Original wiederhergestellt" : "NICHT identisch wiederhergestellt"}`);
      }, "TaskNotes-Slot zurueckgeben");
      await taskNotesNotizAnlegenUndOeffnen(cdp);
      try {
        await ta_kommandoFehltOhneTaskNotes(cdp);
        await tb_kommandoErscheintMitStub(cdp);
        await tc_modalZeigtTitelUndFaelligkeit(cdp);
        await td_bestaetigungRuftTasksCreate(cdp);
        await te_postfachKnopfNurMitTaskNotes(cdp);
      } finally {
        await taskNotesNotizAufraeumen(cdp);
        // Einziger Ort, der den Vorzustand zurueckschreibt (s. Kommentar an der Funktion) — ein
        // fehlgeschlagener Restore darf hier NICHT stillschweigend durchrutschen: er ist der
        // konkrete Schaden, vor dem der Critical-Befund warnt (ein fremdes, echtes Plugin bleibt
        // zerstoert zurueck), und ohne den Wurf waere ein gruener Lauf trotzdem gruen.
        const { beruehrt, wiederhergestellt } = await taskNotesOriginalWiederherstellen(cdp);
        if (beruehrt && !wiederhergestellt) {
          throw new Error(
            "TaskNotes-Slot nach dem Lauf NICHT identisch wiederhergestellt — " +
              "eine evtl. echte TaskNotes-Registrierung im Vault ist moeglicherweise beschaedigt.",
          );
        }
        await taskNotesZustand.schliesse();
      }
      console.log("");

      console.log("── Unterordner (Gegenstelle: Fake-IMAP mit zwei Ebenen)");
      await v27_unterordner(cdp);
      console.log("");

      console.log("── Versand-Plugin-API (kein echter Versand, s. Kommentar an der Funktion)");
      await versandApiPruefen(cdp);
      console.log("");

      console.log("── Verbindungstest (Gegenstellen: Fake-IMAP und Fake-SMTP)");
      await verbindungstests(cdp);
      console.log("");

      console.log("── Test-Mail: Absenderwahl mit zwei Konten (toter Port, es wird nichts gesendet)");
      await v38_absenderwahl(cdp);
      console.log("");

      console.log("── Passwort-Übernahme nach dem Update");
      await v40_passwortUebernahme(cdp);
      console.log("");

      console.log("── .eml-Import: Vorschau, Import, Rücknahme");
      await emlImport(cdp);
      console.log("");

      console.log("── feindliche Mails: Notiz, Einzahl-Meldung, cid-Bild");
      await emlFeindlich(cdp);
      console.log("");
    }

    console.log("── Konto, Server und Passwort (zwei Fake-IMAP, Änderung von außen)");
    await zugangPruefen(cdp, datenDatei, join(vaultPfad, konfigVerzeichnis, "plugins", PLUGIN_ID));
    console.log("");
  } finally {
    // Aufräumen darf nie am Ergebnis hängen: auch ein abgebrochener Lauf gibt den Vault so
    // zurück, wie er ihn vorgefunden hat. Nach Ctrl-C übernimmt das Abbruch-Modul denselben
    // Schritt (Hauptzweig gesperrt) und beendet den Prozess selbst.
    await zustand.schliesse();
    if (istAbgebrochen()) return;
    if (originalRoh !== null && !KEEP) {
      // Am Ergebnis messen, nicht am Objekt im Speicher — und das Ergebnis ins Protokoll.
      const zurueck = readFileSync(datenDatei, "utf8");
      console.log(
        zurueck === originalRoh
          ? "data.json zurückgeschrieben: byte-gleich"
          : "data.json zurückgeschrieben: ABWEICHUNG — Rettungskopie bleibt liegen",
      );
      if (zurueck === originalRoh && existsSync(rettung)) rmSync(rettung);
    } else if (KEEP) {
      console.log(`--keep: data.json bleibt verändert, Rettungskopie liegt unter ${rettung}`);
    }
    cdp.close();
  }

  bilanz.abschluss();
}

/**
 * Version aus der **deployten** Datei, nicht aus `plugin.manifest`.
 *
 * Obsidian liest die Manifeste beim App-Start; `enablePlugin` lädt danach zwar `main.js` neu,
 * aber nicht diese Angabe. `plugin.manifest.version` ist damit der Stand vom Start — eine
 * Zahl, die genau dann irreführt, wenn man ihr glaubt (json_viewer, 2026-08-22).
 */
async function deployteVersion(cdp: Cdp, _vaultPfad: string, konfigVerzeichnis: string): Promise<string> {
  return evaluieren<string>(
    cdp,
    `try {
       const roh = await app.vault.adapter.read(${JSON.stringify(konfigVerzeichnis)} + "/plugins/${PLUGIN_ID}/manifest.json");
       return JSON.parse(roh).version ?? "(ohne Version)";
     } catch { return "(manifest.json nicht lesbar)"; }`,
  );
}

runDriver(async () => {
  try {
    await main();
  } finally {
    // Ohne das haengt der Prozess am offenen Socket, statt sich zu beenden (s. offeneVerbindung).
    offeneVerbindung?.close();
  }
});

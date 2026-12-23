/**
 * Aufnahmen fuer die Store-Bilder und den README-Clip: dunkel, am Desktop und in der Mobil-Emulation. Die README-Bilder bleiben bei
 * `shots.ts`. Vertrag: `docs/images/README.md` § Store listing. Gemeinsame Schritte (dunkel, Fenstermass, Herkunft, Bild samt JSON,
 * Sequenz): `tools/obsidian-cdp/` im Dach.
 *
 * ```bash
 * npm run build && npm run shots -- --setup          # Vault <staging>/mailstone-shots
 * # Zweitinstanz mit eigenem Profil und Port auf diesem Vault, Lock holen, Arbeitsbaum committet
 * # (Dach: tools/obsidian-cdp/messlauf.sh mit VAULT=mailstone-shots RUNNER=listing)
 * npm run listing -- --port <port> [--only verschieben,inbox]
 * ```
 *
 * Kein echtes Postfach: der Treiber startet `scripts/listing-imap.mjs` auf 127.0.0.1 und setzt das Konto mit `tls: "none"` nur im
 * Speicher (die Oberflaeche bietet das nie an, der Code laesst es nur gegen Loopback zu). Abruf, Verschieben und Sync sind echt,
 * es wird kein Laufzustand gesetzt. Ein Zustand, den der Treiber nicht erkennt, bricht den ganzen Lauf ab (HTML nach
 * `LISTING_DIAGNOSE`); ein erkanntes, aber untaugliches Ergebnis macht nur das Motiv rot.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { argv, cwd, env, execPath, exit } from "node:process";

import { type Cdp, attachTo, beimAbbruch, bereiteInstanzVor, closeExtraLeaves, mitPlatzhalterSchluessel, openExisting, pollUntil, requireVisible } from "../../../tools/obsidian-cdp/cdp.js";
import { mobilAus, mobilEin } from "../../../tools/obsidian-cdp/chat-layout.js";
import { bereichSetzen, dunkelBereit, herkunftAus, nimmMotiv, schriftAn, sequenzSchrift, type Herkunft, type Motiv } from "../../../tools/obsidian-cdp/listing.js";
import type { Schritt } from "../../../tools/obsidian-cdp/sequenz.js";
import { aufnehmen, ergebnisSchreiben } from "../../../tools/obsidian-cdp/sequenz-aufnahme.js";
import { setWindowSize, type Rect } from "../../../tools/obsidian-cdp/shot.js";
import { requireEigenerBuild, stagingVaultDir } from "../../../tools/obsidian-cdp/vault.js";

const REPO_NAME = "mailstone";
const PLUGIN_ID = "mailstone";
const VAULT_NAME = `${REPO_NAME}-shots`;
const OUT_DIR = "out/listing";
const FIXTURE = "docs/images/fixture/listing";
const SECRET_ID = "mailstone-listing-demo";
const VIEW = "mailstone-cockpit";
/** Iphone Pro Max, wie bei den Schwester-Plugins. */
const TELEFON: Rect = { x: 0, y: 0, width: 440, height: 956 };
const SEQUENZ = { name: "verschieben", breite: 800, hoehe: 316, dichte: 3, links: 190, rechts: 270 };
/** `false`, falls Explorer, Notiz und Seitenleiste nicht nebeneinander passen: dann ist die Mitte vor Schritt 3 leer. */
const SEQUENZ_START_NOTIZ = true;
/** clipwerk: ein breites Clip-Fenster ist hoechstens 1728 px breit, die Schrift muss dort mindestens 26 px haben. */
const CLIP = { breite: 1728, schrift: 26 };
const APP_EINSTELLUNGEN = ["showRibbon", "readableLineLength", "showInlineTitle", "showViewHeader", "propertiesInDocument", "defaultViewMode"];

const MAIL = { dach: "roof-1@shed.example", garten: "garden-1@example.com", antwort: "garden-2@example.org", ernte: "harvest-1@example.com", masse: "measures-1@shed.example" };
const DACH_DATEI = "2-shed-roof-quote.eml";
const BETREFF = "Shed roof quote";
const MELDUNG = "1 new, 0 reattached, 0 detached (0 errors)";

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
const q = (wert: unknown): string => JSON.stringify(wert);
const PLUGIN = `app.plugins.plugins[${q(PLUGIN_ID)}]`;
const flag = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

// ---------------------------------------------------------------------------
// Zustand erkennen
// ---------------------------------------------------------------------------

/** Der Treiber erkennt den Zustand nicht (anderes DOM, andere Version): der Lauf bricht ab. */
class ZustandUnbekannt extends Error {}

async function diagnose(cdp: Cdp, selektor: string): Promise<string> {
  const ordner = env["LISTING_DIAGNOSE"] ?? join(cwd(), OUT_DIR);
  mkdirSync(ordner, { recursive: true });
  const pfad = join(ordner, "zustand-unbekannt.html");
  const html = await cdp.evaluate<string>(`return (document.querySelector(${q(selektor)}) ?? document.body).outerHTML;`).catch((e: unknown) => String(e));
  writeFileSync(pfad, html);
  return pfad;
}

/** Wartet, bis der Ausdruck wahr ist, und liefert seinen Wert. */
async function warte<T>(cdp: Cdp, ausdruck: string, was: string, stelle = "body", ms = 10_000): Promise<T> {
  const wert = await pollUntil<T>(cdp, `const w = await (async () => (${ausdruck}))(); return w ? w : null;`, ms, 100);
  if (wert === null) throw new ZustandUnbekannt(`${was} (HTML: ${await diagnose(cdp, stelle)})`);
  return wert;
}

/** Jedes Element ist sichtbar, liegt ganz im Ausschnitt und ist nicht mit Auslassungspunkten gekuerzt. */
async function ganz(cdp: Cdp, box: Rect, selektor: string): Promise<void> {
  const befund = await cdp.evaluate<string | null>(`
    const els = [...document.querySelectorAll(${q(selektor)})].filter((e) => e.getBoundingClientRect().height > 1);
    if (els.length === 0) return "fehlt";
    for (const e of els) {
      const r = e.getBoundingClientRect();
      if (r.left < ${box.x - 1} || r.right > ${box.x + box.width + 1} || r.top < ${box.y - 1} || r.bottom > ${box.y + box.height + 1}) return "ragt heraus: " + e.textContent.trim();
      if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).textOverflow === "ellipsis") return "gekuerzt: " + e.textContent.trim();
    }
    return null;
  `);
  if (befund !== null) throw new Error(`${selektor} ${befund}`);
}

const rechteck = (cdp: Cdp, ausdruck: string): Promise<Rect> =>
  cdp.evaluate<Rect>(`const r = (${ausdruck}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height };`);

// ---------------------------------------------------------------------------
// Test-IMAP
// ---------------------------------------------------------------------------

interface Imap { port: number; dir: string; log: string[]; kind: ChildProcess; uidvalidity: number }

async function imapStarten(port: number): Promise<Imap> {
  const dir = mkdtempSync(join(tmpdir(), "mailstone-listing-"));
  const kind = spawn(execPath, [join(cwd(), "scripts/listing-imap.mjs")], { env: { ...env, DIR: dir, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  const imap: Imap = { port, dir, log: [], kind, uidvalidity: 0 };
  await new Promise<void>((bereit, scheitert) => {
    const frist = setTimeout(() => scheitert(new Error("Test-IMAP startet nicht")), 5000);
    kind.on("exit", (code) => scheitert(new Error(`Test-IMAP endet mit ${String(code)} (Port ${port} belegt?)`)));
    kind.stdout?.on("data", (d) => {
      imap.log.push(...String(d).split("\n").filter(Boolean));
      if (String(d).includes("listening on")) { clearTimeout(frist); bereit(); }
    });
  });
  return imap;
}

/** Postfach aus der Fixture neu aufbauen. `alle` nimmt die Mails fuer die Vielfalt dazu, `verschoben` legt die Dach-Mail schon nach Vault. */
function postfach(imap: Imap, o: { alle?: boolean; verschoben?: boolean; kurz?: boolean }): void {
  for (const n of ["INBOX", "Vault"]) rmSync(join(imap.dir, n), { recursive: true, force: true });
  for (const n of ["INBOX", "Vault"]) cpSync(join(cwd(), FIXTURE, n), join(imap.dir, n), { recursive: true });
  if (o.alle) cpSync(join(cwd(), FIXTURE, "mehr"), imap.dir, { recursive: true });
  if (o.verschoben) renameSync(join(imap.dir, "INBOX", DACH_DATEI), join(imap.dir, "Vault", "10-shed-roof-quote.eml"));
  // Im Clip hat die Liste nur Platz fuer zwei Zeilen: eine dritte waere am Rand abgeschnitten.
  if (o.kurz) rmSync(join(imap.dir, "INBOX", "1-seed-order.eml"));
  writeFileSync(join(imap.dir, ".uidvalidity"), String(++imap.uidvalidity));
}

// ---------------------------------------------------------------------------
// Vault, Konto, Fenster
// ---------------------------------------------------------------------------

/** Alle Dateien und Ordner unter `wurzel`, relativ, ohne `.obsidian` und Papierkorb. */
function bestand(wurzel: string): string[] {
  return (readdirSync(wurzel, { recursive: true }) as string[]).filter((p) => !p.startsWith(".obsidian") && !p.startsWith(".trash")).sort();
}

async function dialogeZu(cdp: Cdp): Promise<void> {
  await cdp.evaluate(`
    for (const b of document.querySelectorAll(".modal button")) if (b.textContent.trim() === "Cancel") b.click();
    document.querySelectorAll(".notice").forEach((n) => n.remove());
    app.workspace.detachLeavesOfType(${q(VIEW)});
    return true;
  `);
}

/** Felder, die das Profil fuer das Ergebnisbild abschaltet (bei dieser ersten Mail leer, `richtung` traegt einen deutschen Wert). */
const KURZ_AUS = ["cc", "in_reply_to", "references", "attachments", "richtung"];

/** Leerer Mail-Ordner, frisches Postfach, das Demo-Konto im Speicher. `kurzesProfil`: die Felder aus `KURZ_AUS` sind abgeschaltet. */
async function zuruecksetzen(cdp: Cdp, imap: Imap, o: NonNullable<Parameters<typeof postfach>[1]> & { kurzesProfil?: boolean } = {}): Promise<void> {
  await dialogeZu(cdp);
  await closeExtraLeaves(cdp).catch(() => undefined);
  await cdp.evaluate(`const f = app.vault.getAbstractFileByPath("Mail"); if (f) await app.vault.delete(f, true); return true;`);
  postfach(imap, o);
  await cdp.evaluate(`
    const p = ${PLUGIN};
    const server = { host: "127.0.0.1", port: ${imap.port}, tls: "none" };
    p.settings.accounts = [{ id: "listing-demo", label: "Demo", imap: { ...server }, smtp: { ...server }, username: "sam@example.org", secretId: ${q(SECRET_ID)},
      identities: [{ id: "id-demo", name: "Sam Sample", address: "sam@example.org" }], defaultIdentityId: "id-demo",
      folders: { inbox: "INBOX", allowlist: "Vault", archive: "Archive", sent: "Sent" },
      sync: { enabled: false, intervalMin: 6000, followThreads: false, subfolders: true } }];
    // Eine Einstellung, die Nutzer auch haben (Filename template): nur der Betreff, damit der Explorer den Namen ganz zeigt.
    // Ein leerer Feldname schaltet das Feld ab (ebenfalls eine Profil-Einstellung).
    const fields = Object.fromEntries(Object.keys(p.settings.profile.fields).map((k) => [k, ${q(o.kurzesProfil ? KURZ_AUS : [])}.includes(k) ? "" : k]));
    p.settings.profile = { ...p.settings.profile, filename: "{slug}", fields };
    return true;
  `);
}

const notizAusdruck = (id: string): string =>
  `app.vault.getMarkdownFiles().find((f) => app.metadataCache.getFileCache(f)?.frontmatter?.mail_id === ${q(id)})?.path`;

/** Echter Sync-Lauf des Plugins; wartet, bis die genannten Mails als Notiz im Index stehen. */
async function synchronisieren(cdp: Cdp, ids: string[]): Promise<void> {
  const r = await cdp.evaluate<{ ok: boolean; code?: string; detail?: string }>(`return await ${PLUGIN}.syncService.syncAccount("listing-demo");`);
  if (!r.ok) throw new ZustandUnbekannt(`Sync scheitert: ${r.code ?? "?"} ${r.detail ?? ""}`);
  for (const id of ids) await warte(cdp, notizAusdruck(id), `Notiz zu ${id} entstand nicht`);
}

const notiz = (cdp: Cdp, id: string): Promise<string> => warte<string>(cdp, notizAusdruck(id), `Notiz zu ${id} fehlt`);

async function bereit(cdp: Cdp, hinweise = false): Promise<void> {
  await cdp.evaluate(`
    for (const k of ["showRibbon", "readableLineLength", "showInlineTitle", "showViewHeader"]) app.vault.setConfig(k, false);
    app.vault.setConfig("defaultViewMode", "preview");
    app.vault.setConfig("propertiesInDocument", "hidden");
    return true;
  `);
  await dunkelBereit(cdp, { hinweise, schriftPx: 16 });
}

/** Fenster auf genau diese Innenmasse. */
async function fenster(cdp: Cdp, breite: number, hoehe: number): Promise<void> {
  await cdp.evaluate(`window.require("electron").remote.getCurrentWindow().setMinimumSize(200, 200); return true;`);
  await setWindowSize(cdp, breite, hoehe);
  const ist = await cdp.evaluate<{ w: number; h: number }>(`return { w: window.innerWidth, h: window.innerHeight };`);
  if (Math.abs(ist.w - breite) > 2 || Math.abs(ist.h - hoehe) > 2) throw new Error(`Fenster ${ist.w} × ${ist.h} statt ${breite} × ${hoehe}`);
}

async function notizZeigen(cdp: Cdp, id: string, eigenschaften: boolean): Promise<void> {
  await cdp.evaluate(`app.vault.setConfig("propertiesInDocument", ${q(eigenschaften ? "visible" : "hidden")}); return true;`);
  const pfad = await notiz(cdp, id);
  if (!(await openExisting(cdp, pfad, "preview"))) throw new ZustandUnbekannt(`${pfad} liess sich nicht oeffnen (HTML: ${await diagnose(cdp, ".workspace")})`);
  await sleep(600);
}

async function explorer(cdp: Cdp, ordner: string[], breite: number): Promise<void> {
  await cdp.evaluate(`
    app.workspace.leftSplit.expand();
    await app.workspace.revealLeaf(app.workspace.getLeavesOfType("file-explorer")[0]);
    app.workspace.leftSplit.setSize?.(${breite});
    return true;
  `);
  for (const pfad of ordner) {
    const titel = `.nav-folder-title[data-path=${q(pfad)}]`;
    await warte(cdp, `document.querySelector(${q(titel)})`, `Explorer zeigt ${pfad} nicht`, ".nav-files-container");
    await cdp.evaluate(`const t = document.querySelector(${q(titel)}); if (t.parentElement.classList.contains("is-collapsed")) t.click(); await new Promise((r) => setTimeout(r, 300)); return true;`);
  }
}

async function cockpit(cdp: Cdp, breite: number): Promise<void> {
  await cdp.evaluate(`
    app.commands.executeCommandById(${q(`${PLUGIN_ID}:open-cockpit`)});
    await new Promise((r) => setTimeout(r, 500));
    app.workspace.rightSplit.expand();
    app.workspace.rightSplit.setSize?.(${breite});
    return true;
  `);
  await warte(cdp, `document.querySelector(".mailstone-cockpit")`, "Seitenpanel erschien nicht", ".mod-right-split");
}

async function inbox(cdp: Cdp, breite: number, zeilen: number): Promise<void> {
  await cockpit(cdp, breite);
  await warte(cdp, `(() => { const t = [...document.querySelectorAll(".okit-hub-tab")].find((e) => e.textContent.trim() === "Inbox"); t?.click(); return !!t; })()`, "Tab Inbox fehlt", ".mod-right-split");
  await warte(cdp, `document.querySelectorAll(".mailstone-inbox-row").length === ${zeilen}`, `Posteingang zeigt nicht ${zeilen} Zeilen`, ".mailstone-inbox", 15_000);
  await sleep(400);
}

const knopfAusdruck = `[...document.querySelectorAll(".mailstone-inbox-row")].find((z) => z.querySelector(".mailstone-inbox-subject")?.textContent === ${q(BETREFF)})?.querySelector("button")`;
const bestaetigenAusdruck = `[...document.querySelectorAll(".modal button")].find((b) => b.textContent.trim() === "Confirm")`;

async function verschiebenKlicken(cdp: Cdp): Promise<void> {
  const text = await cdp.evaluate<string | null>(`const k = ${knopfAusdruck}; k?.click(); return k?.textContent.trim() ?? null;`);
  if (text !== "Move to vault") throw new ZustandUnbekannt(`Knopf „Move to vault“ fehlt (gefunden: ${String(text)}; HTML: ${await diagnose(cdp, ".mailstone-inbox")})`);
  await warte(cdp, `(${bestaetigenAusdruck}) && /Move this message to the folder “Vault” on the server\\?/.test(document.querySelector(".modal")?.textContent ?? "")`, "Bestaetigungsdialog erschien nicht", ".modal-container");
  await sleep(400);
}

/** Der Ausschnitt ist der ganze Inhalt des aktiven Blatts; die Notiz muss ohne Rollen hineinpassen. */
async function blattNotiz(cdp: Cdp, id: string, o: { eigenschaften: boolean; breite: number; hoehe: number; erwartet: string }): Promise<Rect> {
  await fenster(cdp, 1100, Math.min(o.hoehe + 100, 900));
  await notizZeigen(cdp, id, o.eigenschaften);
  const box = await bereichSetzen(cdp, o.breite, o.hoehe);
  await warte(cdp, `document.querySelector(".workspace-leaf.mod-active .markdown-preview-view")?.textContent.includes(${q(o.erwartet)})`, `Notiz zeigt „${o.erwartet}“ nicht`, ".workspace-leaf.mod-active");
  await sleep(600);
  return box;
}

const absaetze = ".workspace-leaf.mod-active .markdown-preview-view p";
const DATEINAME = ".nav-file-title-content";
const ANTWORT_LINK = `.metadata-property[data-property-key="in_reply_to"] .metadata-link-inner, .metadata-property[data-property-key="in_reply_to"] a`;

/** Die Antwort mit ihren Eigenschaften; der Vorgaenger steht als Link darin. */
async function antwortZeigen(cdp: Cdp): Promise<void> {
  await notizZeigen(cdp, MAIL.antwort, true);
  await warte(cdp, `[...document.querySelectorAll(${q(ANTWORT_LINK)})].some((e) => e.getBoundingClientRect().width > 1 && e.textContent.includes("garden-plan"))`, "in_reply_to zeigt keinen Link auf garden-plan", ".workspace-leaf.mod-active .metadata-container");
}

const BAUM = ["Mail", "Mail/2026", "Mail/Projects", "Mail/Projects/2026"];

// ---------------------------------------------------------------------------
// Motive
// ---------------------------------------------------------------------------

interface Vorlage { name: string; hauptstelle: string; lauf: (cdp: Cdp, imap: Imap) => Promise<Rect> }

const DESKTOP: Vorlage[] = [
  {
    name: "inbox", hauptstelle: ".mailstone-inbox-subject",
    async lauf(cdp, imap) {
      await zuruecksetzen(cdp, imap);
      await bereit(cdp);
      await fenster(cdp, 1100, 560);
      await inbox(cdp, 300, 3);
      const box = await rechteck(cdp, `document.querySelector(".mailstone-inbox").closest(".workspace-leaf-content")`);
      await ganz(cdp, box, ".mailstone-inbox-subject, .mailstone-inbox-action");
      return box;
    },
  },
  {
    // Schmales Fenster, damit der Dialog so schmal wird, dass seine Frage in der Vergroesserung lesbar ist.
    name: "bestaetigen", hauptstelle: ".modal-content p, .modal-content",
    async lauf(cdp, imap) {
      await zuruecksetzen(cdp, imap);
      await bereit(cdp);
      await fenster(cdp, 1100, 560);
      await inbox(cdp, 300, 3);
      await verschiebenKlicken(cdp);
      await fenster(cdp, 440, 560);
      await sleep(500);
      const box = await rechteck(cdp, `document.querySelector(".modal")`);
      if (box.x < 0 || box.x + box.width > 440) throw new Error("Dialog ragt aus dem Fenster");
      await ganz(cdp, box, ".modal button");
      return box;
    },
  },
  {
    // Gerollt bis zur Zeile „from“: so stehen Absender, Betreff und Nachricht zusammen im Blatt.
    name: "ergebnis", hauptstelle: absaetze,
    async lauf(cdp, imap) {
      await zuruecksetzen(cdp, imap, { verschoben: true, kurzesProfil: true });
      await synchronisieren(cdp, [MAIL.dach]);
      await bereit(cdp);
      const box = await blattNotiz(cdp, MAIL.dach, { eigenschaften: true, breite: 440, hoehe: 800, erwartet: "New boards" });
      const von = `.workspace-leaf.mod-active .metadata-property[data-property-key="from"]`;
      await warte(cdp, `document.querySelector(${q(von)})`, "Eigenschaft from fehlt", ".workspace-leaf.mod-active");
      await cdp.evaluate(`
        const sicht = document.querySelector(".workspace-leaf.mod-active .markdown-preview-view");
        sicht.scrollTop += document.querySelector(${q(von)}).getBoundingClientRect().top - ${box.y + 16};
        await new Promise((r) => setTimeout(r, 600));
        return true;
      `);
      if (await cdp.evaluate<boolean>(`return !!document.querySelector('.workspace-leaf.mod-active .metadata-property[data-property-key="richtung"]');`)) throw new Error("das abgeschaltete Feld richtung steht noch in der Notiz");
      await ganz(cdp, box, `.metadata-property[data-property-key="from"], .metadata-property[data-property-key="subject"], ${absaetze}`);
      return box;
    },
  },
  {
    name: "nachher", hauptstelle: absaetze,
    async lauf(cdp, imap) {
      await zuruecksetzen(cdp, imap, { verschoben: true });
      await synchronisieren(cdp, [MAIL.dach]);
      await bereit(cdp);
      const box = await blattNotiz(cdp, MAIL.dach, { eigenschaften: false, breite: 340, hoehe: 460, erwartet: "New boards" });
      await ganz(cdp, box, absaetze);
      return box;
    },
  },
  {
    name: "thread", hauptstelle: ANTWORT_LINK,
    async lauf(cdp, imap) {
      await zuruecksetzen(cdp, imap, { alle: true });
      await synchronisieren(cdp, [MAIL.garten, MAIL.antwort]);
      await bereit(cdp);
      await fenster(cdp, 1100, 860);
      await antwortZeigen(cdp);
      const box = await bereichSetzen(cdp, 420, 720);
      await sleep(500);
      await ganz(cdp, box, ANTWORT_LINK);
      return box;
    },
  },
  {
    name: "unterordner", hauptstelle: DATEINAME,
    async lauf(cdp, imap) {
      await zuruecksetzen(cdp, imap, { alle: true });
      await synchronisieren(cdp, [MAIL.garten, MAIL.masse]);
      await bereit(cdp);
      await fenster(cdp, 900, 560);
      await explorer(cdp, BAUM, 240);
      await sleep(500);
      const box = await rechteck(cdp, `document.querySelector(".nav-files-container")`);
      await warte(cdp, `[...document.querySelectorAll(${q(DATEINAME)})].some((e) => e.textContent === "shed-measures")`, "Explorer zeigt die Mail im Unterordner nicht", ".nav-files-container");
      await ganz(cdp, box, `${DATEINAME}, .nav-folder-title-content`);
      return box;
    },
  },
  {
    name: "html", hauptstelle: ".workspace-leaf.mod-active .markdown-preview-view li",
    async lauf(cdp, imap) {
      await zuruecksetzen(cdp, imap, { alle: true });
      await synchronisieren(cdp, [MAIL.ernte]);
      await bereit(cdp);
      const box = await blattNotiz(cdp, MAIL.ernte, { eigenschaften: false, breite: 340, hoehe: 460, erwartet: "Leeks" });
      await ganz(cdp, box, ".workspace-leaf.mod-active .markdown-preview-view h3, .workspace-leaf.mod-active .markdown-preview-view li");
      return box;
    },
  },
];

/** Am Telefon ist die Schublade nur offen, wenn ihr Inhalt ganz im Fenster liegt. */
async function schubladeOffen(cdp: Cdp, selektor: string): Promise<void> {
  await warte(cdp, `(() => { const r = document.querySelector(${q(selektor)})?.getBoundingClientRect(); return !!r && r.width > 1 && r.left >= 0 && r.right <= window.innerWidth + 1; })()`, `Schublade mit ${selektor} ist nicht offen`, ".workspace");
  await sleep(600);
}

async function zugeklappt(cdp: Cdp): Promise<void> {
  await cdp.evaluate(`app.workspace.leftSplit.collapse(); app.workspace.rightSplit.collapse(); await new Promise((r) => setTimeout(r, 500)); return true;`);
}

const MOBIL: Vorlage[] = [
  {
    name: "ergebnis-mobil", hauptstelle: absaetze,
    async lauf(cdp) {
      await zugeklappt(cdp);
      await notizZeigen(cdp, MAIL.dach, false);
      await ganz(cdp, TELEFON, absaetze);
      return TELEFON;
    },
  },
  {
    name: "liste-mobil", hauptstelle: DATEINAME,
    async lauf(cdp) {
      await zugeklappt(cdp);
      await explorer(cdp, ["Mail", "Mail/2026"], 0);
      await schubladeOffen(cdp, ".nav-files-container");
      await ganz(cdp, TELEFON, DATEINAME);
      return TELEFON;
    },
  },
  {
    name: "panel-mobil", hauptstelle: ".mailstone-cockpit-mobile-hint",
    async lauf(cdp) {
      await zugeklappt(cdp);
      await cockpit(cdp, 0);
      await schubladeOffen(cdp, ".mailstone-cockpit-mobile-hint");
      const falsch = await cdp.evaluate<string[]>(`
        const tabs = [...document.querySelectorAll(".okit-hub-tab")].map((e) => e.textContent.trim()).filter((t) => t === "Inbox");
        const knoepfe = [...document.querySelectorAll(".mailstone-cockpit button")].map((e) => e.textContent.trim()).filter((t) => /Synchronise/.test(t));
        return [...tabs, ...knoepfe];
      `);
      if (falsch.length > 0) throw new Error(`am Telefon stehen Funktionen, die dort nicht gehen: ${falsch.join(", ")}`);
      await ganz(cdp, TELEFON, ".mailstone-cockpit-mobile-hint, .mailstone-cockpit-label");
      return TELEFON;
    },
  },
  {
    name: "thread-mobil", hauptstelle: ANTWORT_LINK,
    async lauf(cdp) {
      await zugeklappt(cdp);
      await antwortZeigen(cdp);
      await ganz(cdp, TELEFON, ANTWORT_LINK);
      return TELEFON;
    },
  },
  {
    name: "unterordner-mobil", hauptstelle: DATEINAME,
    async lauf(cdp) {
      await zugeklappt(cdp);
      await explorer(cdp, BAUM, 0);
      await schubladeOffen(cdp, ".nav-files-container");
      await ganz(cdp, TELEFON, DATEINAME);
      return TELEFON;
    },
  },
  {
    name: "html-mobil", hauptstelle: ".workspace-leaf.mod-active .markdown-preview-view li",
    async lauf(cdp) {
      await zugeklappt(cdp);
      await notizZeigen(cdp, MAIL.ernte, false);
      await ganz(cdp, TELEFON, ".workspace-leaf.mod-active .markdown-preview-view li");
      return TELEFON;
    },
  },
];

/** Die Daten fuer die Telefonbilder entstehen am Desktop, mit dem echten Knopf „Synchronise now“ (er schreibt den Laufstand). */
async function mobilDaten(cdp: Cdp, imap: Imap): Promise<void> {
  await zuruecksetzen(cdp, imap, { alle: true, verschoben: true });
  await bereit(cdp);
  await fenster(cdp, 1100, 700);
  await cockpit(cdp, 300);
  await warte(cdp, `(() => { const k = [...document.querySelectorAll(".mailstone-cockpit button")].find((b) => b.textContent.trim() === "Synchronise now"); k?.click(); return !!k; })()`, "Knopf „Synchronise now“ fehlt", ".mailstone-cockpit");
  await warte(cdp, `/\\d+ new/.test(document.querySelector(".mailstone-cockpit-counts")?.textContent ?? "")`, "Panel zeigt keine neuen Mails", ".mailstone-cockpit", 20_000);
  for (const id of Object.values(MAIL)) await notiz(cdp, id);
  await dialogeZu(cdp);
  // Am Telefon gibt es keinen Wecker; „Automatic sync is off“ stuende sonst in der Zeile.
  await cdp.evaluate(`const p = ${PLUGIN}; p.settings.accounts[0].sync = { ...p.settings.accounts[0].sync, enabled: true, intervalMin: 5 }; await p.saveSettings(); return true;`);
}

const motiv = (v: Vorlage, mobil: boolean, imap: Imap): Motiv<Cdp> => ({
  name: v.name,
  mobil,
  hauptstelle: v.hauptstelle,
  async run(cdp) {
    const box = await v.lauf(cdp, imap);
    await sleep(400);
    return box;
  },
});

// ---------------------------------------------------------------------------
// Sequenz fuer den Clip
// ---------------------------------------------------------------------------

/** Ursache (Move to vault), Wartezeit (Confirm: Verschieben und Sync), Wirkung (Notiz). Schreibt erst, wenn jede Stufe belegt ist. */
async function sequenz(cdp: Cdp, imap: Imap, herkunft: Herkunft): Promise<string> {
  await zuruecksetzen(cdp, imap, { kurz: true });
  await synchronisieren(cdp, [MAIL.garten]);
  await bereit(cdp, true);
  await fenster(cdp, SEQUENZ.breite, SEQUENZ.hoehe);
  if (SEQUENZ_START_NOTIZ) await notizZeigen(cdp, MAIL.garten, false);
  await explorer(cdp, ["Mail", "Mail/2026"], SEQUENZ.links);
  await inbox(cdp, SEQUENZ.rechts, 2);
  const box: Rect = { x: 0, y: 0, width: SEQUENZ.breite, height: SEQUENZ.hoehe };
  await ganz(cdp, box, `.mailstone-inbox-subject, .mailstone-inbox-action, ${DATEINAME}`);
  const schriftListe = await schriftAn(cdp, ".mailstone-inbox-subject");

  /** `[x, y, Breite, Hoehe]` in Bildpixeln der Sequenz, fuer `schritte` in clipwerk. */
  const stelle = async (ausdruck: string): Promise<number[]> => {
    const r = await rechteck(cdp, ausdruck);
    return [r.x, r.y, r.width, r.height].map((n) => Math.round(n * SEQUENZ.dichte));
  };
  const klick = (key: string, s: number[]): { key: string; x: number; y: number } => ({
    key,
    x: Number((((s[0] as number) + (s[2] as number) / 2) / (SEQUENZ.breite * SEQUENZ.dichte)).toFixed(4)),
    y: Number((((s[1] as number) + (s[3] as number) / 2) / (SEQUENZ.hoehe * SEQUENZ.dichte)).toFixed(4)),
  });
  const stellen: Record<string, number[]> = { verschieben: await stelle(knopfAusdruck) };
  const klicks = [klick("Move to vault", stellen["verschieben"] as number[])];
  const herk: Record<string, unknown> = { ...herkunft, license: "AGPL-3.0-or-later", theme: "Standard dunkel (Obsidian)", inhalt: "Fixture docs/images/fixture/listing, lokaler Test-IMAP", stellen, klicks };

  let wartezeit = 0;
  let pfad = "";
  const datei = (): string => `.nav-file-title[data-path=${q(pfad)}]`;
  const befehle = imap.log.length;
  const schritte: Schritt[] = [
    { key: "Move to vault", kind: "key", target: "zeile", halt: 0.6, aktion: async () => {
      await verschiebenKlicken(cdp);
      await ganz(cdp, box, ".modal button");
      stellen["dialog"] = await stelle(`document.querySelector(".modal")`);
      stellen["bestaetigen"] = await stelle(bestaetigenAusdruck);
      klicks.push(klick("Confirm", stellen["bestaetigen"]));
    } },
    { key: "Confirm", kind: "key", target: "dialog", halt: 0.6, aktion: async () => {
      await cdp.evaluate(`
        const lauf = window.__listing = { start: performance.now(), ende: null };
        const wache = new MutationObserver(() => {
          if ([...document.querySelectorAll(".notice")].some((n) => n.textContent.trim() === ${q(MELDUNG)})) { lauf.ende = performance.now(); wache.disconnect(); }
        });
        wache.observe(document.body, { childList: true, subtree: true });
        (${bestaetigenAusdruck}).click();
        return true;
      `);
      wartezeit = await warte<number>(cdp, `window.__listing.ende && Math.round(window.__listing.ende - window.__listing.start)`, `Meldung „${MELDUNG}“ kam nicht`, ".notice-container", 20_000);
      pfad = await notiz(cdp, MAIL.dach);
      await warte(cdp, `document.querySelector(${q(datei())}) && document.querySelectorAll(".mailstone-inbox-row").length === 1`, "neue Datei oder geleerte Zeile fehlt", ".workspace");
      await sleep(400);
      await ganz(cdp, box, `.notice, ${datei()} ${DATEINAME}`);
      stellen["meldung"] = await stelle(`document.querySelector(".notice")`);
      stellen["datei"] = await stelle(`document.querySelector(${q(datei())})`);
      klicks.push(klick("Open", stellen["datei"]));
    } },
    { key: "Open", kind: "key", target: "datei", halt: 0.6, aktion: async () => {
      // Die Meldung geht von selbst; das Schlussbild zeigt nur die Notiz.
      await warte(cdp, `document.querySelectorAll(".notice").length === 0`, "die Meldung ging nicht von selbst", ".notice-container", 30_000);
      await cdp.evaluate(`document.querySelector(${q(datei())}).click(); return true;`);
      await warte(cdp, `app.workspace.getActiveFile()?.path === ${q(pfad)} && document.querySelector(".workspace-leaf.mod-active .markdown-preview-view")?.textContent.includes("our quote")`, "die neue Notiz oeffnete nicht", ".workspace-leaf.mod-active");
      await sleep(600);
      stellen["notiz"] = await stelle(`document.querySelector(".workspace-leaf.mod-active .view-content")`);
    } },
  ];
  const dpr = await cdp.evaluate<number>("return window.devicePixelRatio;");
  const ergebnis = await aufnehmen(cdp, SEQUENZ.name, schritte, { outDir: join(OUT_DIR, SEQUENZ.name), modus: "schritt", clip: box, scale: SEQUENZ.dichte / dpr, anschlag: 0.1, vorhalt: 0.8, herkunft: herk });
  ergebnis.herkunft["wartezeit_ms"] = wartezeit;

  if (!existsSync(join(imap.dir, "Vault")) || !readdirSync(join(imap.dir, "Vault")).some((f) => f.endsWith("shed-roof-quote.eml"))) throw new Error("die Mail liegt auf dem Test-IMAP nicht in Vault");
  const verboten = imap.log.slice(befehle).filter((z) => /STORE|BODY\[/.test(z));
  if (verboten.length > 0) throw new Error(`der Lauf haette gelesen markieren koennen: ${verboten.join(" | ")}`);

  const schrift = await sequenzSchrift(cdp, DATEINAME, ergebnis.pixel_je_css);
  const imClip = (Math.min(schrift.schrift_px, schriftListe) * CLIP.breite) / SEQUENZ.breite;
  if (imClip < CLIP.schrift) throw new Error(`Schrift im Clip ${imClip.toFixed(1)} px, mindestens ${CLIP.schrift}`);
  return ergebnisSchreiben(join(OUT_DIR, SEQUENZ.name), { ...ergebnis, ...schrift });
}

// ---------------------------------------------------------------------------
// Ablauf
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  const namen = [SEQUENZ.name, ...DESKTOP.map((v) => v.name), ...MOBIL.map((v) => v.name)];
  if (argv.includes("--list")) { console.log(namen.join("\n")); return; }
  const port = Number(flag("--port"));
  if (!Number.isInteger(port) || port < 1024 || port > 63000 || port === 9222) throw new Error("--port <1024-63000> ist Pflicht (Port der eigenen Zweitinstanz, nie 9222).");
  const nur = flag("--only")?.split(",");
  const unbekannt = (nur ?? []).filter((n) => !namen.includes(n));
  if (unbekannt.length > 0) throw new Error(`Unbekanntes Motiv ${unbekannt.join(", ")}; bekannt: ${namen.join(", ")}`);
  const dran = namen.filter((n) => !nur || nur.includes(n));
  const vault = `${stagingVaultDir(REPO_NAME)}-shots`;
  requireEigenerBuild(join(vault, ".obsidian", "plugins", PLUGIN_ID, "main.js"), join(cwd(), "main.js"));

  const haenge = async (): Promise<Cdp> => {
    const c = await attachTo("workspace", port, VAULT_NAME);
    if (!c) throw new Error(`Kein Obsidian-Fenster mit dem Vault "${VAULT_NAME}" auf Port ${port}.`);
    await requireVisible(c);
    console.log(`Instanz: ${(await bereiteInstanzVor(c, { pluginIds: [PLUGIN_ID], nurVault: VAULT_NAME, sprache: "en" })).hinweis}`);
    return c;
  };
  let cdp = await haenge();
  const herkunft = await herkunftAus(cdp, cwd(), PLUGIN_ID);
  if (existsSync(join(vault, "Mail"))) throw new Error(`${vault}/Mail steht schon: erst npm run shots -- --setup`);
  const vorherBestand = bestand(vault);
  const datenDatei = join(vault, ".obsidian", "plugins", PLUGIN_ID, "data.json");
  const daten = existsSync(datenDatei) ? readFileSync(datenDatei) : null;
  const appVorher = await cdp.evaluate<[string, unknown][]>(`return ${q(APP_EINSTELLUNGEN)}.map((k) => [k, app.vault.getConfig(k) ?? null]);`);
  const groesse = await cdp.evaluate<[number, number]>(`return window.require("electron").remote.getCurrentWindow().getSize();`);

  const imap = await imapStarten(port + 2000);
  const imapEnde = beimAbbruch(async () => { imap.kind.kill(); rmSync(imap.dir, { recursive: true, force: true }); }, "Test-IMAP beenden");
  // Die „Import“-Mails der README-Bilder haben im Explorer dieser Aufnahmen nichts zu suchen.
  const beiseite = mkdtempSync(join(tmpdir(), "mailstone-import-"));
  const importDa = existsSync(join(vault, "Import"));
  if (importDa) cpSync(join(vault, "Import"), beiseite, { recursive: true });

  let fehler = 0;
  let mobil = false;
  // Nach `mobilEin` ist die Verbindung neu; der Schluessel wird ueber die jeweils aktuelle entfernt.
  const aktuell = { evaluate: <T>(a: string): Promise<T> => cdp.evaluate<T>(a) } as unknown as Cdp;
  try {
    await mitPlatzhalterSchluessel(aktuell, { id: SECRET_ID, wert: "demo-not-a-real-password" }, async () => {
      await cdp.evaluate(`const f = app.vault.getAbstractFileByPath("Import"); if (f) await app.vault.delete(f, true); return true;`);
      for (const name of dran) {
        try {
          if (name === SEQUENZ.name) {
            console.log(`  ✓ ${await sequenz(cdp, imap, herkunft)}`);
            continue;
          }
          const istMobil = MOBIL.some((v) => v.name === name);
          const v = [...DESKTOP, ...MOBIL].find((x) => x.name === name) as Vorlage;
          if (istMobil && !mobil) {
            await mobilDaten(cdp, imap);
            mobil = true;
            cdp = await mobilEin(cdp, haenge, { dichte: 4, breite: TELEFON.width, hoehe: TELEFON.height });
            await bereit(cdp);
          }
          console.log(`  ✓ ${await nimmMotiv(cdp, motiv(v, istMobil, imap), { outDir: OUT_DIR, dichte: istMobil ? 4 : 2, herkunft })}`);
        } catch (e) {
          if (e instanceof ZustandUnbekannt) throw e;
          fehler++;
          console.log(`  ✗ ${name}: ${(e as Error).message}`);
        }
      }
    });
  } finally {
    try {
      if (mobil) { await mobilAus(cdp); cdp = await haenge(); }
      await dialogeZu(cdp);
      await closeExtraLeaves(cdp).catch(() => undefined);
      await cdp.evaluate(`
        const f = app.vault.getAbstractFileByPath("Mail"); if (f) await app.vault.delete(f, true);
        await app.plugins.disablePlugin(${q(PLUGIN_ID)});
        return true;
      `);
      if (daten) writeFileSync(datenDatei, daten);
      else rmSync(datenDatei, { force: true });
      if (importDa) cpSync(beiseite, join(vault, "Import"), { recursive: true });
      await cdp.evaluate(`
        await app.plugins.enablePlugin(${q(PLUGIN_ID)});
        document.getElementById("listing-ohne-rand")?.remove();
        for (const [k, v] of ${q(appVorher)}) app.vault.setConfig(k, v === null ? undefined : v);
        window.require("electron").remote.getCurrentWindow().setSize(${groesse[0]}, ${groesse[1]});
        await new Promise((r) => setTimeout(r, 800));
        return true;
      `);
      const rest = bestand(vault);
      if (q(rest) !== q(vorherBestand)) throw new Error(`Vault vorher ${vorherBestand.length}, nachher ${rest.length} Eintraege`);
    } catch (e) {
      fehler++;
      console.log(`  ✗ Vault steht nicht wieder wie vorher: ${(e as Error).message}`);
    }
    rmSync(beiseite, { recursive: true, force: true });
    await imapEnde.schliesse();
    cdp.close();
  }
  if (fehler > 0) throw new Error(`${fehler} Motiv(e) offen`);
  console.log("\nJetzt die Bilder ANSEHEN.");
}

main().then(() => exit(0), (e: Error) => { console.error(e.message); exit(1); });

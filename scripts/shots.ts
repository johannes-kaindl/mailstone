/**
 * Aufnahme-Treiber fuer die README-Bilder — faehrt den Vertrag aus `docs/images/README.md`
 * gegen ein **laufendes** Obsidian, statt die Bilder von Hand zu klicken.
 *
 * Bruecke, Aufnahme-Primitive und Fixture→Vault liegen zentral im Dach
 * (`obsidian-plugins/tools/obsidian-cdp/`); hier steht nur, welches Bild was zeigt.
 *
 * ## Ablauf (Zweitinstanz, nie die reguelaere Instanz)
 *
 * ```bash
 * npm run build
 * npm run shots -- --setup                 # Vault aus dem Fixture bauen
 * # Vault in $UD/obsidian.json eintragen, Zweitinstanz mit eigenem Profil und Port starten
 * # (Rezept: Dach-AGENTS § Staging-Vaults)
 * # Oberflaechensprache Englisch (obsidian.json language UND localStorage language)
 * python3 ~/.claude/hooks/obsidian-cdp-lock.py acquire --label mailstone --intent "shots.ts" --exclusive focus --port <port>
 * npm run shots -- --port <port>           # alles aufnehmen
 * npm run shots -- --port <port> --only hero.png
 * npm run shots -- --list
 * ```
 *
 * Aufnahme-Vault ist `<vault-name>-shots` neben dem Staging-Vault des GUI-Smokes — nicht
 * derselbe: `buildVault` raeumt einen Vault leer, und der Smoke-Vault traegt
 * `calendar-notes`/`tasknotes` fuer `smoke:e2e`.
 *
 * ## Was dieser Treiber selbst herstellt
 *
 * Die Mails entstehen ueber das echte Kommando **Import .eml files from a vault folder** aus
 * synthetischen `.eml` (nur example.org/.net/.com). Das Konto samt Laufzustand des
 * Seitenpanels wird dagegen **gesetzt**: die README-Bilder sollen ohne Gegenstelle
 * entstehen, und ein echtes Postfach kommt in kein Bild. Der Vertrag nennt das bei den betroffenen Bildern.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { argv, cwd, exit } from "node:process";

import { attachTo, bereiteInstanzVor, Cdp, closeExtraLeaves, mitPlatzhalterSchluessel, openExisting, pollUntil, requireUntil, requireVisible } from "../../../tools/obsidian-cdp/cdp.js";
import { boxOf, capture, setWindowSize, writeShot, type Rect, type ShotOptions } from "../../../tools/obsidian-cdp/shot.js";
import { buildVault, stagingVaultDir } from "../../../tools/obsidian-cdp/vault.js";

const PLUGIN_ID = "mailstone";
const REPO_NAME = "mailstone";
const VAULT_NAME = `${REPO_NAME}-shots`;
const OUT_DIR = "docs/images";
const OPTS: ShotOptions = { outDir: OUT_DIR, captureWidth: 1200, thumbWidth: 380 };
const ACCOUNT_ID = "shots-demo";
const SECRET_ID = "mailstone-shots-demo";

function arg(flag: string, fallback: string): string {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] !== undefined ? String(argv[i + 1]) : fallback;
}
// Der Port ist PFLICHT: ein Default 9222 oder ein geratener Port traefe eine fremde Instanz.
const PORT_ARG = arg("--port", "");
const PORT = Number(PORT_ARG);
const ONLY = arg("--only", "");

const wollen = (name: string): boolean => ONLY === "" || ONLY === name;
const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

// ── Vertrag ─────────────────────────────────────────────────────────────────────────────

const VERTRAG = ["hero.png", "mail-note.png", "relink-preview.png", "settings.png", "account.png"] as const;

// ── Vault und Zustand ───────────────────────────────────────────────────────────────────

function setup(): void {
  const repoRoot = cwd();
  const vaultDir = `${stagingVaultDir(REPO_NAME)}-shots`;
  for (const zeile of buildVault({ repoRoot, vaultDir, fixtureDir: join(repoRoot, OUT_DIR, "fixture"), pluginId: PLUGIN_ID })) {
    console.log(`  ${zeile}`);
  }
  console.log(`\nVault: ${vaultDir}\nJetzt in der Zweitinstanz oeffnen (Eintrag in <profil>/obsidian.json, dort neu starten).`);
}

async function pruefeSprache(cdp: Cdp): Promise<void> {
  const sprache = await cdp.evaluate<string>(`return String(window.localStorage.getItem("language") ?? "") + "|" + document.documentElement.lang;`);
  if (!/^en\b/.test(sprache) && !sprache.startsWith("en|") && !sprache.endsWith("|en")) {
    throw new Error(`Oberflaeche nicht Englisch (localStorage|lang = "${sprache}"): obsidian.json language UND localStorage language setzen, neu starten.`);
  }
}

/** Import ueber das echte Kommando, danach Konto + Laufzustand setzen und das Plugin neu laden. */
async function zustandHerstellen(cdp: Cdp): Promise<void> {
  const vorhanden = await cdp.evaluate<number>(`return app.vault.getMarkdownFiles().filter(f => f.path.startsWith("Mail/")).length;`);
  if (vorhanden === 0) {
    await cdp.evaluate(`app.commands.executeCommandById("${PLUGIN_ID}:import-eml-folder"); return true;`);
    // Seit 0.16.0 fragt der Befehl den Ordner in Obsidians Suchdialog (`pickFolder`, `.prompt` mit `.suggestion-item`).
    const ok = await pollUntil(cdp, `return activeDocument.querySelector(".prompt .suggestion-item") ? true : null;`, 8000, 200);
    if (!ok) throw new Error("Ordner-Suchdialog erschien nicht");
    const gewaehlt = await cdp.evaluate<boolean>(`
      const eintrag = [...activeDocument.querySelectorAll(".prompt .suggestion-item")].find((e) => e.textContent.trim() === "Import");
      eintrag?.click();
      return Boolean(eintrag);`);
    if (!gewaehlt) throw new Error("Ordner „Import“ steht nicht im Suchdialog");
    // Der Import zeigt zuerst eine Vorschau; geschrieben wird erst nach „Import“.
    const vorschauDa = await pollUntil(cdp, `return activeDocument.querySelector(".mailstone-import-preview") ? true : null;`, 8000, 200);
    if (!vorschauDa) throw new Error("Import-Vorschau erschien nicht");
    await pause(400);
    await cdp.evaluate(`[...activeDocument.querySelectorAll(".modal button")].find((b) => b.textContent.trim() === "Import")?.click(); return true;`);
    const fertig = await pollUntil(cdp, `return app.vault.getMarkdownFiles().filter(f => f.path.startsWith("Mail/")).length >= 3 ? true : null;`, 15000, 300);
    if (!fertig) throw new Error("Import lieferte keine drei Notizen");
    await pause(800);
    // Die Relink-Vorschau ist ein Motiv. Seit B1 (Welle 36) verknuepft schon der Import die Threads desselben Laufs; damit das
    // Kommando etwas zu planen hat, setzt das Rezept in der Antwort `in_reply_to` und `references` auf die rohe Message-ID der
    // Vorgaengerin zurueck (der Zustand, den eine Antwort hat, die vor ihrer Vorgaengerin ankam), und fuehrt dann das echte Kommando aus.
    const antwort = await notizPfad(cdp, "-1140-");
    await openExisting(cdp, antwort, "preview");
    const entknuepft = await cdp.evaluate<boolean>(`
      const f = app.vault.getAbstractFileByPath(${JSON.stringify(antwort)});
      const fm = app.metadataCache.getFileCache(f)?.frontmatter ?? {};
      const roh = (v) => {
        const link = String(v ?? "").replace(/^\\[\\[|\\]\\]$/g, "").split("|")[0];
        const ziel = link === "" ? null : app.metadataCache.getFirstLinkpathDest(link, f.path);
        return ziel ? app.metadataCache.getFileCache(ziel)?.frontmatter?.mail_id ?? null : null;
      };
      const vorher = roh(fm.in_reply_to);
      if (!vorher) return false;
      await app.fileManager.processFrontMatter(f, (m) => {
        m.in_reply_to = vorher;
        if (Array.isArray(m.references)) m.references = m.references.map((r) => roh(r) ?? r);
      });
      return true;`);
    if (!entknuepft) throw new Error("Antwort-Notiz traegt keinen aufloesbaren Link in in_reply_to");
    await pause(800);
    await cdp.evaluate(`app.commands.executeCommandById("${PLUGIN_ID}:mail-relink"); return true;`);
    const vorschau = await pollUntil(cdp, `return /Review before writing/.test(document.querySelector(".modal")?.textContent ?? "") ? true : null;`, 8000, 200);
    if (!vorschau) throw new Error("Relink-Vorschau erschien nicht, obwohl die Antwort unverknuepft ist");
    // Die Vorschau gibt es nur im ersten Lauf nach --setup: danach sind die Threads wieder verknuepft.
    if (wollen("relink-preview.png")) {
      await pause(600);
      await schreibe(cdp, "relink-preview.png", await boxOf(cdp, ".modal", 6));
    }
    await cdp.evaluate(`document.querySelector(".modal .mod-cta").click(); return true;`);
    await pause(1200);
  } else if (ONLY === "relink-preview.png") {
    throw new Error("relink-preview.png braucht den ersten Lauf nach --setup (Threads sind schon verknuepft)");
  }
  await cdp.evaluate(`
    const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const konto = (id, label, host, adresse, name) => ({
      id, label,
      imap: { host: "imap." + host, port: 993, tls: "implicit" },
      smtp: { host: "smtp." + host, port: 465, tls: "implicit" },
      username: adresse, secretId: ${JSON.stringify(SECRET_ID)},
      identities: [{ id: "id-" + id, name, address: adresse }], defaultIdentityId: "id-" + id,
      folders: { inbox: "INBOX", allowlist: "Vault", archive: "Archive", sent: "Sent" },
      // Intervall gross: ein Wecker-Lauf gegen den toten Host wuerde den gesetzten Laufzustand ueberschreiben.
      sync: { enabled: true, intervalMin: 600 },
    });
    p.settings.accounts = [
      konto(${JSON.stringify(ACCOUNT_ID)}, "Work mail", "example.net", "alex@example.net", "Alex Sample"),
      konto("shots-demo-2", "Personal", "example.org", "alex.sample@example.org", "Alex Sample"),
    ];
    const leer = { created: 0, reattached: 0, detached: 0, skipped: 0, detachSkipped: 0, errors: 0 };
    await p.saveSettings();
    await app.plugins.disablePlugin(${JSON.stringify(PLUGIN_ID)});
    // Der Laufzustand laesst sich am Plugin nur lesen: gesetzt wird er in data.json, solange es aus ist.
    const stand = await p.loadData();
    stand.runState = {
      [${JSON.stringify(ACCOUNT_ID)}]: { at: Date.now() - 4 * 60000, ok: true, counts: { ...leer, created: 3 } },
      "shots-demo-2": { at: Date.now() - 12 * 60000, ok: true, counts: leer },
    };
    await p.saveData(stand);
    await app.plugins.enablePlugin(${JSON.stringify(PLUGIN_ID)});
    return true;`);
  await pause(1500);
}

async function notizPfad(cdp: Cdp, teil: string): Promise<string> {
  const pfad = await cdp.evaluate<string | null>(`return app.vault.getMarkdownFiles().map(f => f.path).find(p => p.startsWith("Mail/") && p.includes(${JSON.stringify(teil)})) ?? null;`);
  if (!pfad) throw new Error(`Keine Mail-Notiz mit "${teil}" im Vault`);
  return pfad;
}

async function fensterVorbereiten(cdp: Cdp, hoehe = 900): Promise<void> {
  await requireVisible(cdp);
  await setWindowSize(cdp, 1400, hoehe);
  await cdp.evaluate(`
    for (const l of app.workspace.getLeavesOfType(${JSON.stringify("mailstone-cockpit")})) l.detach();
    if (app.workspace.rightSplit.collapsed) app.workspace.rightSplit.expand();
    if (app.workspace.leftSplit.collapsed) app.workspace.leftSplit.expand();
    return true;`);
  await closeExtraLeaves(cdp);
}

async function panelOeffnen(cdp: Cdp): Promise<void> {
  await cdp.evaluate(`app.commands.executeCommandById("${PLUGIN_ID}:open-cockpit"); return true;`);
  const ok = await pollUntil(cdp, `const b = document.querySelector(".workspace-leaf-content[data-type*=mail] .view-content"); return b && b.getBoundingClientRect().width > 100 && b.textContent.trim().length > 0 ? true : null;`, 8000, 200);
  if (!ok) throw new Error("Seitenpanel rendert nicht");
  await pause(600);
}

async function schreibe(cdp: Cdp, name: string, clip: Rect | null, thumb = false): Promise<void> {
  if (!clip) throw new Error(`${name}: Ausschnitt nicht bestimmbar`);
  const png = await capture(cdp, clip, 2);
  console.log(`  ${await writeShot(cdp, name, png, { ...OPTS, thumb })}`);
}

// ── Motive ──────────────────────────────────────────────────────────────────────────────

async function hero(cdp: Cdp): Promise<void> {
  // Fensterhoehe knapp ueber dem Inhalt: bei 640 war ein Drittel des Bildes leere App-Flaeche (42 % identische Zeilen, readme_lint image-whitespace).
  await fensterVorbereiten(cdp, 440);
  // Der Hero zeigt den Text der Mail, nicht das Eigenschaften-Fenster (das ist Sache von mail-note.png).
  await cdp.evaluate(`app.vault.setConfig("propertiesInDocument", "hidden"); return true;`);
  await openExisting(cdp, await notizPfad(cdp, "-1140-"), "preview");
  await panelOeffnen(cdp);
  // Datei-Explorer: Mail und Mail/2026 aufklappen (zwei Durchgaenge, der Unterordner
  // entsteht erst nach dem ersten Klick).
  for (let i = 0; i < 2; i++) {
    await cdp.evaluate(`
      for (const t of document.querySelectorAll(".nav-folder-title")) {
        const p = t.getAttribute("data-path") ?? "";
        if ((p === "Mail" || p === "Mail/2026") && t.parentElement.classList.contains("is-collapsed")) t.click();
      }
      return true;`);
    await pause(500);
  }
  await requireUntil(cdp, `/Last run[\\s\\S]*3 new/.test(document.querySelector(".workspace-leaf-content[data-type*=mail] .view-content")?.textContent ?? "")`, "Das Seitenpanel zeigt den gesetzten Laufzustand nicht", 5000, 200);
  await schreibe(cdp, "hero.png", await boxOf(cdp, ".horizontal-main-container"));
}

async function mailNote(cdp: Cdp): Promise<void> {
  await fensterVorbereiten(cdp, 1040);
  await cdp.evaluate(`app.vault.setConfig("propertiesInDocument", "visible"); return true;`);
  await cdp.evaluate(`app.workspace.leftSplit.collapse(); app.workspace.rightSplit.collapse(); return true;`);
  await openExisting(cdp, await notizPfad(cdp, "-1140-"), "preview");
  // Ohne die Kopfzeile der Ansicht passt die Notiz auch auf einen niedrigen Bildschirm.
  await cdp.evaluate(`const s = document.head.appendChild(document.createElement("style")); s.id = "shots-ohne-kopf"; s.textContent = ".workspace-leaf.mod-active .view-header { display: none; }"; return true;`);
  await pause(800);
  // Ausschnitt auf den Inhalt der Notiz (Eigenschaften bis erster Absatz), ohne die leeren Raender
  // und ohne die Statusleiste des Fensters.
  // Die Lesevorschau rendert Abschnitte nacheinander; erst messen, wenn der Schluss ("… nothing gets lost.") steht.
  await requireUntil(cdp, `/gets lost\\.\\s*$/.test(document.querySelector(".workspace-leaf.mod-active .markdown-preview-view")?.textContent ?? "")`, "Lesevorschau der Mail-Notiz rendert ihren Schluss nicht", 8000, 200);
  const raw = await cdp.evaluate<string | null>(`
    const wurzel = document.querySelector(".workspace-leaf.mod-active");
    const kopf = wurzel?.querySelector(".metadata-container")?.getBoundingClientRect();
    const absaetze = [...(wurzel?.querySelectorAll(".markdown-preview-view p") ?? [])].filter((p) => p.getBoundingClientRect().height > 1);
    const ende = absaetze[absaetze.length - 1]?.getBoundingClientRect();
    if (!kopf || !ende || ende.bottom > innerHeight) return null;
    const rand = 28, oben = Math.max(0, kopf.y - rand);
    return JSON.stringify({ x: Math.max(0, kopf.x - rand), y: oben, width: kopf.width + 2 * rand, height: Math.min(ende.bottom + rand, innerHeight) - oben });`);
  await schreibe(cdp, "mail-note.png", raw ? (JSON.parse(raw) as Rect) : null);
  await cdp.evaluate(`document.getElementById("shots-ohne-kopf")?.remove(); return true;`);
}

async function einstellungen(cdp: Cdp, port: number): Promise<Cdp> {
  // Die Einstellungen sind ein eigenes Fenster; es oeffnet ueber die App des Workspace-Fensters.
  await cdp.evaluate(`app.setting.open(); app.setting.openTabById(${JSON.stringify(PLUGIN_ID)}); return true;`);
  await pause(1500);
  const fenster = await attachTo("settings", port, VAULT_NAME);
  if (!fenster) throw new Error("Einstellungen-Fenster nicht gefunden");
  await setWindowSize(fenster, 1100, 940);
  await requireUntil(fenster, `document.querySelector(".vertical-tab-content .setting-item")`, "Einstellungen-Tab zeigt keine Zeile", 8000, 200);
  await pause(600);
  return fenster;
}

/** Setzt Teilbilder gleicher Breite untereinander (ffmpeg `vstack`, wie `framesToGif` der Bruecke von ffmpeg abhaengt). */
function stapeln(teile: Buffer[]): Buffer {
  if (teile.length === 1) return teile[0]!;
  const dir = mkdtempSync(join(tmpdir(), "mailstone-shots-"));
  try {
    const eingaben = teile.map((t, i) => { const f = join(dir, `${String(i)}.png`); writeFileSync(f, t); return f; });
    const aus = join(dir, "aus.png");
    execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...eingaben.flatMap((f) => ["-i", f]), "-filter_complex", `vstack=inputs=${String(teile.length)}`, aus]);
    return readFileSync(aus);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function settingsBild(cdp: Cdp, port: number): Promise<void> {
  const fenster = await einstellungen(cdp, port);
  // Vorgabe-Aufbau „Jump menu“: Hilfe, Übersicht mit einer Zeile je Bereich, darunter alle Bereiche. Die Seite ist laenger als das Fenster (das nicht hoeher
  // sein kann als der Bildschirm), und der Renderer zeichnet nichts ausserhalb des Fensters (gemessen 2026-11-24: eine Aufnahme ueber den Rand blieb leer).
  // Deshalb: in Stuecken von der Hoehe des sichtbaren Bereichs durchscrollen, je Stueck aufnehmen und lueckenlos untereinandersetzen. Das Bild endet vor dem
  // Bereich „Storage“: die ganze Seite waere als Vorschau unlesbar lang (5096 px).
  const raw = await fenster.evaluate<string | null>(`
    const inhalt = document.querySelector(".vertical-tab-content");
    if (!inhalt) return null;
    const namen = [...inhalt.querySelectorAll(".setting-item-name")].map((n) => n.textContent.trim());
    const kopf = [...inhalt.querySelectorAll(".setting-item-heading")].find((z) => z.querySelector(".setting-item-name")?.textContent?.trim() === "Storage");
    if (!kopf || !namen.includes("Overview") || !namen.includes("Settings layout")) return null;
    inhalt.scrollTop = 0;
    const r = inhalt.getBoundingClientRect();
    return JSON.stringify({ x: r.x, y: r.y, width: r.width, hoehe: inhalt.clientHeight, ende: kopf.getBoundingClientRect().top - r.y - 4 });`);
  if (!raw) throw new Error("settings.png: Übersicht, „Settings layout“ oder Überschrift „Storage“ nicht gefunden (Aufbau der Seite geaendert?)");
  const m = JSON.parse(raw) as { x: number; y: number; width: number; hoehe: number; ende: number };
  const teile: Buffer[] = [];
  for (let oben = 0; oben < m.ende; oben += m.hoehe) {
    const ist = await fenster.evaluate<number>(`const c = document.querySelector(".vertical-tab-content"); c.scrollTop = ${String(oben)}; await new Promise((r) => setTimeout(r, 400)); return c.scrollTop;`);
    // Am Seitenende kann der Scrollbereich weniger weit scrollen als verlangt: das Stueck beginnt dann entsprechend weiter unten im Fenster.
    const versatz = oben - ist;
    const hoehe = Math.min(m.hoehe - versatz, m.ende - oben);
    teile.push(await capture(fenster, { x: m.x, y: m.y + versatz, width: m.width, height: hoehe }, 2));
  }
  console.log(`  ${await writeShot(fenster, "settings.png", stapeln(teile), { ...OPTS, thumb: true })} (${String(teile.length)} Teile)`);
  fenster.close();
}

async function dialogSchliessen(fenster: Cdp): Promise<void> {
  await fenster.evaluate(`
    const abbrechen = [...document.querySelectorAll(".modal:not(.mod-settings) button")].find((b) => b.textContent.trim() === "Cancel");
    abbrechen?.click();
    return Boolean(abbrechen);`);
  const zu = await pollUntil(fenster, `return document.querySelector(".modal:not(.mod-settings)") ? null : true;`, 4000, 200);
  if (!zu) throw new Error("Konto-Dialog liess sich nicht schliessen");
}

async function konto(cdp: Cdp, port: number): Promise<void> {
  // Der Dialog liest den festen Eintrag des Kontos (Kennung mit Vault-Salz), nicht den gesetzten Platzhalter.
  const fest = await cdp.evaluate<string>(`
    const p = app.plugins.plugins[${JSON.stringify(PLUGIN_ID)}];
    const id = "mailstone-" + ${JSON.stringify(ACCOUNT_ID)} + "-" + p.settings.vaultSalt;
    app.secretStorage.setSecret(id, "demo-not-a-real-password");
    p.settings.accounts = p.settings.accounts.map((a) => (a.id === ${JSON.stringify(ACCOUNT_ID)} ? { ...a, secretId: id } : a));
    return id;`);
  try {
    await kontoBild(cdp, port);
  } finally {
    await cdp.evaluate(`const s = app.secretStorage; if (typeof s.deleteSecret === "function") await s.deleteSecret(${JSON.stringify(fest)}); else await s.setSecret(${JSON.stringify(fest)}, ""); return true;`);
  }
}

async function kontoBild(cdp: Cdp, port: number): Promise<void> {
  const fenster = await einstellungen(cdp, port);
  // Im Vorgabe-Aufbau „Jump menu“ steht die Kontenliste auf derselben Seite, unter „Connection“.
  const bearbeiten = await pollUntil(fenster, `
    const zeile = [...document.querySelectorAll(".setting-item")].find((e) => e.querySelector(".setting-item-name")?.textContent === "Work mail");
    const knopf = zeile && [...zeile.querySelectorAll("button")].find((b) => b.textContent.trim() === "Edit");
    if (!knopf) return null; knopf.click(); return true;`, 8000, 200);
  if (!bearbeiten) throw new Error("Konto-Zeile „Work mail“ mit „Edit“ erschien nicht");
  const ok = await pollUntil(fenster, `return document.querySelector(".modal:not(.mod-settings) input") ? true : null;`, 8000, 200);
  if (!ok) throw new Error("Konto-Dialog erschien nicht");
  // Breiter und höher als üblich: sonst bricht die Beschreibung des Passwortfelds schmal um und das Bild endet mitten im Satz.
  await fenster.evaluate(`const m = document.querySelector(".modal:not(.mod-settings)"); m.style.width = "720px"; m.style.maxHeight = "98vh"; return true;`);
  await fenster.evaluate(`document.activeElement?.blur(); return true;`);
  await pause(600);
  // Der Dialog ist hoeher als das Fenster (er scrollt innen): auf den sichtbaren Teil begrenzen,
  // sonst haengt ein schwarzer Streifen unter dem Bild.
  const raw = await fenster.evaluate<string | null>(`
    const r = document.querySelector(".modal:not(.mod-settings)")?.getBoundingClientRect();
    if (!r) return null;
    const x = Math.max(0, r.x - 6), y = Math.max(0, r.y - 6);
    return JSON.stringify({ x, y, width: Math.min(r.width + 12, window.innerWidth - x), height: Math.min(r.height + 12, window.innerHeight - y) });`);
  await schreibe(fenster, "account.png", raw ? (JSON.parse(raw) as Rect) : null);
  await dialogSchliessen(fenster);
  fenster.close();
}

// ── main ────────────────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  if (argv.includes("--list")) { console.log(VERTRAG.join("\n")); return; }
  if (argv.includes("--setup")) { setup(); return; }
  if (PORT_ARG === "" || !Number.isInteger(PORT)) {
    throw new Error("--port <n> fehlt. Dieses Rezept hat keinen Standardport; die Zweitinstanz-Anleitung steht im Dateikopf.");
  }
  if (!existsSync(join(cwd(), OUT_DIR, "fixture"))) throw new Error("Fixture fehlt (docs/images/fixture)");
  void readFileSync;

  const cdp = await attachTo("workspace", PORT, VAULT_NAME);
  if (!cdp) throw new Error(`Kein Fenster fuer Vault "${VAULT_NAME}" auf Port ${String(PORT)}.`);
  await requireVisible(cdp);
  // Frisches Profil: Vertrauensdialog bestätigen, Restricted Mode aufheben, Plugin laden, Aufnahmesprache setzen. Ohne den Aufruf zeigt jedes Bild
  // den Vertrauensdialog, und das Plugin fehlt im Renderer (Brücke README § Frisches Profil vorbereiten).
  const vor = await bereiteInstanzVor(cdp, { pluginIds: [PLUGIN_ID], nurVault: VAULT_NAME, sprache: "en" });
  console.log(`Instanz: ${vor.hinweis}`);
  // Der Sprach-Guard unten liest nur `localStorage.language`, das `sprache: "en"` selbst setzt; die Oberfläche kommt vom Start (`--lang=en-US`).
  if (vor.sprachePasst === false) throw new Error(`Oberfläche nicht Englisch: ${vor.hinweis}`);

  await pruefeSprache(cdp);
  // Der Platzhalter-Schlüssel des Demo-Kontos (zustandHerstellen legt das Konto an) wird nach dem Lauf entfernt, auch bei Fehler und Ctrl-C.
  await mitPlatzhalterSchluessel(cdp, { id: SECRET_ID, wert: "demo-not-a-real-password" }, async () => {
    await zustandHerstellen(cdp);

    const motive: Record<string, () => Promise<void>> = {
      "hero.png": () => hero(cdp),
      "mail-note.png": () => mailNote(cdp),
      "relink-preview.png": () => Promise.resolve(), // entsteht in zustandHerstellen()
      "settings.png": () => settingsBild(cdp, PORT),
      "account.png": () => konto(cdp, PORT),
    };
    for (const name of VERTRAG) {
      if (ONLY && ONLY !== name) continue;
      console.log(`── ${name}`);
      await motive[name]!();
    }
  });
  cdp.close?.();
}

main().then(() => exit(0), (e: unknown) => { console.error(e instanceof Error ? e.message : String(e)); exit(1); });

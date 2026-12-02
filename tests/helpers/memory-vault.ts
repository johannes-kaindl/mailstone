// In-Memory-Vault fuer Tests, die auf dem vendorten Kit-Mock (makeFakeApp()) aufbauen.
// Der Kit-Mock selbst ist ein Spy-Stub ohne Dateibaum (create liefert ein leeres TFile,
// adapter.exists ist immer true, getFileCache immer null) — fuer PlanExecutor/findMailNotes
// braucht es echte Persistenz innerhalb eines Tests. Ergaenzt makeFakeApp() per
// mockImplementation, ersetzt/aendert den vendorten Mock nicht. Wird auch von Task 10 benutzt.
import { makeFakeApp, TFile } from "../vendor/kit/obsidian-mock";
import { parseFrontmatter, serializeFrontmatter, type FmValue } from "../../src/vendor/kit/frontmatter";

export { TFile };

interface Entry {
  content: string | ArrayBuffer;
  file: TFile;
}

function isBinary(v: string | ArrayBuffer): v is ArrayBuffer {
  return v instanceof ArrayBuffer;
}

// Rueckgabetyp bleibt lose (any), wie makeFakeApp() selbst — Kit-Mock-Konvention;
// eslint laeuft ohnehin nicht ueber tests/ (siehe eslint.config.mjs ignores).
export function makeApp(seed?: { path: string; frontmatter: Record<string, FmValue> }[]): any {
  const app = makeFakeApp();
  const files = new Map<string, Entry>();
  const folders = new Set<string>();

  // Synchrones Vorbelegen fuer Tests, die nur das Frontmatter brauchen (z. B. mailIndex) —
  // ohne den Umweg ueber async app.vault.create.
  for (const s of seed ?? []) {
    const content = serializeFrontmatter(s.frontmatter, Object.keys(s.frontmatter));
    files.set(s.path, { content, file: new TFile(s.path) });
  }

  app.vault.create = async (path: string, content: string): Promise<TFile> => {
    if (files.has(path)) throw new Error(`memory-vault: bereits vorhanden: ${path}`);
    const file = new TFile(path);
    files.set(path, { content, file });
    return file;
  };
  app.vault.createBinary = async (path: string, data: ArrayBuffer): Promise<TFile> => {
    if (files.has(path)) throw new Error(`memory-vault: bereits vorhanden: ${path}`);
    const file = new TFile(path);
    files.set(path, { content: data, file });
    return file;
  };
  app.vault.createFolder = async (path: string): Promise<void> => {
    folders.add(path);
  };
  // Wie `fileManager.renameFile`: Datei zieht um, das TFile-Objekt traegt danach den neuen Pfad; ein belegtes Ziel wirft.
  app.fileManager.renameFile = async (file: TFile, to: string): Promise<void> => {
    const e = files.get(file.path);
    if (!e) throw new Error(`memory-vault: nicht gefunden: ${file.path}`);
    if (files.has(to)) throw new Error(`memory-vault: bereits vorhanden: ${to}`);
    files.delete(file.path);
    Object.assign(file, new TFile(to));
    files.set(to, e);
  };
  app.vault.modify = async (file: TFile, content: string): Promise<void> => {
    const e = files.get(file.path);
    if (!e) throw new Error(`memory-vault: nicht gefunden: ${file.path}`);
    e.content = content;
  };
  app.vault.read = async (file: TFile): Promise<string> => {
    const e = files.get(file.path);
    if (!e || isBinary(e.content)) throw new Error(`memory-vault: keine Textdatei: ${file.path}`);
    return e.content;
  };
  app.vault.cachedRead = app.vault.read;
  app.vault.readBinary = async (file: TFile): Promise<ArrayBuffer> => {
    const e = files.get(file.path);
    if (!e || !isBinary(e.content)) throw new Error(`memory-vault: keine Binaerdatei: ${file.path}`);
    return e.content;
  };
  app.vault.getFiles = (): TFile[] => [...files.values()].map((e) => e.file);
  app.vault.getMarkdownFiles = (): TFile[] =>
    [...files.values()].map((e) => e.file).filter((f) => f.extension === "md");
  app.vault.getAbstractFileByPath = (path: string): TFile | null => files.get(path)?.file ?? null;
  app.vault.getFileByPath = (path: string): TFile | null => files.get(path)?.file ?? null;

  app.vault.adapter.exists = async (path: string): Promise<boolean> => files.has(path) || folders.has(path);
  // Fuer obsidian-kit `ensureVaultFolder` (K15): `stat` unterscheidet Datei und Ordner, `list` liefert die direkten Kinder (die Schreibung
  // vorhandener Ordner). Ein Ordner, der nur als Elternteil einer Datei existiert, zaehlt nicht: angelegt wird er wie in Obsidian ueber createFolder.
  app.vault.adapter.stat = async (path: string): Promise<{ type: "file" | "folder" } | null> =>
    files.has(path) ? { type: "file" } : folders.has(path) ? { type: "folder" } : null;
  app.vault.adapter.list = async (dir: string): Promise<{ files: string[]; folders: string[] }> => {
    const prefix = dir === "/" || dir === "" ? "" : `${dir}/`;
    const child = (p: string): boolean => p.startsWith(prefix) && p.length > prefix.length && !p.slice(prefix.length).includes("/");
    return { files: [...files.keys()].filter(child), folders: [...folders].filter(child) };
  };
  app.vault.adapter.read = async (path: string): Promise<string> => {
    const e = files.get(path);
    if (!e || isBinary(e.content)) throw new Error(`memory-vault: keine Textdatei: ${path}`);
    return e.content;
  };

  app.metadataCache.getFileCache = (file: TFile): { frontmatter: Record<string, FmValue> } | null => {
    const e = files.get(file.path);
    if (!e || isBinary(e.content)) return null;
    return { frontmatter: parseFrontmatter(e.content).data };
  };

  app.fileManager.processFrontMatter = async (
    file: TFile,
    fn: (fm: Record<string, FmValue>) => void,
  ): Promise<void> => {
    const e = files.get(file.path);
    if (!e || isBinary(e.content)) throw new Error(`memory-vault: keine Textdatei: ${file.path}`);
    const parsed = parseFrontmatter(e.content);
    const fm: Record<string, FmValue> = { ...parsed.data };
    fn(fm);
    const order = [...parsed.order];
    for (const k of Object.keys(fm)) if (!order.includes(k)) order.push(k);
    e.content = `${serializeFrontmatter(fm, order)}${parsed.body}`;
  };

  // Obsidian legt Anhaenge in den konfigurierten Anhangordner und weicht Kollisionen mit
  // einem Zaehler aus. Async wie das Original — genau deshalb loest command-flow die Pfade
  // vorab auf, statt sie im Plan zu berechnen.
  app.fileManager.getAvailablePathForAttachment = async (name: string): Promise<string> => {
    const base = `Anhaenge/${name}`;
    if (!files.has(base)) return base;
    const dot = name.lastIndexOf(".");
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : "";
    for (let n = 1; ; n++) {
      const candidate = `Anhaenge/${stem} ${n}${ext}`;
      if (!files.has(candidate)) return candidate;
    }
  };

  // Papierkorb: die Datei verschwindet aus dem Vault, der Pfad wird vermerkt (Obsidian folgt hier
  // der Einstellung des Vaults; fuer die Tests zaehlt, DASS trashFile gerufen wurde).
  const trashed: string[] = [];
  app.fileManager.trashFile = async (file: TFile): Promise<void> => {
    if (!files.delete(file.path)) throw new Error(`memory-vault: nicht gefunden: ${file.path}`);
    trashed.push(file.path);
  };

  return Object.assign(app, { __files: files, __trashed: trashed });
}

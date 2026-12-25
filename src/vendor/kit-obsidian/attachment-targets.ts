// vendored from obsidian-kit@0.169.0, src/obsidian/attachment-targets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Anhänge (Name und Bytes) auf Ziele im Anhang-Ordner auflösen, ohne etwas zu schreiben. Herkunft: App `mailstone` `obsidian/attachment-targets.ts` (gehoben Welle 48, D19).
// Unterschiede zur Vorlage, je mit Grund: (1) Eingabe `{key,name,data}[]` statt der Mail, inline-Teile filtert der Aufrufer; (2) Namen werden ohne Groß-/Kleinschreibung verglichen (Fehler der Vorlage:
// `Rechnung.pdf` und `rechnung.pdf` im selben Lauf bekamen auf macOS, Windows und iOS zwei Ziele, die dieselbe Datei sind, das zweite Schreiben scheiterte);
// (3) `/` und `\` im Namen werden zu `_` (ein fremder Name legt keinen Unterordner an);
// (4) führende Punkte werden zu `_` (versteckte Dateien indiziert Obsidian nicht, `createExclusive` lehnt sie ab und die Notiz entstünde nie).
import { normalizePath, type App, type TFile } from "obsidian";
import { bytesEqual } from "../code-kit/bytes-equal";
import { foldCase } from "../code-kit/fold-case";
import { joinVaultPath, vaultDirname } from "../kit/vault-path";

export interface AttachmentInput {
  /** Kennung des Aufrufers, Schlüssel im Ergebnis. */
  key: string;
  name: string;
  data: Uint8Array;
}

export interface AttachmentTarget {
  path: string;
  /** `false`: dort liegt (oder wird in diesem Lauf liegen) schon dieselbe Datei, nur verlinken. */
  write: boolean;
}

export type AttachmentTargetResolver = (items: readonly AttachmentInput[], notePath: string) => Promise<Map<string, AttachmentTarget>>;

/** Bei Kollision hängt Obsidian " 1", " 2" an den Stamm; dasselbe Muster für Pfade, die erst dieser Lauf belegt. */
function numbered(path: string, n: number): string {
  const cut = path.lastIndexOf("/") + 1;
  const dot = path.lastIndexOf(".");
  return dot > cut ? `${path.slice(0, dot)} ${String(n)}${path.slice(dot)}` : `${path} ${String(n)}`;
}

/**
 * Löst Anhänge im Vault auf: der Pfad kommt von `fileManager.getAvailablePathForAttachment` (Anhangordner der Obsidian-Einstellungen); liegt am blanken Namen schon eine
 * BYTE-GLEICHE Datei, wird sie verlinkt statt kopiert. Der Resolver gehört zu EINEM Lauf und merkt sich, was der Lauf schon vergeben hat: die Dateien sind beim Auflösen noch
 * nicht geschrieben, zwei `rechnung.pdf` bekämen sonst denselben Pfad. Geschrieben wird nichts; wer `write: true` bekommt, legt mit `createBinary` an (nie überschreiben).
 */
export function createAttachmentTargetResolver(app: App): AttachmentTargetResolver {
  const reserved = new Map<string, { path: string; data: Uint8Array }>();
  const existing = (path: string): TFile | null => {
    const exact = app.vault.getFileByPath(normalizePath(path));
    if (exact) return exact;
    const wanted = foldCase(normalizePath(path));
    return app.vault.getFiles().find((f) => foldCase(f.path) === wanted) ?? null;
  };
  const taken = (path: string): boolean => reserved.has(foldCase(path)) || app.vault.getAbstractFileByPath(normalizePath(path)) !== null || existing(path) !== null;

  return async (items, notePath) => {
    const out = new Map<string, AttachmentTarget>();
    for (const item of items) {
      const name = item.name.replace(/[\\/]/g, "_").replace(/^\.+/, "_");
      const free = await app.fileManager.getAvailablePathForAttachment(name, notePath);
      const blank = joinVaultPath(vaultDirname(free), name);
      // Wiederverwenden: der blanke Name gehört schon dieser Datei (im Vault oder von diesem Lauf).
      const pending = reserved.get(foldCase(blank));
      if (pending && bytesEqual(pending.data, item.data)) { out.set(item.key, { path: pending.path, write: false }); continue; }
      if (!pending && foldCase(blank) !== foldCase(free)) {
        const there = existing(blank);
        if (there && bytesEqual(new Uint8Array(await app.vault.readBinary(there)), item.data)) {
          out.set(item.key, { path: there.path, write: false });
          continue;
        }
      }
      let path = free;
      for (let n = 1; taken(path); n++) path = numbered(free, n);
      reserved.set(foldCase(path), { path, data: item.data });
      out.set(item.key, { path, write: true });
    }
    return out;
  };
}

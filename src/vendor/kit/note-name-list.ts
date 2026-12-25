// vendored from obsidian-kit@0.171.1, src/pure/note-name-list.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Notizen in einer Meldung beim Namen nennen statt nur zu zählen: ein paar Namen, vom Rest die Zahl.
import { noteName } from "../code-kit/rel-path";

/** Die Namen der Notizen (ohne Ordner und `.md`), durch Komma getrennt. Sind es mehr als `max`, folgt nach einem Leerzeichen `more(n)` mit der Zahl der übrigen, etwa „… und 2 weitere“. */
export function noteNameList(paths: readonly string[], more: (rest: number) => string, max = 5): string {
  const names = paths.slice(0, max).map(noteName).join(", ");
  return paths.length > max ? `${names} ${more(paths.length - max)}` : names;
}

// vendored from obsidian-kit@0.178.0, src/apps/mailstone/obsidian/tasknotes-bridge.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Bruecke zu TaskNotes. Muster: src/obsidian/calendar-notes-bridge.ts (koda-agent/
// src/obsidian/retrieval.ts als Ursprung). Bei JEDEM Aufruf frisch lesen — das
// Nachbarplugin kann mitten in der Sitzung deaktiviert werden.
import type { App } from "obsidian";
import { readTaskNotesApi } from "../../../kit-obsidian/capability-apis";
import { quietMarkdown } from "../../../kit/quiet-code";
import { quietLinks } from "../../../kit/quiet-links";
import { createTaskNotesTask, type TaskNotesTaskInput } from "../../../kit/tasknotes-source";

// Lesen und Formpruefung (ohne `hasCapability`, die Capability-Strings sind unzuverlaessig) stehen in der Bibliothek.
export { readTaskNotesApi };

/** Baut die Eingabe fuer `tasks.create` aus dem Plan (Feldnamen aus der Messung, Spec § 8.1):
 *  `due` statt `dueDate`, der Notiz-Link geht als Wikilink in `details` — TaskNotes hat kein
 *  eigenes Link-Feld und rendert `details` als Aufgaben-Rumpf. */
function buildTaskInput(req: { title: string; due: string | null; noteLink: string }): TaskNotesTaskInput {
  return {
    // Der Titel ist meist der Betreff, und TaskNotes schreibt ihn in eine neue Notiz.
    title: quietMarkdown(req.title),
    ...(req.due !== null ? { due: req.due } : {}),
    details: quietLinks(`[[${req.noteLink}]]`, () => true),
  };
}

/** Fuehrt die Absicht aus. Wirft NIE — die Zusage gehoert der Seite, die sie gibt, nicht
 *  jedem Aufrufer einzeln (REGISTRY, Anbieter-Muster). Liest die API und prueft ihre Form ein
 *  ZWEITES Mal: zwischen dem Anbieten des Kommandos (Pruefstelle 1, s. main.ts) und diesem
 *  Aufruf liegt beliebig viel Zeit, in der das Nachbarplugin deaktiviert worden sein kann.
 *  Kein `validateTask`-Schritt (Ruling Task 0, s. Spec § 2.1/§ 8.1): gemessen erwartet es ein
 *  vollstaendiges TaskInfo und meldet fuer jede gueltige Erstellungs-Eingabe missing_required —
 *  ein Fehlschlag von `tasks.create` selbst kommt als task-create-failed zurueck. */
export async function createTaskViaBridge(
  app: App,
  req: { title: string; due: string | null; noteLink: string },
): Promise<{ ok: true; path: string } | { ok: false; code: "tasknotes-unavailable" | "task-create-failed" }> {
  // readTaskNotesApi tastet Eigenschaften eines FREMDEN Objekts ab (app.plugins.plugins.
  // tasknotes.api) — ein werfender Getter oder Proxy dort wuerde die "wirft NIE"-Zusage
  // brechen, waere also im try/catch, nicht davor (Fix-Runde 1, Task 5).
  let api: ReturnType<typeof readTaskNotesApi>;
  try {
    api = readTaskNotesApi(app);
  } catch {
    return { ok: false, code: "tasknotes-unavailable" };
  }
  if (!api) return { ok: false, code: "tasknotes-unavailable" };
  const result = await createTaskNotesTask(api, buildTaskInput(req));
  return result.ok ? { ok: true, path: result.path } : { ok: false, code: "task-create-failed" };
}

// vendored from obsidian-kit@0.149.0, src/obsidian/pseudonymizer-batch.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Stapel-Aufruf der Pseudonymisierung (Welle 46, k2): viele Dokumente nacheinander durch `pseudonymizeFor`. Gehoben aus der Schleife in
// `apps/mailstone/core/sync/service.ts`; Erstverbraucher ist der Bestands-Befehl von mailstone, später Docs Mirror. Schnittstelle abgestimmt mit der
// Design-Session des Pseudonymizer-Stapel-Laufs (2026-12-11).
//
// **Der Baustein schreibt nichts.** Er holt Element für Element, ruft den Port und reicht den Ausgang an `onItem`; schreiben tut der Aufrufer, und nur bei
// `pseudonymized` (und bei `plain`, wenn er das will). Was nicht fertig ist, kommt nie als `pseudonymized` an: ein Wurf, eine Antwort ohne Form und eine
// Antwort, der ein angefragter Teil fehlt (`incomplete`), sind `error`. Das Ergebnis des Laufs trägt nur Schlüssel, Gründe und Zahlen, nie Text und nie
// die Meldung eines Fehlers.
//
// **Angehalten wird der ganze Lauf**, wenn der Grund für alle folgenden Elemente gilt:
// - `wait` mit `absent`, `not-set-up`, `locked`, `not-ready`, `storage-failed` (und jedem Grund, den dieser Stand nicht kennt): das Element geht noch an
//   `onItem` und steht in `waiting`, danach ist Schluss.
// - `plain` aus einem anderen Grund als `off` (in „Wenn verfügbar“ fehlt das Plugin): Vorgabe `onPlain: "stop"`, das Element geht NICHT an `onItem`.
//   `onPlain: "continue"` liefert jedes Element als `plain` (ein Spiegel schreibt dann Klartext wie bisher).
// - das Abbruchsignal (`aborted`; `key` ist das erste nicht mehr bearbeitete Element). Kommt es, während der Port läuft, wird dessen Ergebnis nicht mehr
//   geliefert: nach „Abbrechen“ wird nichts mehr geschrieben.
// - die Quelle wirft (`source-failed`, ohne `key`): die Zahlen bis dahin bleiben erhalten.
// `deferred`, `cancelled` und `error` betreffen nur ihr Element, der Lauf geht weiter.
//
// Unterschiede zu den drei Einzelwegen von mailstone, jeder mit Grund:
// - Sync (`core/sync/service.ts`) versucht nach `locked`/`not-ready`/`storage-failed` jede weitere Mail; hier ist nach der ersten Schluss, weil ein Lauf
//   über den Bestand sonst tausende Notizen liest, um tausendmal dasselbe zu hören. Der Sync hat höchstens 200 Mails und läuft von selbst wieder.
// - Alle drei schreiben bei `plain` den Klartext (das ist „Wenn verfügbar“ für eine NEUE Mail); ein Lauf über Bestehendes, der ohne Plugin Klartext
//   „fertig“ meldet, hätte nichts getan und sähe erledigt aus. Deshalb ist Anhalten die Vorgabe.
// - Ohne gebundenen Port setzen alle drei `wait/not-ready` ein; hier ist `port` ein Pflichtfeld.
// - `.eml`-Import und Re-render fragen mit `interactive: true`; hier bestimmt der Aufrufer das je Anfrage (ein Prüffenster je Notiz ist bei einem Stapel
//   in aller Regel falsch).
// - mailstone prüft nach dem Port die gesperrten Mail-Felder (`lockedFieldsChanged`). Das ist Mail-Wissen und bleibt beim Aufrufer: er prüft in `onItem`
//   und wirft (zählt als `write-failed`). Die allgemeine Hälfte, „jeder angefragte Teil ist da“, prüft der Baustein.
// - Wie mailstone: `deferred` und `cancelled` warten, ein Wurf wird ein Fehler, der Lauf geht weiter.

import type { App } from "obsidian";
import type { TransformRequest } from "../kit/pseudonymizer-source";
import { createCooperativeYield } from "../code-kit/cooperative-yield";
import { errorMessage } from "../code-kit/error-message";
import { createMacrotaskPause, type MacrotaskPause } from "../code-kit/web/macrotask-pause";
import { pseudonymizeFor, type PseudonymizeMode, type PseudonymizeOutcome, type PseudonymizerCallOptions } from "./pseudonymizer-call";
import { resolvePseudonymizerCallStrings } from "./pseudonymizer-call-strings";

/** Ein Dokument des Stapels: der Schlüssel, unter dem der Aufrufer es wiederfindet, und die Anfrage an den Pseudonymizer. */
export interface PseudonymizeBatchItem { key: string; req: TransformRequest }

/** Der Weg zum Pseudonymizer. Standard: `pseudonymizePort(app, mode)`; der Pseudonymizer selbst und Tests geben ihren eigenen. */
export type PseudonymizePort = (req: TransformRequest) => Promise<PseudonymizeOutcome>;

export type PseudonymizeWaitReason = Extract<PseudonymizeOutcome, { kind: "wait" }>["reason"];

export type PseudonymizeBatchStopReason = Exclude<PseudonymizeWaitReason, "deferred" | "cancelled"> | "aborted" | "source-failed";

/** Der Ausgang eines Laufs: nur Schlüssel, Gründe und Zahlen. Jedes bearbeitete Element steht in genau einem der fünf Felder davor. */
export interface PseudonymizeBatchResult {
  pseudonymized: number;
  plain: number;
  /** Elemente, bei denen `onItem` `"skipped"` zurückgab. */
  skipped: number;
  waiting: { key: string; reason: PseudonymizeWaitReason }[];
  errors: { key: string; reason: "invalid-input" | "threw" | "incomplete" | "write-failed" }[];
  /** Gesetzt, wenn der Lauf vor dem Ende der Quelle anhielt. `key`: das Element, an dem angehalten wurde (fehlt bei `source-failed`). */
  stopped?: { reason: PseudonymizeBatchStopReason; key?: string };
}

export interface PseudonymizeBatchOptions<T extends PseudonymizeBatchItem = PseudonymizeBatchItem> {
  port: PseudonymizePort;
  /** Je Element einmal, nacheinander. Hier wird geschrieben. Wirft der Aufruf, zählt das Element als Fehler `write-failed` und der Lauf geht weiter.
   *  Gibt er `"skipped"` zurück (nichts zu schreiben), zählt ein `pseudonymized`/`plain` als `skipped`. */
  onItem(key: string, outcome: PseudonymizeOutcome, item: T): void | "skipped" | Promise<void | "skipped">;
  signal?: AbortSignal;
  /** Nach jedem bearbeiteten Element. Ein Wurf hält den Lauf nicht an. */
  onProgress?(done: number, total?: number): void;
  /** Nur Durchreiche an `onProgress`: die Quelle kennt ihre Länge nicht. */
  total?: number;
  /** Was bei `plain` aus einem anderen Grund als `off` geschieht. Vorgabe `"stop"`. */
  onPlain?: "stop" | "continue";
  /** Die Atempause für die Oberfläche. Vorgabe: eine Makrotask-Pause (`web/macrotask-pause`), die Chromium im Hintergrund nicht drosselt. */
  yieldToUi?: () => Promise<void>;
  /** Wie oft nachgegeben wird, in Millisekunden. Vorgabe 50. */
  yieldEveryMs?: number;
}

/** Der Standard-Port: `pseudonymizeFor` mit der Stellung des Verbrauchers. Liest die Plugin-API je Aufruf frisch. */
export function pseudonymizePort(app: App, mode: PseudonymizeMode, opts?: PseudonymizerCallOptions): PseudonymizePort {
  return (req) => pseudonymizeFor(app, mode, req, opts);
}

interface Answer { outcome: PseudonymizeOutcome; errorReason?: "incomplete" }

/** Ruft den Port und lässt nur durch, was die Form hat. Wirft nie. */
async function ask(port: PseudonymizePort, req: TransformRequest): Promise<Answer> {
  const unexpected = (): string => resolvePseudonymizerCallStrings().unexpectedTransform;
  try {
    const outcome = await port(req);
    switch (outcome.kind) {
      case "plain": case "wait": case "error": return { outcome };
      case "pseudonymized": {
        const got = new Set(outcome.result.parts.filter((p) => typeof p.value === "string").map((p) => p.id));
        if (req.parts.every((p) => got.has(p.id))) return { outcome };
        return { outcome: { kind: "error", reason: "threw", message: unexpected() }, errorReason: "incomplete" };
      }
      default: return { outcome: { kind: "error", reason: "threw", message: unexpected() } };
    }
  } catch (e) {
    return { outcome: { kind: "error", reason: "threw", message: errorMessage(e) } };
  }
}

/** Schickt jedes Element durch den Pseudonymizer und reicht den Ausgang an `onItem` (siehe Kopf der Datei). Wirft nie.
 *
 *  @example
 *  const r = await pseudonymizeBatch(mailNotes(), {
 *    port: pseudonymizePort(app, settings.pseudonymize),
 *    onItem: async (_path, outcome, item) => { if (outcome.kind === "pseudonymized") await write(item, outcome.result); },
 *    signal: abort.signal,
 *  });
 *  if (r.stopped) notice(`stopped after ${r.pseudonymized} (${r.stopped.reason})`); */
export async function pseudonymizeBatch<T extends PseudonymizeBatchItem>(
  items: Iterable<T> | AsyncIterable<T>,
  opts: PseudonymizeBatchOptions<T>,
): Promise<PseudonymizeBatchResult> {
  const result: PseudonymizeBatchResult = { pseudonymized: 0, plain: 0, skipped: 0, waiting: [], errors: [] };
  const aborted = (): boolean => opts.signal?.aborted === true;
  let pause: MacrotaskPause | null = null;
  const yieldToUi = opts.yieldToUi ?? ((): Promise<void> => (pause ??= createMacrotaskPause()).pause());
  const pacer = createCooperativeYield({ yieldToUi, everyMs: opts.yieldEveryMs ?? 50 });
  let done = 0;
  try {
    for await (const item of items) {
      if (aborted()) { result.stopped = { reason: "aborted", key: item.key }; break; }
      const { outcome, errorReason } = await ask(opts.port, item.req);
      if (aborted()) { result.stopped = { reason: "aborted", key: item.key }; break; }
      if (outcome.kind === "plain" && outcome.reason !== "off" && opts.onPlain !== "continue") {
        result.stopped = { reason: outcome.reason, key: item.key };
        break;
      }

      try {
        const verdict = await opts.onItem(item.key, outcome, item);
        if (outcome.kind === "wait") result.waiting.push({ key: item.key, reason: outcome.reason });
        else if (outcome.kind === "error") result.errors.push({ key: item.key, reason: errorReason ?? outcome.reason });
        else if (verdict === "skipped") result.skipped++;
        else result[outcome.kind]++;
      } catch {
        // Die Meldung bleibt draußen: sie kann Text des Dokuments tragen.
        result.errors.push({ key: item.key, reason: "write-failed" });
      }

      done++;
      try { opts.onProgress?.(done, opts.total); } catch { /* die Anzeige hält den Lauf nicht an */ }
      if (outcome.kind === "wait" && outcome.reason !== "deferred" && outcome.reason !== "cancelled") {
        result.stopped = { reason: outcome.reason, key: item.key };
        break;
      }
      try { await pacer.tick(); } catch { /* ohne Pause geht es weiter */ }
    }
  } catch {
    // Alles in der Schleife ist einzeln gefangen: was hier ankommt, hat die Quelle geworfen.
    result.stopped ??= { reason: "source-failed" };
  } finally {
    (pause as MacrotaskPause | null)?.close();
  }
  return result;
}

/** Der Probelauf vor dem Stapel: dieselbe Quelle, derselbe Port, aber jede Anfrage mit `interactive: false` und ohne Schreib-Rückruf.
 *  `pseudonymized` heißt „ginge jetzt“, `skipped` „nichts zu ersetzen“, `waiting` mit `deferred` „braucht das Prüffenster“; angehalten wird wie im Lauf.
 *  Das Plugin legt dabei keine Platzhalter an: ohne Erlaubnis zu fragen liefert es nur, was die Tabelle schon deckt, sonst `deferred`
 *  (belegt gegen die echte Engine, `tests/pseudonymizer-batch.test.ts`). Für einen eigenen Port gilt das nur, wenn er `interactive: false` ebenso achtet. */
export function previewPseudonymizeBatch<T extends PseudonymizeBatchItem>(
  items: Iterable<T> | AsyncIterable<T>,
  opts: Pick<PseudonymizeBatchOptions<T>, "port" | "signal" | "onProgress" | "total" | "yieldToUi" | "yieldEveryMs">,
): Promise<PseudonymizeBatchResult> {
  return pseudonymizeBatch(items, {
    ...opts,
    port: (req) => opts.port({ ...req, interactive: false }),
    onPlain: "stop",
    onItem: (_key, outcome) => (outcome.kind === "pseudonymized" && outcome.result.applied === 0 ? "skipped" : undefined),
  });
}

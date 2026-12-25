// vendored from obsidian-kit@0.169.0, src/apps/mailstone/core/thread/token.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Die Betreff-Kennung eines Vorgangs (A3/A1, Welle 36): ein vom Nutzer eingestellter regulaerer Ausdruck, dessen
// erster Treffer im Betreff eine Mail einem Vorgang zuordnet, auch wenn die Header (In-Reply-To, References)
// nichts verbinden — etwa `[Ticket#4711]` eines Helpdesks.
//
// Duenner Adapter auf code-kit: Bauen, Risiko-Veto (ReDoS) und Treffersuche (`user-regex`), Zeitprobe (`regex-probe`).
// Hier steht nur, was mailstone entscheidet: woher der Ausdruck kommt, was die Kennung ist (Gruppe 1, sonst der ganze
// Treffer) und wie viel eines Betreffs gelesen wird.
import { compileUserRegex, firstMatch } from "../../../../code-kit/user-regex";
import { probeGrowth } from "../../../../code-kit/regex-probe";
import { fmKeyFor, type MailProfile } from "../mirror/profile";

/** Warum der eingestellte Ausdruck nicht wirkt: `syntax` (kein gueltiger Ausdruck), `risky` (das Risiko-Veto des Kits
 *  lehnt seine Form ab) oder `slow` (die Zeitprobe hat ihn gemessen, er sucht zu lange). Leer ist kein Problem, sondern aus. */
export type TokenPatternProblem = "syntax" | "risky" | "slow";

/** Alles mit einem Betreff: ein Eintrag, eine Kandidatin, eine Notiz. */
export interface Subjected { subject: string }

/** So viele Zeichen am Stueck werden nach der Kennung durchsucht. Den Betreff schreibt der Absender, und die Zeit waechst mit einer hohen
 *  Potenz der Laenge: `(\S+)-(\S+)-(\d+)` und andere uebliche Ausdruecke reissen auf 998 Zeichen (RFC 5322) das Budget der Probe, auf 300 brauchen
 *  sie Millisekunden. Kein Deckel fuer das, was die Probe nicht findet: so ein Ausdruck kann auch auf 300 Zeichen Sekunden suchen. */
const MAX_SUBJECT = 300;
const SPACE = /\s/;
/** So viele Stuecke hoechstens: 998 Zeichen sind sechs bis sieben. Ein laengerer Betreff (gegen den Standard) wird am Anfang und am Ende gelesen. */
const MAX_PARTS = 8;

/** Die Stuecke eines Betreffs, in denen nacheinander gesucht wird: der ganze, bei einem laengeren Fenster von `MAX_SUBJECT` Zeichen, die sich zur Haelfte
 *  ueberlappen; so liegt jede Kennung bis zur halben Fensterlaenge ganz in einem davon. Geschnitten wird an einem Leerraum, sonst wuerde aus `#4711` die
 *  Kennung `47` und die Mail kaeme in einen fremden Vorgang. Der Zeilenumbruch an einer Schnittstelle haelt `^` und `$` davon ab, dort zu treffen. */
function searchedParts(subject: string): string[] {
  if (subject.length <= MAX_SUBJECT) return [subject];
  const last = subject.length - MAX_SUBJECT;
  const starts: number[] = [];
  for (let at = 0; at < last && starts.length < MAX_PARTS - 1; at += MAX_SUBJECT / 2) starts.push(at);
  return [...starts, last].map((from) => {
    let start = from;
    let end = from + MAX_SUBJECT;
    if (start > 0) while (start < end && !SPACE.test(subject.charAt(start - 1))) start++;
    if (end < subject.length) while (end > start && !SPACE.test(subject.charAt(end))) end--;
    return `${start > 0 ? "\n" : ""}${subject.slice(start, end)}${end < subject.length ? "\n" : ""}`;
  });
}

type Compiled = { re: RegExp | null; problem: TokenPatternProblem | null };

/** Das Ergebnis je Ausdruck: gefragt wird je Mail, die Probe eines abgelehnten Ausdrucks dauert bis zu einer Sekunde. */
const compiled = new Map<string, Compiled>();
const MAX_COMPILED = 50;

function compileOf(profile: MailProfile): Compiled {
  const source = profile.threadTokenPattern.trim();
  if (source === "") return { re: null, problem: null };
  const known = compiled.get(source);
  if (known !== undefined) return known;
  const result = judge(source);
  if (compiled.size >= MAX_COMPILED) compiled.clear();
  compiled.set(source, result);
  return result;
}

/** Bauen, Veto, Zeitprobe. Die Probe laeuft auf dem Faden des Fensters: die Befehle und der Sync fragen synchron. Eine Bremse, keine Garantie:
 *  ein Ausdruck, der erst ab einer Mindestlaenge teuer wird (`(?=.{200})(.*)(.*)(.*)(.*)(.*)=`), haelt sie selbst auf. Das Urteil haengt von Geraet und
 *  Last ab und gilt bis zum Neuladen; das darf es, weil eine Ablehnung nur anhaelt und nichts umschreibt (`tokenPatternProblem`). */
function judge(source: string): Compiled {
  const r = compileUserRegex(source);
  // `empty` ist oben ausgeschlossen und `flags` unmoeglich (wir geben keine); beides hiesse „kein gueltiger Ausdruck“.
  if (!r.ok) return { re: null, problem: r.kind === "risky" ? "risky" : "syntax" };
  const probe = probeGrowth({ regex: source, flags: "" }, { now: () => performance.now(), maxLineChars: MAX_SUBJECT + 2 });
  return probe.ok ? { re: r.re, problem: null } : { re: null, problem: "slow" };
}

/** Der Ausdruck aus der Einstellung, oder `null`, wenn die Regel nicht wirkt: leer, ungueltig, vom Veto oder von der Zeitprobe abgelehnt.
 *  Wirft nie. Wer mit dem Ergebnis schreibt oder kopiert, fragt vorher `tokenPatternProblem`: `null` allein sagt nicht, ob die Regel aus oder abgelehnt ist. */
export function tokenRegexOf(profile: MailProfile): RegExp | null {
  return compileOf(profile).re;
}

/** Warum der eingestellte Ausdruck nicht wirkt, oder `null` (auch fuer „leer = aus“). Die Einstellung zeigt den Hinweis. Abgelehnt ist nicht aus:
 *  ohne die Kennung zerfielen die Vorgaenge, die nur sie verbindet. Die Befehle, der Vorgangswert neuer Notizen und „Vorgaengen folgen“ halten deshalb
 *  an, statt nach den Headern allein weiterzumachen. */
export function tokenPatternProblem(profile: MailProfile): TokenPatternProblem | null {
  return compileOf(profile).problem;
}

/** Die Kennung im Betreff: der Inhalt der ersten Gruppe, wenn der Ausdruck eine hat und sie am Treffer beteiligt ist
 *  (`Ticket #(\d+)` gibt `4711`), sonst der ganze erste Treffer. `null` ohne Regel, ohne Treffer oder bei einem leeren
 *  Treffer. Der Ausdruck wird nicht veraendert: ein `g` oder `y` macht das Ergebnis nicht vom vorigen Aufruf abhaengig. */
export function tokenOf(mail: Subjected, re: RegExp | null): string | null {
  if (re === null) return null;
  for (const part of searchedParts(mail.subject)) {
    if (firstMatch(part, re) === null) continue; // ohne Treffer genuegt ein Suchlauf
    const token = firstMatch(part, re, { nonEmpty: true, group: 1 }) ?? firstMatch(part, re, { nonEmpty: true });
    if (token !== null && token !== "") return token;
  }
  return null;
}

/** Der Betreff einer Mail-Notiz aus dem Frontmatter: das Feld `subject`, sonst `title`. */
export function noteSubject(profile: MailProfile, frontmatter: Readonly<Record<string, unknown>>): string {
  for (const name of ["subject", "title"] as const) {
    const key = fmKeyFor(profile, name);
    const v = key === null ? undefined : frontmatter[key];
    if (typeof v === "string" && v !== "") return v;
  }
  return "";
}

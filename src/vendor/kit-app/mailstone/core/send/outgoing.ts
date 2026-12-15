// vendored from obsidian-kit@0.155.0, src/apps/mailstone/core/send/outgoing.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
export interface OutgoingMessage {
  from: string;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string;
  calendar?: { method: "REQUEST" | "CANCEL" | "REPLY"; ics: string };
  attachments?: { name: string; type: string; data: Uint8Array }[];
  inReplyTo?: string;
  references?: string[];
}

export interface Sender {
  address: string;
  name: string;
}

export type OutgoingValidation = { ok: true } | { ok: false; code: "no-recipients" | "invalid-address" };

/** Ohne Format- und unsichtbare Zeichen (Bidi, U+2800, U+3164, U+115F, U+FFA0): sie ließen eine Adresse anders aussehen, als sie ist. */
const ADDR = /^[^\s@<>\p{Cf}\u115F\u1160\u2800\u3164\uFFA0]+@[^\s@<>\p{Cf}\u115F\u1160\u2800\u3164\uFFA0]+\.[^\s@<>\p{Cf}\u115F\u1160\u2800\u3164\uFFA0]+$/u;

/** Grobe, aber strenge Adressgrammatik — dieselbe Regel, die validateOutgoing auf
 *  Empfaenger anwendet. Wird auch von build.ts genutzt, um die Absenderadresse vor dem
 *  Einsetzen in den `From:`-Header zu pruefen (Haertung gegen Header-Injection). */
export function isAddress(s: string): boolean {
  return ADDR.test(s);
}

export function validateOutgoing(msg: OutgoingMessage): OutgoingValidation {
  const all = [...msg.to, ...(msg.cc ?? []), ...(msg.bcc ?? [])];
  if (all.length === 0) return { ok: false, code: "no-recipients" };
  // Ein leerer Betreff ist zulaessig (RFC 5322 verlangt keinen; jedes Mailprogramm sendet ohne) —
  // Entscheidung Johannes 2026-10-13. Unzustellbar macht eine Mail nur eine kaputte Adresse.
  if (all.some((a) => !ADDR.test(a))) return { ok: false, code: "invalid-address" };
  return { ok: true };
}

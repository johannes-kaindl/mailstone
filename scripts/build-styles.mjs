#!/usr/bin/env node
// Erzeugt styles.css aus den vendorten CSS-Konstanten: die eigenen Regeln der App (MAILSTONE_CSS), danach die der Kit-Bausteine, die sie zeichnet. Das Kit injiziert kein CSS.
// Aufruf: `npm run styles` (nach jedem Neu-Vendoring); `tests/wiring.test.ts` vergleicht styles.css damit. Die Konstanten sind reine Literale (Kit-Wächter), deshalb genügt der Text zwischen den Backticks.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCES = [
  ["src/vendor/kit-app/mailstone/styles.ts", "MAILSTONE_CSS"],
  ["src/vendor/kit-obsidian/hub.ts", "HUB_CSS"],
  ["src/vendor/kit-obsidian/segmented-control.ts", "SEGMENTED_CONTROL_CSS"],
  ["src/vendor/kit-obsidian/setting-body-host.ts", "SETTING_BODY_HOST_CSS"],
  ["src/vendor/kit-obsidian/plan-card.ts", "PLAN_CARD_CSS"],
  ["src/vendor/kit-obsidian/field-diff-modal.ts", "FIELD_DIFF_CSS"],
  ["src/vendor/kit-obsidian/status-indicator.ts", "STATUS_INDICATOR_CSS"],
  ["src/vendor/kit-obsidian/settings-overview.ts", "SETTINGS_OVERVIEW_CSS"],
  ["src/vendor/kit-obsidian/consent-modal.ts", "CONSENT_MODAL_CSS"],
  ["src/vendor/kit-obsidian/setting-status.ts", "SETTING_STATUS_CSS"],
  ["src/vendor/kit-obsidian/confirm.ts", "MODAL_TITLE_CSS"],
];

export function buildStyles() {
  const blocks = SOURCES.map(([file, name]) => {
    const m = new RegExp(`export const ${name}(?::\\s*string)? = \`([^\`]*)\``).exec(readFileSync(join(ROOT, file), "utf8"));
    if (!m) throw new Error(`${name} fehlt in ${file}`);
    return `/* ── ${name} (${file}) ── */\n${m[1].trim()}`;
  });
  return `/* Erzeugt von scripts/build-styles.mjs aus den vendorten CSS-Konstanten — nicht hier ändern, die Quelle liegt in obsidian-kit. Nur Theme-Variablen (UI-STANDARD §3). */\n\n${blocks.join("\n\n")}\n`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) writeFileSync(join(ROOT, "styles.css"), buildStyles());

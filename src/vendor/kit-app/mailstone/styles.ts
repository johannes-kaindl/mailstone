// vendored from obsidian-kit@0.171.1, src/apps/mailstone/styles.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Styles der App Mailstone (nur eigene Regeln, die Kit-Bausteine kommen aus ihren eigenen `*_CSS`-Konstanten). Das Plugin erzeugt daraus `styles.css`. Nur Theme-Variablen (UI-STANDARD). */
export const MAILSTONE_CSS = `/* mailstone — nur Theme-Variablen, keine Farben (UI-STANDARD) */

.mailstone-form-errors { color: var(--text-error); margin-top: var(--size-4-2); }

/* Import-Vorschau: die Karte (Kit plan-card) scrollt, die Knöpfe bleiben darunter sichtbar. */
.mailstone-import-body { max-height: 55vh; overflow-y: auto; margin-bottom: var(--size-4-3); }
.mailstone-import-body .okit-plan { margin-bottom: 0; }

/* Konto-Dialog: Ergebniszeilen des Verbindungstests (die Zeilen selbst: Kit status-indicator) */
.mailstone-probe { display: flex; flex-direction: column; gap: var(--size-4-1); }
.mailstone-probe .okit-status { align-items: flex-start; }
.mailstone-probe .okit-status-label { overflow-wrap: anywhere; }

/* Cockpit — Listen-Zeile (vertikale Grammatik, UI-STANDARD §8) */
.mailstone-cockpit-head { display: flex; align-items: center; gap: var(--size-4-2); flex-wrap: wrap; margin-bottom: var(--size-4-3); }
/* Groesse explizit: ein <h3> traegt in Obsidian Editor-Typografie und wirkt in einer schmalen
 * Seitenleiste massiv. Das Referenz-Exemplar (vault-crews/styles.css) setzt sie an jeder
 * Metazeile; tools/ui_adoption_check.py prueft Typografie NICHT (Dach-AGENTS, 2026-09-02). */
.mailstone-cockpit-head h3 { margin: 0; flex: 1 1 auto; min-width: 0; font-size: var(--font-ui-small); }
.mailstone-cockpit-row { display: flex; flex-direction: column; gap: var(--size-4-1); padding: var(--size-4-2) 0; border-bottom: 1px solid var(--background-modifier-border); }
.mailstone-cockpit-row-head { display: flex; align-items: center; gap: var(--size-4-2); }
.mailstone-cockpit-label { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: var(--font-medium); font-size: var(--font-ui-small); }
.mailstone-cockpit-meta { color: var(--text-muted); font-size: var(--font-ui-smaller); display: flex; flex-direction: column; gap: 2px; }
.mailstone-cockpit-error { color: var(--text-error); }
.mailstone-cockpit-counts { color: var(--text-muted); }
.mailstone-cockpit-account-hint { color: var(--text-warning); }
.mailstone-cockpit-empty { color: var(--text-muted); font-size: var(--font-ui-small); display: flex; flex-direction: column; gap: var(--size-4-2); align-items: flex-start; }
.mailstone-cockpit-empty p { margin: 0; }
/* Umgezogene Mails, die auf den Nutzer warten: nur da, solange es welche gibt. */
.mailstone-cockpit-held { display: flex; flex-direction: column; gap: var(--size-4-2); align-items: flex-start; padding: var(--size-4-2) 0; border-bottom: 1px solid var(--background-modifier-border); font-size: var(--font-ui-small); }
.mailstone-cockpit-held p { margin: 0; }
.mailstone-cockpit-held-hint { color: var(--text-muted); font-size: var(--font-ui-smaller); }
/* Mobile: ersetzt die Sync-Knoepfe, die dort keine Socket-Schicht haben (Welle 7). */
.mailstone-cockpit-mobile-hint { color: var(--text-muted); font-size: var(--font-ui-small); margin-bottom: var(--size-4-3); }

/* Status-Indikator: Form UND Farbe UND Klasse UND aria-label (WCAG 1.4.1) */
.mailstone-cockpit-status { display: inline-flex; align-items: center; }
.mailstone-cockpit-status.is-ok { color: var(--text-success); }
.mailstone-cockpit-status.is-error { color: var(--text-error); }
.mailstone-cockpit-status.is-warning { color: var(--text-warning); }
.mailstone-cockpit-status.is-checking { color: var(--text-muted); }
.mailstone-cockpit-status.is-checking svg { animation: mailstone-spin 1s linear infinite; }
@keyframes mailstone-spin { to { transform: rotate(360deg); } }

/* Inbox — Listen-Zeile (UI-STANDARD §8), gleicher Aufbau wie Cockpit */
.mailstone-inbox-head { display: flex; align-items: center; gap: var(--size-4-2); flex-wrap: wrap; }
.mailstone-inbox-head h3 { margin: 0; flex: 1; font-size: var(--font-ui-medium); }
.mailstone-inbox-row { padding: var(--size-4-2) 0; border-bottom: 1px solid var(--background-modifier-border); }
.mailstone-inbox-row.is-unread .mailstone-inbox-subject { font-weight: var(--font-semibold); }
.mailstone-inbox-row-head { display: flex; align-items: center; gap: var(--size-4-1); }
.mailstone-inbox-subject { flex: 1; font-size: var(--font-ui-small); overflow-wrap: anywhere; }
.mailstone-inbox-meta { display: flex; justify-content: space-between; gap: var(--size-4-2);
  color: var(--text-muted); font-size: var(--font-ui-smaller); }
.mailstone-inbox-actions { display: flex; gap: var(--size-4-1); margin-top: var(--size-4-1); }
.mailstone-inbox-empty { text-align: center; color: var(--text-muted); padding: var(--size-4-4) 0; }
.mailstone-inbox-error { display: flex; align-items: center; gap: var(--size-4-1);
  color: var(--text-error); font-size: var(--font-ui-small); }
.mailstone-inbox-badge { color: var(--text-success); display: inline-flex; }

/* Folge-Mails anzeigen (A1) — Listen-Zeile vertikal wie im Posteingang (UI-STANDARD §8), Empty-State mit Praefix-Klasse */
.mailstone-follow-status { display: flex; align-items: center; gap: var(--size-4-2); color: var(--text-muted); }
.mailstone-follow-group { margin-bottom: var(--size-4-3); }
.mailstone-follow-title { margin: 0 0 var(--size-4-1); font-size: var(--font-ui-medium); overflow-wrap: anywhere; }
.mailstone-follow-row { padding: var(--size-4-2) 0; border-bottom: 1px solid var(--background-modifier-border); }
.mailstone-follow-subject { font-size: var(--font-ui-small); overflow-wrap: anywhere; }
.mailstone-follow-meta { display: flex; justify-content: space-between; gap: var(--size-4-2);
  color: var(--text-muted); font-size: var(--font-ui-smaller); }
.mailstone-follow-hint { color: var(--text-muted); font-size: var(--font-ui-smaller); margin: 0 0 var(--size-4-2); }
.mailstone-follow-empty { text-align: center; color: var(--text-muted); padding: var(--size-4-4) 0; }
.mailstone-follow-problem { display: flex; align-items: center; gap: var(--size-4-1);
  color: var(--text-error); font-size: var(--font-ui-small); margin-top: var(--size-4-2); }

/* Status-Indikator: dieselbe Vokabel wie beim Cockpit — Form UND Farbe UND Klasse UND
 * aria-label (WCAG 1.4.1). Der Brief listet fuer diesen Baustein keine Farbregeln; ohne sie
 * bliebe is-error/is-checking optisch wirkungslos, deshalb ergaenzt wie beim Cockpit-Vorbild. */
.mailstone-inbox-status { display: inline-flex; align-items: center; }
.mailstone-inbox-status.is-error { color: var(--text-error); }
.mailstone-inbox-status.is-checking { color: var(--text-muted); }
.mailstone-inbox-status.is-checking svg { animation: mailstone-spin 1s linear infinite; }

/* Zustimmungs-Dialog der Versand-API */
/* Bases-Ansicht Vorgänge (A4): eine Zeile je Vorgang als Knopf, vertikale Grammatik (UI-STANDARD §8) */
.mailstone-threads { padding: 0 var(--size-4-2); }
.mailstone-threads button.mailstone-threads-row { display: flex; flex-direction: column; align-items: flex-start; gap: var(--size-4-1);
  width: 100%; height: auto; padding: var(--size-4-2); text-align: start; white-space: normal; background: transparent; box-shadow: none;
  border-radius: 0; border-bottom: 1px solid var(--background-modifier-border); }
.mailstone-threads button.mailstone-threads-row:hover { background: var(--background-modifier-hover); }
.mailstone-threads button.mailstone-threads-row:focus-visible { box-shadow: 0 0 0 2px var(--background-modifier-border-focus); }
.mailstone-threads-subject { font-size: var(--font-ui-small); font-weight: var(--font-medium); overflow-wrap: anywhere; }
.mailstone-threads-meta { color: var(--text-muted); font-size: var(--font-ui-smaller); }
.mailstone-threads-empty { text-align: center; color: var(--text-muted); padding: var(--size-4-4) 0; }
.mailstone-threads-hint { color: var(--text-muted); font-size: var(--font-ui-smaller); margin-top: var(--size-4-2); }

.mailstone-consent-caller { font-size: var(--font-ui-small); color: var(--text-muted); }
.mailstone-consent-from { display: flex; align-items: center; gap: var(--size-4-2); margin-block: var(--size-4-2); }
.mailstone-consent-body { max-height: 12em; overflow: auto; white-space: pre-wrap; font-size: var(--font-ui-smaller); background: var(--background-secondary); padding: var(--size-4-2); border-radius: var(--radius-s); }
`;

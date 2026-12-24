// vendored from obsidian-kit@0.164.6, src/apps/mailstone/obsidian/send-consent.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import type { App } from "obsidian";
import { askConsent, type ConsentOutcome } from "../../../kit-obsidian/consent-modal";
import type { ApiSendRequest } from "../core/api/types";
import { t } from "../../../code-kit/i18n";
import type { TimeoutTimers } from "../../../code-kit/timeout";

export type { ConsentOutcome };

export interface SendConsentOptions {
  /** Anzeigename des Aufrufers, aufgeloest ueber app.plugins.manifests — faellt auf die
   *  rohe callerId zurueck, wenn kein Plugin dieses Namens installiert ist. */
  callerLabel: string;
  identities: { id: string; label: string }[];
  preselectId: string;
  req: ApiSendRequest;
  /** Frist in Millisekunden; der Wert steht einmal, als `CONSENT_TIMEOUT_MS` im Adapter. */
  timeoutMs: number;
  /** Nur dann gibt es „Senden und immer erlauben“. */
  canRemember: boolean;
  /** Anzahl vergessener Platzhalter in Betreff und Text, die so hinausgehen (A5, Spec 8.7: „nach einem Hinweis im Dialog“). Fehlt es oder ist es 0, steht kein Hinweis da. */
  forgotten?: number;
}

/** Die Frage zum Versand im Auftrag: Texte und Zeilen von hier, Dialog und Frist aus dem Kit. `choiceId` ist die transportId. */
export function askSendConsent(app: App, opts: SendConsentOptions, timers: TimeoutTimers): Promise<ConsentOutcome> {
  const { req } = opts;
  return askConsent(app, {
    title: t("api.consent.title"),
    lines: [
      { text: t("api.consent.caller", opts.callerLabel), cls: "mailstone-consent-caller" },
      { text: t("api.consent.to", "").trimEnd(), values: req.to },
      ...(req.cc?.length ? [{ text: t("api.consent.cc", "").trimEnd(), values: req.cc }] : []),
      { text: t("api.consent.subject", "").trimEnd(), values: [req.subject] },
      ...(opts.forgotten ? [{ text: t("api.consent.forgotten", String(opts.forgotten)), warning: true }] : []),
    ],
    choice: { label: t("api.consent.from"), options: opts.identities, preselectId: opts.preselectId, cls: "mailstone-consent-from" },
    preview: { text: req.body, cls: "mailstone-consent-body" },
    labels: {
      cancel: t("api.consent.cancel"),
      once: t("api.consent.send"),
      ...(opts.canRemember ? { remember: t("api.consent.remember") } : {}),
    },
    timeoutMs: opts.timeoutMs,
  }, timers);
}

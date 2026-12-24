// vendored from obsidian-kit@0.164.6, src/apps/mailstone/obsidian/account-secrets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { accountSecretId as kitSecretId, adoptAccountSecrets as kitAdopt } from "../../../kit-obsidian/account-secrets";
import type { Account, MailstoneSettings } from "../core/settings";
import type { SecretStore } from "../../../code-kit/secrets";

/** Die Schluesselbund-Kennung eines Kontos: fest je Konto UND Vault (Salz), Kit `account-secrets`. */
export function accountSecretId(settings: Pick<MailstoneSettings, "vaultSalt">, accountId: string): string {
  return kitSecretId("mailstone", settings.vaultSalt, accountId);
}

/** Uebernimmt die Eintraege aller Konten unter ihre feste Kennung (Kit `account-secrets`). Das Einstellungs-Objekt bleibt dasselbe (Tab und
 *  Dienste halten die Referenz), nur `accounts` wird ersetzt; laeuft direkt nach dem Laden, wo noch niemand ein einzelnes Konto haelt. */
export function adoptAccountSecrets(settings: MailstoneSettings, secrets: SecretStore): { changed: boolean; conflicts: Account[] } {
  const r = kitAdopt("mailstone", settings.vaultSalt, settings.accounts, secrets);
  settings.accounts = r.accounts;
  return { changed: r.changed, conflicts: r.conflicts };
}

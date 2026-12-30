// vendored from obsidian-kit@0.172.0, src/apps/mailstone/obsidian/account-secrets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { accountSecretId as kitSecretId, accountSecretUses, adoptAccountSecrets as kitAdopt } from "../../../kit-obsidian/account-secrets";
import { secretTarget, type DeviceSecrets, type SecretUse } from "../../../kit-obsidian/device-secrets";
import type { Account, MailstoneSettings } from "../core/settings";

/** Die Schluesselbund-Kennung eines Kontos: fest je Konto UND Vault (Salz), Kit `account-secrets`. */
export function accountSecretId(settings: Pick<MailstoneSettings, "vaultSalt">, account: Pick<Account, "id" | "secretKey">): string {
  return kitSecretId("mailstone", settings.vaultSalt, account.secretKey ?? account.id);
}

/** Wohin das Passwort eines Kontos geht: beide Server und die Anmeldung. */
const targetOf = (a: Account): string => secretTarget(a.imap.host, a.smtp.host, a.username);

/** Vor jedem Speichern an `DeviceSecrets.follow`: ein hier geaenderter Server nimmt das Passwort mit. */
export function secretUses(settings: Pick<MailstoneSettings, "vaultSalt" | "accounts">): SecretUse[] {
  return accountSecretUses("mailstone", settings.vaultSalt, settings.accounts, targetOf);
}

/** Stellt fest, welcher Eintrag je Konto auf diesem Geraet gilt (Kit `account-secrets`). Das Einstellungs-Objekt bleibt dasselbe (Tab und
 *  Dienste halten die Referenz), nur `accounts` wird ersetzt; laeuft direkt nach dem Laden, wo noch niemand ein einzelnes Konto haelt. */
export function adoptAccountSecrets(settings: MailstoneSettings, secrets: DeviceSecrets): { changed: boolean; conflicts: Account[]; moved: Account[] } {
  const { accounts, ...found } = kitAdopt("mailstone", settings.vaultSalt, settings.accounts, secrets, targetOf);
  settings.accounts = accounts;
  return found;
}

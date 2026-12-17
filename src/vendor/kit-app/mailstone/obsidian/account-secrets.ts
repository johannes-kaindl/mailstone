// vendored from obsidian-kit@0.159.2, src/apps/mailstone/obsidian/account-secrets.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
import { adoptLinkedSecret, secretIdWithin } from "../../../kit-obsidian/secret-link";
import type { Account, MailstoneSettings } from "../core/settings";
import type { SecretStore } from "../../../code-kit/secrets";

/** Die Schluesselbund-Kennung eines Kontos: fest je Konto UND Vault (Salz), weil der Schluesselbund am Telefon allen Vaults gemeinsam ist. */
export function accountSecretId(settings: Pick<MailstoneSettings, "vaultSalt">, accountId: string): string {
  return secretIdWithin("mailstone", accountId, settings.vaultSalt);
}

/** Uebernimmt bei jedem Laden den Eintrag jedes Kontos unter seine feste Kennung (`adoptLinkedSecret`: loescht und ueberschreibt nichts).
 *  Aendert die Konten an Ort und Stelle (Tab und Dienste halten die Referenz). `conflicts` sind die Konten, unter deren fester Kennung ein
 *  anderer Wert liegt: die Verknuepfung bleibt, bis neu getippt wird. */
export function adoptAccountSecrets(settings: MailstoneSettings, secrets: SecretStore): { changed: boolean; conflicts: Account[] } {
  const conflicts: Account[] = [];
  let changed = false;
  for (const account of settings.accounts) {
    const r = adoptLinkedSecret(secrets, { linked: account.secretId, fixed: accountSecretId(settings, account.id), previous: account.previousSecretId ?? "" });
    if (r.state === "conflict") conflicts.push(account);
    if (!r.changed) continue;
    account.secretId = r.id;
    if (r.previous === "") delete account.previousSecretId;
    else account.previousSecretId = r.previous;
    changed = true;
  }
  return { changed, conflicts };
}

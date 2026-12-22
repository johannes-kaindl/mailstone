---
paths:
  - "src/vendor/kit-app/mailstone/obsidian/modals/account-modal.ts"
  - "src/vendor/kit-app/mailstone/core/settings.ts"
  - "src/vendor/kit-app/mailstone/obsidian/account-secrets.ts"
---

> Der Code liegt seit Welle 42 in obsidian-kit (`src/apps/mailstone/`, Tests `tests/apps/mailstone/`); die Pfade unten zeigen die vendorte Kopie. Geändert wird im Kit, danach Tag und Neu-Vendoring.

# Kontopasswort: Geheimnis-Zeile mit fester Kennung

Gotchas zum Konten-Modal und zum Schlüsselbund.

Das Konten-Modal nutzt die Geheimnis-Zeile aus dem Kit (`secret-setting`), nicht mehr Obsidians `SecretComponent`. Der Wert steht unter einer festen Kennung je Konto und Vault (`accountSecretId`, `secret-link.ts`, mit Vault-Salz, weil der Schlüsselbund am Telefon allen Vaults gemeinsam ist). `data.json` trägt nur `account.secretId`, nie das Passwort.

**Umstieg von `SecretComponent`** (`adoptAccountSecrets`, bei jedem Laden): der Wert des früher verknüpften Eintrags wird unter die feste Kennung gelegt. Nichts wird gelöscht oder überschrieben; liegt dort ein anderer Wert (`conflict`), bleibt die Verknüpfung, bis neu getippt wird. `previousSecretId` muss beim Tippen weg, sonst holt der nächste Start nach einem geleerten Feld den alten Wert zurück.

**Falle der alten Bauart, falls wieder ein `SecretComponent` auftaucht:** `onChange` liefert die **ID** des gewählten Eintrags, nie dessen Wert. Als Passwort gespeichert, antwortet der Server mit `535`, und die Zeile sieht befüllt aus.

**Ein verwaister Schlüsselbund-Eintrag wird bewusst NICHT aufgeräumt** (entschieden 2026-09-03, M1-Nachlese): `app.secretStorage` gehört allen Plugins, und dieselbe ID kann an einem anderen Konto oder Plugin hängen. Ein verwaister Eintrag kostet nichts, ein fälschlich gelöschter kostet ein Passwort.

# Mailstone

> [🇬🇧 English](https://github.com/johannes-kaindl/mailstone/blob/main/README.md) · 🇩🇪 Deutsch

**Mailstone macht aus einem Mail-Ordner auf deinem Server Notizen in deinem Vault — der Server entscheidet, was zur Notiz wird, und Lesen markiert nie eine Nachricht als gelesen.**

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](https://github.com/johannes-kaindl/mailstone/blob/main/LICENSE) [![Docs: CC BY-SA 4.0](https://img.shields.io/badge/docs-CC%20BY--SA%204.0-lightgrey.svg)](https://github.com/johannes-kaindl/mailstone/blob/main/LICENSE-DOCS) [![Release](https://img.shields.io/github/v/release/johannes-kaindl/mailstone?label=release)](https://github.com/johannes-kaindl/mailstone/releases) ![Platform](https://img.shields.io/badge/platform-Obsidian%201.16.2%2B%20·%20Desktop%20%26%20Mobil%20(lesen)-7c3aed)

> **Hinweis:** Diese Übersetzung folgt der englischen [`README.md`](https://github.com/johannes-kaindl/mailstone/blob/main/README.md). Bei Abweichungen gilt die englische Fassung.

Die Sichtung bleibt dort, wo die Mail ohnehin liegt: Verschiebe eine Nachricht in einen bestimmten IMAP-Ordner — vom Handy, aus dem Webmailer, per Mail-Regel —, und der nächste Sync schreibt sie als Markdown-Notiz in den Vault, mit der ursprünglichen `.eml` daneben. Der Versand läuft über dasselbe Konto per SMTP, und das Plugin verschickt iMIP-Kalendereinladungen im Auftrag des Schwester-Plugins [`calendar-notes`](https://github.com/johannes-kaindl/calendar-notes).

<p align="center"><img src="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/hero-clip.webp" width="800" alt="Der Posteingangs-Tab neben einer geöffneten Mail-Notiz: „Move to vault“ bei der Mail „Shed roof quote“, „Confirm“ im Dialog, die neue Notiz erscheint im Datei-Explorer und wird geöffnet"></p>

<p align="center"><em>Wird eine Nachricht aus dem Posteingangs-Tab in den Vault-Ordner verschoben, entsteht daraus eine Notiz. Aufgenommen gegen einen lokalen Testserver, auf dem Verschieben und Sync 13 ms brauchten; der Clip streckt das auf 0,7 s, ein echter Server braucht länger.</em></p>

## Funktionen

- **Mail als Notiz.** Ein Ordner auf dem Server entscheidet, was zur Notiz wird. Die Message-ID ist die Identität, und die ursprüngliche `.eml` bleibt neben der Notiz liegen und ist aus ihr verlinkt — alles Abgeleitete lässt sich daraus neu aufbauen. Bilder, die eine Mail aus dem Netz lädt, kommen nicht in die Notiz. Jede Notiz bekommt außerdem das Feld `richtung` mit dem Wert `eingehend` oder `ausgehend` (von einer deiner eigenen Adressen gesendet).
- **Ein Panel in der rechten Seitenleiste.** Pro Konto: was der letzte Lauf getan hat, wann der nächste fällig ist, die Zähler, die nicht null sind, der Fehler in Klartext — und ein Knopf zum sofortigen Synchronisieren, für ein Konto oder alle. Der letzte Lauf überlebt einen Neustart.
- **Eine Bases-Ansicht „Vorgänge“.** Eine Zeile je Vorgang mit dem Betreff der ersten Mail, der Zahl der Mails, Datum und Richtung der letzten und ob eine Antwort aussteht, da ist oder du noch nicht geantwortet hast. Die Filter der Base wählen die Vorgänge, gezählt werden alle Mail-Notizen; sie braucht das eingestellte Vorgangsfeld.
- **Ein Posteingangs-Tab.** Die letzten 100 Nachrichten deines Posteingangs, mit einem Häkchen für alles, was schon als Notiz vorliegt. Drei Aktionen je Zeile: *Ins Vault übernehmen* und *Archivieren* (beides serverseitig, beides erst nach einer Rückfrage) und — sobald [TaskNotes](https://github.com/callumalpass/tasknotes) installiert ist — *Aufgabe erstellen*. *Aufgabe erstellen* verschiebt die Mail zuerst auf dem Server in den Vault-Ordner (nach der Rückfrage), wartet auf die Notiz und zeigt erst dann das Aufgaben-Formular samt Vorschau: Die Vorschau gilt der Aufgabe, nicht dem Verschieben.
- **Kommandos auf einer Mail-Notiz.** Neu aufbauen aus dem Original (der `.eml` oder der vom Server geholten Nachricht), Threads neu verknüpfen, einen Anhang herausholen, im externen Mailprogramm antworten, eine TaskNotes-Aufgabe anlegen. Jedes zeigt eine Vorschau, bevor es schreibt.
- **Import ohne Server.** *.eml-Dateien aus einem Vault-Ordner importieren* macht aus `.eml`-Dateien, die du schon hast, Notizen — ganz ohne Konto. Eine Vorschau zeigt vor dem Schreiben, was neu wäre, was aktualisiert oder übersprungen würde (mit Grund); was sich zwischen Vorschau und Bestätigung ändert, wird übersprungen, nie überschrieben. Vorher wird eine Sicherung angelegt, und *Letzten .eml-Import zurücknehmen* nimmt den jüngsten Import zurück: Von ihm angelegte Dateien gehen in den Papierkorb (wie in den Vault-Einstellungen), aktualisierte Notizen bekommen ihren vorherigen Inhalt, und was du seitdem geändert hast, bleibt, wie es ist. Bleibt eine Notiz (von dir bearbeitet, verschoben oder gelöscht), bleiben auch ihre `.eml`-Kopie und Anhänge. Dasselbe gilt für einen Anhang oder eine `.eml`-Kopie, die irgendeine bleibende Notiz noch einbettet oder verlinkt (Verweise, die Obsidian kennt) oder die ein Canvas zeigt, und für alle, solange Obsidian noch nicht jede Notiz erfasst hat; die Rückfrage nennt sie. Der eigene Ordner einer importierten Mail kommt mit in den Papierkorb, sobald er leer ist; andere leere Ordner, die der Import angelegt hat, bleiben. Eine danach verschobene Notiz wird nicht zurückgenommen. Die Sicherungen der letzten 10 Importe bleiben immer; ältere werden ausgedünnt. Seit dem Import geschriebene Notizen werden zusätzlich nach dem Dateinamen durchsucht, sodass auch ein Verweis die Datei hält, den Obsidian noch nicht erfasst hat (oder ein HTML-`<img>`). Zwei `.eml`-Dateien derselben Mail ergeben eine Notiz; die zweite steht unter Übersprungen. Die Vorschau nennt Notizen, nicht die mitgeschriebenen `.eml`-Kopien und Anhänge; bei eingeschaltetem *Pseudonymisieren* schreibt der Pseudonymizer seine Platzhalter-Tabelle schon beim Erstellen der Vorschau fort, auch wenn du abbrichst.
- **Versand.** SMTP über dasselbe Konto, einschließlich iMIP-Einladungen für `calendar-notes`, die ohne Rückfrage von Mailstone hinausgehen. Auch andere Plugins können über Mailstone senden: Es fragt vor jeder Mail, bis du für das Plugin *Senden und immer erlauben* wählst. Die Liste der erlaubten Plugins schützt vor Versehen, sie ist keine Authentifizierung: Obsidian sagt einem Plugin nicht, wer es aufruft, jedes installierte Plugin kann also die Kennung eines erlaubten nennen. Einen Eintrag kannst du in den Einstellungen widerrufen.
- **Lesen markiert nie etwas als gelesen.** Auflisten, Vorschau und Sync nutzen `EXAMINE` und `BODY.PEEK`; beim Verschieben reisen die Flags mit. Ein anderes Werkzeug, das auf „ungelesen“ reagiert, wird nicht gestört.
- **Mobil: lesen, was schon synchronisiert ist.** Synchronisierte Notizen sind auf Mobilgeräten gewöhnliche Markdown-Notizen. Sync, Versand und Posteingangs-Tab brauchen eine Netzwerkschicht, die mobiles Obsidian nicht bietet, und bleiben dort aus.

## Voraussetzungen

- **Obsidian 1.16.2 oder neuer.** Alles am Desktop; mobil nur das Lesen von Notizen, die ein Desktop schon synchronisiert hat.
- **Ein IMAP/SMTP-Konto**, das du mit einem App-Passwort erreichst. Anbieter, die OAuth verlangen (Gmail mit 2FA, Microsoft 365), werden nicht unterstützt — es gibt keinen OAuth-Ablauf.
- **Ein Ordner auf dem Mailserver**, der als Allowlist dient (Standardname `Vault`), und ein zweiter für das Archiv. Was du in den Allowlist-Ordner legst, wird zur Notiz; sonst macht der Sync nichts auf dem Server zur Notiz.
- **TLS ist nicht optional.** Die Zertifikatsprüfung lässt sich nicht abschalten, und Klartext-Anmeldung ohne TLS wird verweigert.
- Am Desktop liest Mailstone die ersten Bytes von `.eml`-Dateien in deinem Vault über Nodes Dateisystem, um sie ihrer Notiz zuzuordnen; darüber schreibt es nichts außerhalb des Vaults.

## Installation

### Community Plugins

Einstellungen → Community-Plugins → Durchsuchen → „Mailstone“ → Installieren, dann aktivieren. Updates kommen wie bei jedem Community-Plugin. Die zwei folgenden Wege sind Alternativen.

### AnySource Sideloader

Der [AnySource Sideloader](https://github.com/johannes-kaindl/anysource-sideloader) installiert und aktualisiert Plugins von jeder Git-Forge. Diesen Katalog einmal abonnieren:

```
https://git.jkaindl.de/jkaindl/obsidian-catalog/raw/branch/main/catalog.json
```

Mailstone erscheint dann in der Plugin-Liste des Sideloaders und wird wie jedes andere Plugin aktualisiert, jeder Download mit Prüfsumme verifiziert.

### Manuell

`main.js`, `manifest.json` und `styles.css` aus dem [letzten Release](https://github.com/johannes-kaindl/mailstone/releases/latest) nach `<vault>/.obsidian/plugins/mailstone/` legen, dann das Plugin unter Einstellungen → Community-Plugins aktivieren. Updates müssen dann von Hand wiederholt werden.

### BRAT (Beta)

`johannes-kaindl/mailstone` in [BRAT](https://github.com/TfTHacker/obsidian42-brat) eintragen.

### Aus dem Quelltext

```bash
git clone https://git.jkaindl.de/jkaindl/mailstone
cd mailstone && npm install && npm run build
# main.js manifest.json styles.css → <vault>/.obsidian/plugins/mailstone/
```

Der Code des Plugins liegt in der gemeinsamen Bibliothek obsidian-kit (App `mailstone`) und wird nach `src/vendor/` vendort; seine Unit- und Integrationstests laufen dort. `npm run gate` fährt Lint, Typprüfungen, die Verdrahtungstests, die Reinheitsprüfung und den Build. `npm run smoke:e2e -- --port <n>` ist eine reine Maintainer-Prüfung gegen ein laufendes Obsidian mit installiertem TaskNotes und bewusst nicht Teil von `gate`.

## Verwendung

1. **Konto einrichten.** Einstellungen → Mailstone → *Konto hinzufügen*: IMAP- und SMTP-Host, Port und TLS-Modus, Benutzername, ein App-spezifisches Passwort, mindestens eine Identität und die Ordnernamen, wie dein IMAP-Server sie anzeigt. *Verbindung testen* prüft beides: IMAP (Anmeldung, die eingestellten Ordner finden, Mails im Posteingang zählen, nur lesend) und SMTP (Host, TLS und Anmeldung, es wird nichts gesendet), jedes mit eigener Ergebniszeile. Jeder Schritt hat eine eigene Frist von 15 Sekunden, eine Gesamtfrist gibt es nicht. Der Test braucht die Desktop-App; am Telefon sagt der Dialog das, statt den Knopf anzubieten.

<img src="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/account.png" width="600" alt="Der Konto-Dialog: IMAP- und SMTP-Host, Port und TLS-Modus, Benutzername und ein in Obsidians Secret-Storage gespeichertes Passwort.">

2. **Auf dem Server entscheiden, welche Mail wichtig ist.** In den Allowlist-Ordner verschieben. Der nächste Sync — alle paar Minuten oder *Jetzt synchronisieren* in der Seitenleiste — schreibt eine Notiz nach `Mail/<Jahr>/` und die `.eml` nach `Mail/<Jahr>/_eml/`. Ordner, die du unterhalb des Allowlist-Ordners anlegst, zählen mit: ihre Mails werden zu Notizen unter `Mail/<Ordner>/<Jahr>/`, und eine zwischen diesen Ordnern verschobene Mail nimmt ihre Notiz mit (eine Notiz, die du selbst verschoben hast, bleibt, wo sie liegt).

<img src="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/hero.png" width="820" alt="Das Mailstone-Seitenpanel neben einer importierten Mail-Notiz: zwei Konten mit letztem und nächstem Lauf und dem Zähler „3 new“, je ein Knopf „Synchronise now“, dazu der Ordnerbaum mit den Mail-Notizen im Datei-Explorer.">

<img src="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/mail-note.png" width="600" alt="Eine Mail-Notiz: Frontmatter mit Absender, Empfängern, Datum und Message-ID, in_reply_to und references als Wikilinks auf die frühere Mail, darunter der Nachrichtentext.">

3. **Oder im Posteingangs-Tab arbeiten.** Seitenleiste über das Ribbon-Symbol oder den Befehl *Mailstone: Seitenleiste öffnen* öffnen, zu **Posteingang** wechseln und bei allem Aufhebenswerten *Ins Vault übernehmen* nutzen. Die Nachricht wandert auf dem Server in den Allowlist-Ordner, und der folgende Sync schreibt die Notiz.
4. **Auf einer Mail-Notiz** bietet die Befehlspalette *Mail-Notiz aus dem Original neu aufbauen*, *Mail-Threads neu verknüpfen*, *Vorgänge neu berechnen*, *Felder im Vorgang angleichen*, *Diesem Vorgang nicht mehr folgen*, *Diesem Vorgang wieder folgen*, *Anhang aus einer Mail-Notiz herausholen*, *Auf eine Mail im externen Mailprogramm antworten* und *TaskNotes-Aufgabe anlegen*. Es erscheinen nur die, die zur geöffneten Notiz passen; *Mail-Threads neu verknüpfen* und *Vorgänge neu berechnen* wirken auf alle Mail-Notizen und stehen immer bereit; *Gespeicherte .eml-Dateien verlinken* (alle Mail-Notizen, sichtbar solange *Pseudonymisieren* auf *Aus* steht) ergänzt an Notizen ohne Link die Eigenschaft `mail_eml`; *Gespeicherte .eml-Dateien entfernen* wirkt ebenfalls auf alle und steht bereit, sobald keine Originale behalten werden (*Vorgänge neu berechnen* und *Gespeicherte .eml-Dateien entfernen* auch als Knopf unter ihrer Einstellung). Jedes zeigt vor dem Schreiben, was es ändern würde:

<img src="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/relink-preview.png" width="820" alt="Der Dialog „Review before writing“ des Kommandos Mail-Threads neu verknüpfen: Eine Notiz bekommt einen Wikilink in in_reply_to, dargestellt als Vorher und Nachher, mit Cancel und Apply.">

### Konfiguration

<a href="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/settings.png"><img src="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/thumbs/settings.png" width="380" alt="Der obere Teil der Mailstone-Einstellungen: Hilfe, die Übersicht mit den sechs Bereichen (Vorgänge und Markierungen, Datenschutz, Ablage, Darstellung, Verbindung, Erweitert), dann die Vorgangsfelder, Zusatzfelder für neue Notizen, Stern, beantwortet und Schlagwörter und der Schalter Pseudonymisieren."></a><br><sub>Auf die Vorschau klicken für das Bild in voller Größe</sub>

Einstellungen → Mailstone. Pro Konto (*Konto hinzufügen* / *Bearbeiten*):

| Einstellung | Wirkung | Standard |
|---|---|---|
| IMAP / SMTP: Host, Port, TLS | `Implizit` (meist 993/465) oder `STARTTLS` (143/587) | — |
| Benutzername, Passwort | Das Passwort kommt mit *OK* in Obsidians Secret-Storage, nie in `data.json` oder in den Vault. Beim Entfernen eines Kontos wird der von Mailstone angelegte Eintrag gelöscht; ein früher verknüpfter Eintrag `mailstone-<id>` bleibt samt Passwort im Schlüsselbund, weil ein anderer Vault ihn noch nutzen kann. Jedes Gerät hat seine eigenen Passwörter: Gib sie je Gerät einmal ein. Meldet ein Hinweis, dass zwei Konten dieselbe Kennung hatten, aktualisiere Mailstone zuerst auf allen Geräten und gib dann auf jedem beide Passwörter neu ein. Änderst du auf einem Gerät den Server eines Kontos, gib das neue Passwort auf den anderen ein, bevor sie sich verbinden: Dort gilt weiter das gespeicherte | — |
| Identitäten | Adressen, von denen du senden darfst; eine ist der Standard | — |
| Ordner: Posteingang | Der Ordner, den der Posteingangs-Tab auflistet | `INBOX` |
| Ordner: Allowlist | Der Ordner, der entscheidet, was zur Notiz wird | `Vault` |
| Ordner: Archiv | Wohin *Archivieren* eine Nachricht verschiebt | `Archive` |
| Ordner: Gesendet | Wo eine Kopie des Gesendeten abgelegt wird; leer schaltet die Kopie ab | `Sent` |
| Synchronisation aktiv / Sync-Intervall (Minuten) | Automatischer Sync pro Konto | an / 5 |
| Unterordner mitspiegeln | Ordner unterhalb des Allowlist-Ordners werden zu gleichnamigen Ordnern unterhalb des Zielordners (Namen nach den Dateinamen-Regeln, oder durch das Plugin *Filename Sanitizer*, falls installiert). Posteingang, Gesendet und Archiv werden so nie gespiegelt. Aus, solange pseudonymisiert wird | **an** |
| Vorgängen folgen (kopiert Mails auf dem Server) | **Schreibt auf deinem Mailserver.** Jeder Sync-Lauf kopiert Mails der letzten 60 Tage, die zu einem Vorgang gehören, den du schon im Vault hast (`In-Reply-To`, `References` oder die Kennung im Betreff, Posteingang und Gesendet), in den Allowlist-Ordner, höchstens 50 je Lauf, sodass sie im selben Lauf zu Notizen werden. Das Original bleibt, wo es ist, nichts wird als gelesen markiert oder gelöscht. Nur Desktop; ein beendeter Vorgang wird ausgelassen. Kopiert nichts, solange das *Folgen-Feld* leer ist oder nicht taugt (ein Hinweis unter dem Schalter sagt es) oder der Ausdruck unter *Vorgangs-Kennung im Betreff* abgelehnt ist. Siehe *So funktioniert es* | **aus** |

Globale Einstellungen:

| Einstellung | Wirkung | Standard |
|---|---|---|
| Notiz-Ordner | Wo Mail-Notizen entstehen, je Jahr ein Unterordner | `Mail` |
| Unterordner je Jahr | Schaltet die Jahres-Unterordner ab | an |
| Original als .eml speichern | Legt das Original neben jede neue Notiz und verlinkt es in der Eigenschaft `mail_eml`. Aus: keine zweite Kopie der personenbezogenen Daten im Vault; *Neu aufbauen* und *Anhang extrahieren* holen das Original dann per Message-ID vom Server (nur Desktop, nur lesend), und *Gespeicherte .eml-Dateien entfernen* legt die vorhandenen in den Papierkorb und nimmt ihre Links aus den Notizen. Mails ohne Message-ID behalten ihre `.eml` | an |
| Pseudonymisieren | Aus, Wenn verfügbar oder Verlangt: neue Mails (und der Import sowie *Neu aufbauen*) gehen durch das Plugin `pseudonymizer`, bevor eine Notiz geschrieben wird. Bei allem außer Aus **wird keine `.eml` gespeichert** (ein Original ist Klartext), egal was *Original als .eml speichern* sagt. Siehe *Pseudonymisierung (optional)* | Aus |
| Anhänge im Anhangordner speichern | Legt die echten Anhänge (keine Inline-Bilder) jeder neuen Mail in den Ordner aus Obsidians Einstellung *Dateien und Links → Standardordner für neue Anhänge* (auch neben die Mail-Notiz oder in einen Unterordner dort) und verlinkt sie in der Notiz, oberhalb des Mailtextes, für neue Notizen aus dem Sync und aus *.eml-Dateien aus einem Vault-Ordner importieren*. Liegt dort schon eine Datei mit demselben Inhalt, wird sie verlinkt statt kopiert. Manche angehängte Markdown-Dateien werden mit dem Zusatz `.txt` am Namen gespeichert. Inline-Bilder bleiben der `.eml` vorbehalten. Bei eingeschaltetem *Pseudonymisieren* werden keine Anhänge gespeichert (ein Anhang ist Klartext) | aus |
| Ordner je Mail mit Anhängen | Nur mit *Anhänge im Anhangordner speichern*: eine neue Mail mit Anhängen bekommt einen eigenen, gleichnamigen Ordner mit Notiz, Anhängen und unter `_eml` dem Original. Bestehende Notizen bleiben, wo sie sind. Wechselt die Mail auf dem Server den Ordner, zieht ihr Ordner mit, und der alte kommt in den Papierkorb, wenn nichts mehr darin liegt; nach dem Wiederausschalten gilt das weiter für einen Ordner, in dem das Original seiner Mail liegt (`_eml/<Name>.eml`). Ein Ordner ohne Original bleibt, wo er ist, weil Mailstone ihn nicht von einem Ordner unterscheiden kann, den du selbst angelegt hast. Verweist eine andere Notiz auf eine umziehende Mail, siehe [Funktionsweise](#funktionsweise) | aus |
| Stern, beantwortet und Schlagwörter übernehmen | Schreibt `mail_flagged`, `mail_answered` und `mail_keywords` in die Mail-Notizen und zieht sie bei jedem Abgleich nach. Nur lesend: Markierungen auf dem Server werden nie geändert. Ein Feld entsteht erst, wenn es etwas zu sagen hat. Ob ein Server Schlagwörter dauerhaft hält, bestimmt der Server. Mit Pseudonymisierung bleiben die Schlagwörter weg | **aus** |
| Namen der Schlagwörter | Je Zeile `keyword = Name`; ein leerer Name blendet das Schlagwort aus | `$label1` bis `$label5` wie in Thunderbird |
| Vorgangsfeld | Frontmatter-Feld, das jede Mail-Notiz mit der frühesten Mail ihres Vorgangs verknüpft, die erste Mail mit sich selbst. Wird beim Anlegen gefüllt; *Vorgänge neu berechnen* trägt es in bestehenden Notizen nach. Leer schaltet Vorgänge aus | leer |
| Vorgangs-Kennung im Betreff | Regulärer Ausdruck für eine Kennung im Betreff, etwa eine Ticketnummer. Mails mit derselben Kennung gehören zu einem Vorgang, und *Folge-Mails anzeigen* und *Vorgängen folgen* finden Mails mit ihr, auch wenn ihre Header sie nicht verbinden. Hat der Ausdruck eine Gruppe, ist deren Inhalt die Kennung (`Ticket #(\d+)` ergibt die Nummer). Ein ungültiger Ausdruck oder einer, der bei manchen Betreffs sehr lange laufen könnte, wird abgelehnt, und ein Hinweis unter der Zeile nennt den Grund und einen Weg, ihn umzuschreiben. Bis dahin wird nichts geschrieben oder kopiert, was die Kennung braucht: Vorgänge werden nicht neu berechnet, *Vorgängen folgen* kopiert nichts, und eine neue Mail ohne bekannte Mail in ihren Headern bekommt keinen Vorgang. Leer: nur Header | `\[Ticket#\d+\]` |
| Folgen-Feld | Frontmatter-Feld an der ersten Mail eines Vorgangs. `false` heißt dort: diesem Vorgang nicht mehr folgen. *Diesem Vorgang nicht mehr folgen* und *Diesem Vorgang wieder folgen* setzen und entfernen es. Ein beendeter Vorgang fehlt in *Folge-Mails anzeigen* und wird von *Vorgängen folgen* nicht kopiert. Leer schaltet diese beiden Befehle aus | `mail_follow` |
| Im Vorgang weitergegebene Felder | Liste von Frontmatter-Feldern (etwa `projekt`), die eine neue Notiz beim Anlegen unverändert von der vorigen Mail ihres Vorgangs übernimmt. *Felder im Vorgang angleichen* überträgt die Werte der ersten Mail auf den ganzen Vorgang. Leer gibt nichts weiter | leer |
| Dateinamen-Vorlage | Platzhalter `{date}`, `{time}`, `{slug}`, `{year}` | `{date}-{time}-{slug}` |
| Zusatzfelder für neue Mail-Notizen | Felder, die beim ersten Anlegen einmalig ins Frontmatter geschrieben werden, etwa `status: open`; das Feld `type` ist die Kategorie der Notiz | `type: mail` |
| Plugins mit Sendeerlaubnis | Plugins, die ohne Rückfrage über Mailstone senden; Widerruf fragt wieder | keine |
| Statusleiste | Zeigt den Sync-Stand in der Statusleiste (Desktop); ausschalten, wenn die Leiste zu breit wird | an |
| Seitenleiste beim Start öffnen | Öffnet das Seitenleisten-Panel beim Start von Obsidian | aus |
| Aufbau der Einstellungen | Wie die Einstellungsseite gegliedert ist: *Menü mit Sprungmarken* (oben eine Übersicht, ein Klick springt zum Bereich), *Unterseiten* oder *Alles auf einer Seite* | Menü mit Sprungmarken |
| Debug-Protokoll | Schreibt den IMAP-/SMTP-Dialog in die Entwicklerkonsole, Passwörter maskiert. Eine Änderung wirkt nach einem Neustart von Obsidian | aus |

Die Oberfläche folgt der Sprache von Obsidian: Deutsch, wenn Obsidian auf Deutsch steht, sonst Englisch.

## Pseudonymisierung (optional)

Mailstone kann jede neue Mail vor dem Schreiben der Notiz an ein eigenes Plugin, `pseudonymizer`, übergeben, damit Namen, Adressen und ähnliche Angaben in Betreff, Absender, Empfängern, Anhangsnamen und Text zu Platzhaltern werden. Die Einstellung *Pseudonymisieren* hat drei Stellungen: *Aus* (Vorgabe; Mailstone nutzt das Plugin nicht), *Wenn verfügbar* (pseudonymisieren, solange das Plugin bereit ist; fehlt es, ist es nicht eingerichtet oder gesperrt, werden Mails als Klartext geschrieben) und *Verlangt* (ohne bereites Plugin wird keine neue Mail geschrieben; sie wartet auf dem Server, und der nächste Sync-Lauf holt sie wieder). Solange die Einstellung nicht *Aus* ist, wird keine `.eml` gespeichert, denn ein Original ist Klartext. `pseudonymizer` ist ein eigenes Plugin, das du über die Community-Plugins in Obsidian installierst (*Einstellungen → Community-Plugins → Durchsuchen*, Suche nach *pseudonymizer*); bei *Verlangt* wird keine neue Mail geschrieben, bis es installiert, aktiviert und eingerichtet ist. Das Pseudonymisieren beim Abgleich ist bisher nur gegen eine Attrappe geprüft, nicht gegen das echte Plugin.

**Wartende Mails.** Eine Mail, die noch nicht geschrieben werden kann (das Plugin fehlt, ist gesperrt oder nicht eingerichtet bei *Verlangt*, oder es will die Mail erst von dir prüfen lassen), bleibt auf dem Server. Die Kontozeile im Seitenpanel zeigt dafür „N warten“, ebenso die Meldung eines manuellen Syncs. Der Befehl *Wartende Mails prüfen* (nur sichtbar, solange die Einstellung nicht *Aus* ist) fährt einen Sync über alle Konten, und der Pseudonymizer darf für diese Mails sein Prüffenster öffnen; der Hintergrund-Sync und der normale Sync-Befehl tun das nie.

**Notizen, die du schon hast.** Die Einstellung wirkt nur auf Mails, die danach geschrieben werden. *Bestehende Mail-Notizen pseudonymisieren* (sichtbar, solange die Einstellung nicht *Aus* ist) geht alle Mail-Notizen durch: Der Befehl nimmt je Notiz das Original (die `.eml` neben der Notiz oder, nur am Desktop, die Mail vom Server), schickt es durch den Pseudonymizer und baut den Nachrichtenabschnitt und die Mail-Felder neu. Vor dem Schreiben zählt eine Vorschau, was sich ändern würde, was erst deine Prüfung braucht und was warum übersprungen wird (Nachrichtenabschnitt von Hand geändert, Marken fehlen, Frontmatter nicht lesbar, kein Original, Server nicht erreichbar). Notizen, die eine Prüfung brauchen, bleiben unverändert; Mailstone bietet die Prüfung direkt nach dem Lauf an, und *Wartende Mails prüfen* nimmt sie mit, bis Obsidian neu startet. Gespeicherte `.eml`-Dateien bleiben und enthalten weiter den Klartext; *Gespeicherte .eml-Dateien entfernen* legt sie in den Papierkorb. Aus jeder mit Platzhaltern neu aufgebauten Notiz fällt der Link `mail_eml`. Dateinamen, Anhänge und dein eigener Text außerhalb des Nachrichtenabschnitts ändern sich nicht. Von jeder geänderten Notiz bleibt eine Klartext-Fassung im Plugin-Ordner, damit *Letzte nachträgliche Pseudonymisierung zurücknehmen* die seither unveränderten Notizen wiederherstellen kann. Der Befehl *Klartext-Sicherungen der Pseudonymisierung löschen* entfernt diese Kopien nach einer Rückfrage; diese Läufe lassen sich danach nicht mehr zurücknehmen.

**Senden und Antworten.** Platzhalter werden in den Klartext zurückgewandelt, bevor etwas Mailstone verlässt: in Empfängern, Betreff und Text einer Nachricht über die Plugin-API, den calendar-notes-Transport oder die Testmail und im Absender und Betreff von *Auf eine Mail im externen Mailprogramm antworten*. Bei der Plugin-API geschieht das vor dem Bestätigungsfenster, damit es zeigt, was wirklich hinausgeht. Lässt sich ein Platzhalter nicht auflösen, wird nichts gesendet und kein Fenster geöffnet; ein Platzhalter eines vergessenen Eintrags in einem Empfängerfeld ist ein Fehler, in Betreff oder Text geht er als Platzhalter hinaus (das Fenster sagt es).

**Grenzen.** Zwei Stellen tragen bewusst Klartext: der Inhalt herausgezogener Anhänge (mit ihren Originalnamen) und die Kopie einer gesendeten Nachricht, die Mailstone im Ordner *Gesendet* auf dem Server ablegt, weil das ist, was hinausging, und ein Postfach kein Vault ist. Kennungen bleiben unverändert, weil Mailstone eine Mail an ihnen erkennt: `mail_id`, `in_reply_to` und `references` (Message-IDs, die oft eine Domain oder Adresse enthalten; `in_reply_to` bleibt eine rohe ID, solange die Mail, auf die es zeigt, keine Notiz hat), `mail_source` und das Datum. *Folge-Mails anzeigen* listet Betreff und Absender so, wie sie auf dem Server stehen. Der ICS-Teil einer Termineinladung über den calendar-notes-Transport und die Textanhänge einer Nachricht werden nicht zurückgewandelt: trägt einer von ihnen (oder der Name eines Anhangs) noch einen Platzhalter, sendet Mailstone nichts und meldet, wie viele Platzhalter es fand.

## Befehlszeile

Mailstone ergänzt Befehle im Kommandozeilen-Interface von Obsidian (es muss in den allgemeinen Einstellungen von Obsidian eingeschaltet sein). Sie laufen als `obsidian <befehl>`, arbeiten gegen die laufende Desktop-App und antworten auf Englisch. `inbox-list`, `follow-ups` und `sync` sprechen wie die Knöpfe in der App mit deinem Mailserver. Kein Befehl versendet eine Mail oder gibt ein Passwort aus.

Ein Plugin-Befehl in einem Vault, der nicht der Standard-Vault ist, wird nur mit `vault=<Name>` an **erster** Stelle erreicht; ohne das antwortet das Interface `Error: Command … not found`. Der Exit-Code des Interface ist auch bei Fehlern 0; `obsidian-shell run` macht aus einem gescheiterten Aufruf den Exit-Code 20. Für Skripte `format=json` anhängen und `ok` in der Antwort lesen.

| Befehl | Parameter | Wirkung |
|---|---|---|
| `mailstone:status` | | Nennt die Befehle sowie Zahlen und Schalter: Konten, Mail-Notizen, letzter erfolgreicher Lauf, ob Mailstone senden könnte, welche Plugins ohne Rückfrage senden dürfen. Kein Host, Benutzername, keine Adresse, keine Kontobezeichnung |
| `mailstone:relink` | `all`; `limit=`; `dry-run` | Vorschau von *Mail-Threads neu verknüpfen* über alle Mail-Notizen |
| `mailstone:link-eml` | `all`; `limit=`; `dry-run` | Vorschau von *Gespeicherte .eml-Dateien verlinken* |
| `mailstone:remove-eml` | `all`; `limit=`; `dry-run` | Vorschau von *Gespeicherte .eml-Dateien entfernen*; abgelehnt, solange Originale behalten werden |
| `mailstone:stop-following` | genau eines von `path=`, `file=`; `limit=`; `dry-run` | Vorschau von *Diesem Vorgang nicht mehr folgen* für den Vorgang einer Mail-Notiz |
| `mailstone:resume-following` | genau eines von `path=`, `file=`; `limit=`; `dry-run` | Vorschau von *Diesem Vorgang wieder folgen* für den Vorgang einer Mail-Notiz |
| `mailstone:recompute-threads` | `all`; `limit=`; `dry-run` | Vorschau von *Vorgänge neu berechnen* über alle Mail-Notizen; ohne Vorgangsfeld abgelehnt |
| `mailstone:align-thread-fields` | genau eines von `path=`, `file=`; `limit=`; `dry-run` | Vorschau von *Felder im Vorgang angleichen* für den Vorgang einer Mail-Notiz; abgelehnt, solange kein Feld weitergegeben wird |
| `mailstone:revoke-sender` | `id=<plugin-id>`; `dry-run` | Nimmt einem Plugin die Erlaubnis, ohne Rückfrage zu senden, wie *Widerrufen* in den Einstellungen. Eine Erlaubnis lässt sich hier nicht erteilen |
| `mailstone:inbox-list` | `account=`; `limit=` (höchstens 100) | Listet den Posteingang. Gibt nach 240 s auf |
| `mailstone:follow-ups` | `limit=` | Listet Folge-Mails deiner Vorgänge. Gibt nach 240 s auf |
| `mailstone:sync` | `all` oder `account=`; `dry-run` | Startet einen Abgleich und kehrt zurück; mit *Vorgängen folgen* kopiert er Mails auf dem Server, wie der Befehl in der App. `status` zeigt den Stand |
| `mailstone:sync-cancel` | | Bricht einen über die Befehlszeile gestarteten Lauf ab |
| `mailstone:reply-external` | `path=` oder `file=` | Zeigt, was eine Antwort enthielte; öffnet nichts |
| `mailstone:create-task` | `path=` oder `file=`; `title=`; `due=` | Zeigt, was die TaskNotes-Aufgabe enthielte; legt nichts an |

**Die Notiz-Befehle zeigen nur die Vorschau.** In der App zeigt jeder vor dem Schreiben, was er ändern würde, deshalb bleibt das Anwenden dort: mit `dry-run` ist die Vorschau eine normale Antwort, ohne ihn ist die Antwort der Fehler `needs-review` mit derselben Vorschau. Pfade und geänderte Werte nennen deine Mails, darum enden beide Listen bei `limit=` (Standard 20, höchstens 1000; die Liste der Änderungen ist eine Stichprobe von höchstens 30). `data.total` zählt alle.

```text
$ obsidian mailstone:relink all dry-run
(dry run, nothing written) Preview for the whole vault, nothing written: Relink threads: 2 note(s) get new wikilinks
change: Mail/2026/second.md
change: Mail/2026/reply.md
Mail/2026/second.md: root@example.invalid -> [[Mail/2026/root]]
Mail/2026/reply.md: root@example.invalid -> [[Mail/2026/root]]
```

Die Markierung von *Diesem Vorgang nicht mehr folgen* kommt an die erste Mail des Vorgangs, das kann eine andere Notiz sein als die genannte (Antworten auf die tragenden Felder gekürzt):

```text
$ obsidian mailstone:stop-following path=Mail/2026/reply.md dry-run format=json
{"ok":true,"effect":"none","dry_run":true,"planned":{"effect":"changed","paths":["Mail/2026/root.md"]},"data":{"target":"Mail/2026/reply.md","total":1, …}, …}
```

`revoke-sender` schreibt nur die Einstellungen des Plugins, keine Datei im Vault; `trusted_plugin_ids` im Status nennt die Plugins:

```text
$ obsidian mailstone:revoke-sender id=calendar-notes format=json
{"ok":true,"effect":"changed","paths":[],"state_only":true,"data":{"id":"calendar-notes","trusted_plugins_left":1}, …}
```

Import, Anhänge, Konten und Versand gibt es nicht über die Befehlszeile.

## Dokumentation

- [Dokumentations-Index](https://github.com/johannes-kaindl/mailstone/blob/main/docs/README.md) (englisch)
- [Erste Schritte](https://github.com/johannes-kaindl/mailstone/blob/main/docs/getting-started.md) (englisch) — von der Installation bis zur ersten Mail-Notiz
- [Fehlerbehebung](https://github.com/johannes-kaindl/mailstone/blob/main/docs/how-to/troubleshooting.md) (englisch) — die Fehlermeldungen, ihre Ursachen und was zu tun ist

## Funktionsweise

**Der Server entscheidet, nicht das Plugin.** Ein Ordner auf dem Mailserver ist die Allowlist. Der Sync liest ihn, und jede Nachricht darin wird zur Notiz — keine Regel-Engine, keine Filter im Plugin.

**Die Message-ID ist die Identität.** Sie überlebt erneutes Herunterladen, Ordnerwechsel und umbenannte Dateien. Die `.eml` neben jeder Notiz ist die Treuefläche: Frontmatter, gerenderter Text und Anhänge lassen sich daraus neu aufbauen, eine Formatänderung kostet also nie Daten.

**Zieht eine Mail auf dem Server um, zieht ihre Notiz mit.** Mit *Unterordner mitspiegeln* verschiebt der nächste Abgleich die Notiz, ihre `.eml` und ihre Anhänge in den passenden Ordner. Er berichtigt auch die Links in der Notiz und in den Vorgangsfeldern der anderen Mails. Verweist eine deiner eigenen Notizen mit dem Ordnerpfad auf die Mail, muss auch dieser Link berichtigt werden, ebenso ein relativer Link (`../`) in der Mail-Notiz. Ist in Obsidian *Interne Links automatisch aktualisieren* (*Dateien und Links*) eingeschaltet, geschieht das von selbst. Ist es ausgeschaltet, würde Obsidian dich in einem Dialog fragen, deshalb lässt der Abgleich diese Mail liegen. Die Seitenleiste zeigt, wie viele warten, und *Jetzt verschieben* (oder der Befehl *Auf dem Server umgezogene Mails verschieben*) zieht sie nacheinander um, während du antwortest. Die Mail zieht bei jeder Antwort um; du entscheidest nur, ob die Links in deinen eigenen Notizen folgen. Kurze Links wie `[[Betreff]]` treffen weiter, ihretwegen wartet keine Mail. Eine Datei, die sich nicht verschieben ließ, etwa weil ein anderes Programm sie offen hatte, folgt mit einem späteren Abgleich; bis dahin zeigt die Notiz auf ihren alten Ort. In einem Fall bleibt sie liegen: Die Notiz bekam im neuen Ordner eine Nummer an den Namen und verlinkt die Datei nicht.

**Ändere keine Notiz, solange dieser Dialog offen ist.** Obsidian merkt sich beim Fragen die Stelle, an der der Link stand, und schreibt den neuen Link genau dorthin. Ändert sich eine verweisende Notiz in der Zwischenzeit, etwa weil ein anderes Gerät abgleicht, überschreibt der neue Link dort anderen Text. Mailstone selbst ändert keine Notiz, solange der Dialog offen ist.

**Die `.eml` ist optional.** Wer keine zweite Kopie der Nachricht (samt den personenbezogenen Daten darin) im Vault will, schaltet *Original als .eml speichern* aus. Notizen entstehen wie bisher; braucht *Neu aufbauen* oder *Anhang extrahieren* dann das Original, holt Mailstone es per Message-ID vom Server, nur lesend und ohne etwas als gelesen zu markieren, und sucht im Ordner der Notiz, dann im Allowlist- und im Archivordner. Das geht nur am Desktop und nur, solange die Nachricht noch auf dem Server liegt; sonst nennt der Befehl die durchsuchten Ordner. *Gespeicherte .eml-Dateien entfernen* legt die vorhandenen in den Papierkorb (nach einer Vorschau); an einer Notiz ändert sich nur, dass der Link `mail_eml` wegfällt.

**Der Link auf das Original.** Eine neue Notiz trägt `mail_eml`, einen Wikilink auf die `.eml` daneben, so lässt sich das Original aus der Notiz öffnen. Für ältere Notizen: *Gespeicherte .eml-Dateien verlinken* (Notizen von Mails ohne Message-ID werden dabei nicht erfasst).

**Vorgänge sind Links, keine Ordner.** Ist ein *Vorgangsfeld* gesetzt (etwa `vorgang`), bekommt jede neue Notiz einen Link auf die früheste Mail ihres Vorgangs, gefunden über `In-Reply-To`, `References` und, wenn beides nichts findet, eine Kennung im Betreff (Einstellung *Vorgangs-Kennung im Betreff*, Vorgabe `\[Ticket#\d+\]`; Mails mit derselben Kennung gehören zu einem Vorgang, auch wenn ihre Header sie nicht verbinden). Bei einer neuen Notiz gehen die Header vor: sie übernimmt den Wert der Mail, auf die sie antwortet; beim Sync wird also nichts neu gruppiert. *Vorgänge neu berechnen* gruppiert den ganzen Vault neu, wenn du es willst (nach einer Vorschau, und es ändert nur dieses eine Feld), und dort verbinden Header und Kennung gleichermaßen: trägt eine Antwort die Kennung eines anderen Vorgangs, werden die beiden zu einem. Weil der Wert ein gewöhnlicher Link ist, kann eine Base danach gruppieren.

**Felder können mit dem Vorgang wandern.** Trage unter *Im Vorgang weitergegebene Felder* Frontmatter-Felder ein (etwa `projekt`), und eine neue Notiz übernimmt sie von der vorigen Mail ihres Vorgangs: der Mail, auf die sie antwortet, sonst der zuletzt in `References` genannten, die in deinem Vault liegt, sonst der jüngsten früheren Mail mit derselben Kennung im Betreff. Die vorige Mail darf im selben Lauf eintreffen; dann gilt deren Wert. Die Werte werden unverändert kopiert, eine Liste von Links bleibt also eine Liste von Links und `true` bleibt `true`; weitergegeben werden nur Text, Zahlen, wahr/falsch und Listen von Text, und ein Feld, das Mailstone selbst verwaltet (etwa `subject`), das *Vorgangsfeld* und das *Folgen-Feld* werden mit einem Hinweis unter der Liste abgelehnt. Das passiert nur beim Anlegen; *Felder im Vorgang angleichen* schreibt die Werte der ersten Mail danach in alle Notizen des Vorgangs (nach einer Vorschau, nur Frontmatter, ein fehlendes Feld wird angelegt, ein Feld, das die erste Mail nicht hat, wird nie gelöscht).

**Folge-Mails.** *Folge-Mails anzeigen* (Desktop, Befehlspalette) liest den Posteingang und den Ordner „Gesendet“ jedes Kontos, nur lesend (`EXAMINE`, `BODY.PEEK`, kein `\Seen`), und listet, nach Vorgang gruppiert, die Mails der letzten 60 Tage, die über `In-Reply-To`, `References` oder die Kennung im Betreff zu einem Vorgang in deinem Vault gehören, aber noch keine Notiz haben. Es zeigt nur, was da ist, und schreibt nichts. *Diesem Vorgang nicht mehr folgen* und *Diesem Vorgang wieder folgen* markieren die erste Mail eines Vorgangs mit `false` im *Folgen-Feld* (nach einer Vorschau, nur Frontmatter); ein beendeter Vorgang fehlt in dieser Liste und beim Kopieren unten.

**Vorgängen folgen schreibt auf deinem Mailserver (Opt-in, standardmäßig aus).** Ist *Vorgängen folgen* für ein Konto eingeschaltet, findet jeder Sync-Lauf zuerst diese Folge-Mails und **kopiert** sie dann (`UID COPY`) aus dem Posteingang oder aus „Gesendet“ in den Allowlist-Ordner auf dem Server, höchstens 50 je Lauf, die ältesten zuerst. Der normale Sync danach macht aus den Kopien im selben Lauf Notizen. Warum eine Kopie: Der Allowlist-Ordner bleibt die eine Wahrheit darüber, was zur Notiz wird, und die Mail bleibt dort sichtbar, wo sie war. Was du vor dem Einschalten wissen solltest: Der Allowlist-Ordner wächst um diese Kopien (die Mails liegen doppelt auf dem Server und zählen für dein Kontingent); eine Kopie behält die Flags des Originals, eine ungelesene Mail ist im Allowlist-Ordner also auch ungelesen, und alles andere, was diesen Ordner beobachtet (ein anderes Werkzeug, eine Mailregel), sieht die Kopien als neue Post; verschiebst du eine Kopie aus dem Ordner, wird ihre Notiz wie gewohnt abgelöst. Eine Mail wird nie zweimal kopiert (Mailstone sucht vorher im Allowlist-Ordner nach ihrer Message-ID), und eine Mail ohne brauchbare Message-ID wird gar nicht kopiert. Mailstone liest wie bisher mit `EXAMINE` und `BODY.PEEK` und öffnet die schreibende Verbindung nur, wenn es etwas zu kopieren gibt; es markiert nie etwas als gelesen, verschiebt oder löscht nichts. Gescheiterte Kopien (Kontingent, Rechte, ein Ordner, den es nicht gibt) zählen im Lauf als Fehler und halten ihn nicht an. Auch bei leerem oder unbrauchbarem *Folgen-Feld* wird nichts kopiert: ohne es könnte Mailstone nicht erkennen, welche Vorgänge du beendet hast, deshalb entfällt der Schritt, und der Sync selbst läuft wie gewohnt. Schaltest du es aus, wird nichts mehr kopiert; schon gemachte Kopien bleiben.

**Notizen werden zusammengeführt, nicht überschrieben.** Dein eigener Text steht außerhalb einer markierten Zone (`%% mailstone:begin %%` … `%% mailstone:end %%`) und wird vor jedem Schreiben per Hash verglichen. Hast du den verwalteten Abschnitt von Hand bearbeitet, wird das Schreiben verweigert, statt es still anzuwenden. Der Sync löscht nie eine Notiz (nur *Letzten .eml-Import zurücknehmen* legt die Notizen, die dieser Import angelegt hat, in den Papierkorb): Eine Nachricht, die den Ordner verlässt, wird als `detached` markiert, und beim Zurücklegen wird sie wieder verbunden. Solange eine Notiz in einen anderen Ordner umzieht, trägt sie das Feld `mail_moving` mit ihrem Pfad dort; ist alles angekommen, verschwindet es. Bleibt es stehen, fehlt am neuen Ort noch eine Datei, weil ein anderes Programm sie offen hat oder Obsidian unterwegs beendet wurde. Der nächste Abgleich bringt den Umzug zu Ende, solange *Unterordner mitspiegeln* an ist und *Pseudonymisieren* auf Aus steht. Hilft das nicht, schließ das Programm, das die Datei benutzt, und gleiche noch einmal ab. Gibt es das Konto in Mailstone nicht mehr, lösch das Feld selbst.

**Zwei Arten von IMAP-Sitzung, vom Compiler erzwungen.** Der Lesepfad kann weder `SELECT` noch `UID MOVE` noch `UID COPY` aufrufen; das liegt auf einer getrennten Sitzung, die nur die Posteingangs-Aktionen und der optionale Schritt *Vorgängen folgen* nutzen. Deshalb ist „Lesen markiert nie als gelesen“ eine Eigenschaft des Typsystems und keine Regel, an die jemand denken muss. Architektur und Konventionen stehen in [`AGENTS.md`](https://github.com/johannes-kaindl/mailstone/blob/main/AGENTS.md).

## Mitwirken

Issues und Pull Requests auf [GitHub](https://github.com/johannes-kaindl/mailstone/issues); das kanonische Repository liegt auf [git.jkaindl.de](https://git.jkaindl.de/jkaindl/mailstone). Testgetrieben (`npm test`, volle Prüfung mit `npm run gate`); größere Features laufen über Brainstorm → Spec → Plan → TDD. Siehe [`AGENTS.md`](https://github.com/johannes-kaindl/mailstone/blob/main/AGENTS.md).

## Lizenz

- **Code:** AGPL-3.0-or-later ([`LICENSE`](https://github.com/johannes-kaindl/mailstone/blob/main/LICENSE); Dual-License-Option in [`LICENSING.md`](https://github.com/johannes-kaindl/mailstone/blob/main/LICENSING.md)).
- **Doku/Text:** CC BY-SA 4.0 ([`LICENSE-DOCS`](https://github.com/johannes-kaindl/mailstone/blob/main/LICENSE-DOCS)).

Copyright © 2026 Johannes Kaindl.

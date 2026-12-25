# Mailstone

> 🇬🇧 English · [🇩🇪 Deutsch](https://github.com/johannes-kaindl/mailstone/blob/main/README.de.md)

**Mailstone turns a mail folder on your server into notes in your vault — the server decides what becomes a note, and reading never marks a message as read.**

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue.svg)](https://github.com/johannes-kaindl/mailstone/blob/main/LICENSE) [![Docs: CC BY-SA 4.0](https://img.shields.io/badge/docs-CC%20BY--SA%204.0-lightgrey.svg)](https://github.com/johannes-kaindl/mailstone/blob/main/LICENSE-DOCS) [![Release](https://img.shields.io/github/v/release/johannes-kaindl/mailstone?label=release)](https://github.com/johannes-kaindl/mailstone/releases) ![Platform](https://img.shields.io/badge/platform-Obsidian%201.16.2%2B%20·%20desktop%20%26%20mobile%20(read)-7c3aed)

Triage stays where your mail already lives: move a message into one designated IMAP folder — from your phone, from webmail, from a mail rule — and the next sync writes it into the vault as a Markdown note, with the original `.eml` beside it and linked from the note. Sending uses the same account over SMTP, and the plugin delivers iMIP calendar invitations on behalf of the sister plugin [`calendar-notes`](https://github.com/johannes-kaindl/calendar-notes).

<p align="center"><img src="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/hero-clip.webp" width="800" alt="The inbox tab beside an open mail note: Move to vault on the mail “Shed roof quote”, Confirm in the dialog, the new note appears in the file explorer and is opened"></p>

<p align="center"><em>Moving a message from the inbox tab to the vault folder turns it into a note. Recorded against a local test server, where the move and sync took 13 ms; the clip stretches this to 0.7 s, and a real server takes longer.</em></p>

## Features

- **Mail as notes.** A server-side folder decides what becomes a note. The Message-ID is the identity, and the original `.eml` stays next to the note, so everything derived from it can be rebuilt. Images that a mail loads from the web are not put into the note. Each note also gets the property `richtung` with the value `eingehend` (incoming) or `ausgehend` (sent by one of your own addresses).
- **A panel in the right sidebar.** Per account: what the last run did, when the next one is due, the counters that are not zero, the error in plain words — and a button to synchronise now, for one account or all of them. The last run survives a restart.
- **A Bases view “Mail threads”.** One row per thread with the subject of its first mail, the number of mails, date and direction of the latest one, and whether you are waiting for a reply, have received one, or have not answered yet. The base’s filters pick the threads, the counts cover all mail notes, and it needs the thread field setting.
- **An inbox tab.** The last 100 messages of your inbox, with a tick for everything that is already a note. Three actions per row: *Move to vault* and *Archive* (both server-side, both after a confirmation) and — once [TaskNotes](https://github.com/callumalpass/tasknotes) is installed — *Create task*. *Create task* moves the message into the vault folder on the server first (after the confirmation), waits for the note and only then shows the task form and its preview: the preview covers the task, not the move.
- **Commands on a mail note.** Re-render from the original (the `.eml`, or the message fetched from the server), relink threads, extract an attachment, reply in your external mail client, create a TaskNotes task. Each shows a preview before it writes.
- **Import without a server.** *Import .eml files from a vault folder* turns `.eml` files you already have into notes — no account needed. A preview lists what would be new, updated or skipped (with the reason) before anything is written; whatever changes between the preview and your confirmation is skipped, not overwritten. A safety copy is taken first, and *Undo last .eml import* takes the newest import back: files it created go to the trash (as your vault settings say), notes it updated get their previous content, and anything you changed since stays as it is. If a note stays (you edited, moved or deleted it), its `.eml` copy and attachments stay too. The same holds for an attachment or `.eml` copy that any remaining note still embeds or links (links Obsidian knows) or that a canvas shows, and for all of them while Obsidian has not indexed every note yet; the confirmation lists them. The folder an imported mail got for itself goes to the trash too once it is empty; other empty folders the import created remain. A note you moved afterwards is not taken back. The safety copies of the last 10 imports are always kept; older ones are thinned out. Notes written since the import are also searched for the file name, so a link Obsidian has not indexed yet (or an HTML `<img>`) keeps the file. Two `.eml` files of the same mail become one note; the second is listed as skipped. The preview lists notes, not the `.eml` copies and attachments written with them; with *Pseudonymize* on, the pseudonymizer already updates its placeholder table while the preview is built, even if you cancel.
- **Sending.** SMTP through the same account, including iMIP invitations for `calendar-notes`, which go out without a question from Mailstone. Other plugins can send through Mailstone too: it asks before every mail until you choose *Send and always allow* for that plugin. The list of allowed plugins guards against accidents, it is not authentication: Obsidian does not tell a plugin who is calling, so any installed plugin can use the id of an allowed one. You can revoke an entry in the settings.
- **Reading never marks anything as read.** Listing, previewing and syncing use `EXAMINE` and `BODY.PEEK`; moving a message carries its flags along. Another tool that keys off "unread" is not disturbed.
- **Mobile: read what is already synced.** Synchronised notes are ordinary Markdown notes on mobile. Sync, sending and the inbox tab need a network layer mobile Obsidian does not provide and stay off there.

## Requirements

- **Obsidian 1.16.2 or newer.** Desktop for everything; mobile only reads notes that a desktop already synchronised.
- **An IMAP/SMTP account** you can reach with an app password. Providers that require OAuth (Gmail with 2FA, Microsoft 365) are not supported — there is no OAuth flow.
- **A folder on the mail server** that acts as the allowlist (default name `Vault`), and a second one for the archive. Anything you file in the allowlist folder becomes a note; the sync turns nothing else on the server into notes.
- **TLS is not optional.** Certificate checking cannot be turned off, and plaintext authentication without TLS is refused.
- On desktop, Mailstone reads the first bytes of `.eml` files inside your vault with Node's file system to check which note they belong to; it writes nothing outside the vault through it.

## Install

### Community Plugins

Settings → Community plugins → Browse → "Mailstone" → Install, then enable it. Updates arrive like for any Community plugin. The two ways below are alternatives.

### AnySource Sideloader

[AnySource Sideloader](https://github.com/johannes-kaindl/anysource-sideloader) installs and updates plugins from any git forge. Subscribe to this catalog once:

```
https://git.jkaindl.de/jkaindl/obsidian-catalog/raw/branch/main/catalog.json
```

Mailstone then appears in the sideloader's plugin list and updates like any other plugin, every download checksum-verified.

### Manual

Download `main.js`, `manifest.json` and `styles.css` from the [latest release](https://github.com/johannes-kaindl/mailstone/releases/latest) into `<vault>/.obsidian/plugins/mailstone/`, then enable the plugin in Settings → Community plugins. Updates then have to be repeated by hand.

### BRAT (beta)

Add `johannes-kaindl/mailstone` in [BRAT](https://github.com/TfTHacker/obsidian42-brat).

### From source

```bash
git clone https://git.jkaindl.de/jkaindl/mailstone
cd mailstone && npm install && npm run build
# main.js manifest.json styles.css → <vault>/.obsidian/plugins/mailstone/
```

The plugin’s code lives in the shared library obsidian-kit (app `mailstone`) and is vendored under `src/vendor/`; its unit and integration tests run there. `npm run gate` runs lint, type checks, the wiring tests, the purity check and the build. `npm run smoke:e2e -- --port <n>` is a maintainer-only check against a running Obsidian with TaskNotes installed; it is deliberately not part of `gate`.

## Usage

1. **Set up an account.** Settings → Mailstone → *Add account*: IMAP and SMTP host, port and TLS mode, username, an app-specific password, at least one identity, and the folder names as your IMAP server shows them. *Test connection* checks both: IMAP (sign in, find the configured folders, count the mails in the inbox, read-only) and SMTP (host, TLS and login, nothing is sent), each with its own result line. Each step has its own 15-second limit, there is no overall one. The test needs the desktop app; on a phone the dialog says so instead of offering the button.

<img src="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/account.png" width="600" alt="The account dialog: IMAP and SMTP host, port and TLS mode, username and a password stored in Obsidian's secret storage.">

2. **Decide on the server which mail matters.** Move it into your allowlist folder. The next sync — every few minutes, or *Synchronise now* in the sidebar — writes a note under `Mail/<year>/` and the `.eml` under `Mail/<year>/_eml/`. Folders you create below the allowlist folder count too: their mails become notes under `Mail/<folder>/<year>/`, and a mail you move between these folders takes its note along (a note you moved yourself stays where you put it).

<img src="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/hero.png" width="820" alt="The Mailstone sidebar panel next to an imported mail note: two accounts with last run, next run and a “3 new” counter, a Synchronise now button each, and the mail folder tree in the file explorer.">

<img src="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/mail-note.png" width="600" alt="A mail note: front matter with sender, recipients, date and Message-ID, in_reply_to and references as wikilinks to the earlier mail, and the message text below.">

3. **Or work from the inbox tab.** Open the sidebar with the ribbon icon or the command *Mailstone: Open sidebar*, switch to **Inbox**, and use *Move to vault* on anything worth keeping. The message moves into the allowlist folder on the server, and the following sync writes the note.
4. **On a mail note**, the command palette offers *Re-render mail note from its original*, *Relink mail threads*, *Recompute threads*, *Align fields in thread*, *Stop following this thread*, *Follow this thread again*, *Extract an attachment from a mail note*, *Reply to a mail in the external mail client* and *Create a TaskNotes task*. Only the ones that apply to the open note appear; *Relink mail threads* and *Recompute threads* work on all mail notes and are always offered; *Link stored .eml files* (all mail notes, offered while *Pseudonymize* is off) adds the `mail_eml` link to notes that have none; *Remove stored .eml files* works on all mail notes too and is offered while originals are not being kept (*Recompute threads* and *Remove stored .eml files* also as a button below their setting). Each one shows what it would change before it writes:

<img src="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/relink-preview.png" width="820" alt="The “Review before writing” dialog of the Relink mail threads command: one note gets a wikilink in in_reply_to, shown as Before and After, with Cancel and Apply.">

### Configuration

<a href="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/settings.png"><img src="https://raw.githubusercontent.com/johannes-kaindl/mailstone/main/docs/images/thumbs/settings.png" width="380" alt="The upper part of the Mailstone settings: Help, the overview with the six areas (Threads and marks, Privacy, Storage, Appearance, Connection, Advanced), then the thread fields, extra fields for new notes, star, replied and keywords, and the Pseudonymize switch."></a><br><sub>Click the preview for the full-size image</sub>

Settings → Mailstone. Per account (*Add account* / *Edit*):

| Setting | What it does | Default |
|---|---|---|
| IMAP / SMTP: Host, Port, TLS | `Implicit` (usually 993/465) or `STARTTLS` (143/587) | — |
| Username, Password | The password goes into Obsidian's secret storage when you confirm the dialog with *OK*, never into `data.json` or the vault. Removing an account deletes the entry Mailstone created for it; an entry named `mailstone-<id>` that an earlier version linked stays in the keychain with its password, because another vault may still use it. Each device keeps its own passwords: enter them once per device. If a note tells you that two accounts shared one ID, update Mailstone on all devices first, then enter both passwords again on each. If you change the server of an account on one device, enter the new password on the others before they connect: they still use the one stored there | — |
| Identities | Addresses you may send from; one is the default | — |
| Folders: Inbox | The folder the inbox tab lists | `INBOX` |
| Folders: Allowlist | The folder that decides what becomes a note | `Vault` |
| Folders: Archive | Where *Archive* moves a message | `Archive` |
| Folders: Sent | Where a sent copy is filed; empty turns the copy off | `Sent` |
| Sync enabled / Sync interval (minutes) | Automatic sync per account | on / 5 |
| Mirror subfolders | Folders below the allowlist folder become folders of the same name below the target folder (names cleaned by the file name rules, or by the *Filename Sanitizer* plugin if installed). Inbox, sent and archive are never mirrored this way. Off while pseudonymisation is on | **on** |
| Follow threads (copies mails on the server) | **Writes on your mail server.** Each sync run copies mails of the last 60 days that belong to a thread you already have in your vault (`In-Reply-To`, `References` or the subject token, inbox and sent folder) into the allowlist folder, at most 50 per run, so they become notes in the same run. The original stays where it is, and nothing is marked as read or deleted. Desktop only; a stopped thread is left out. Copies nothing while the *Follow field* is empty or unusable (a note under the switch says so), or while the expression under *Thread token in the subject* is refused. See *How it works* | **off** |

Global settings:

| Setting | What it does | Default |
|---|---|---|
| Notes folder | Where mail notes are created, in a subfolder per year | `Mail` |
| Subfolder per year | Turns the year subfolders off | on |
| Save original as .eml | Writes the original next to each new note and links it in the note's `mail_eml` property. Off: no second copy of the personal data in the vault; *Re-render* and *Extract an attachment* then fetch the original from the server by Message-ID (desktop only, read-only), and *Remove stored .eml files* trashes the ones you already have and takes their links out of the notes. Mails without a Message-ID keep their `.eml` | on |
| Pseudonymize | Off, If available or Required: new mails (and the import and *Re-render*) go through the plugin `pseudonymizer` before a note is written. With anything but Off, **no `.eml` is stored** (an original is plain text), whatever *Save original as .eml* says. See *Pseudonymization (optional)* | Off |
| Save attachments in the attachment folder | Puts the real attachments (not inline images) of each new mail into the folder from Obsidian's setting *Files and links → Default location for new attachments* (also next to the mail note or in a subfolder there) and links them in the note, above the mail text, for new notes from the sync and from *Import .eml files from a vault folder*. A file with the same content that is already there is linked, not copied. Some attached Markdown files are saved with `.txt` added to their name. Inline images stay in the `.eml` only. With *Pseudonymize* on, no attachments are saved (an attachment is plain text) | off |
| One folder per mail with attachments | Only with *Save attachments*: a new mail with attachments gets its own folder of the same name, holding the note, its attachments and, under `_eml`, the original. Existing notes stay where they are. When the mail moves to another server folder, its folder moves along, and the old one goes to the trash if nothing is left in it; after switching this off again, that still applies to a folder that holds the original of its mail (`_eml/<name>.eml`). A folder without one stays where it is, because Mailstone cannot tell it from a folder you made yourself. If another note links to a mail that moves, see [How it works](#how-it-works) | off |
| Take over star, replied and keywords | Writes `mail_flagged`, `mail_answered` and `mail_keywords` into mail notes and updates them on every sync. Read only: flags on the server are never changed. A field appears only once there is something to say. Whether a server keeps keywords permanently is up to the server. With pseudonymisation on, keywords are left out | **off** |
| Names for keywords | One `keyword = name` per line; an empty name hides the keyword | Thunderbird’s names for `$label1` to `$label5` |
| Thread field | Front matter field that links every mail note to the earliest mail of its thread, the first mail to itself. Filled in when a note is created; *Recompute threads* fills it in for existing notes. Empty switches threads off | empty |
| Thread token in the subject | Regular expression for a token in the subject, such as a ticket number. Mails with the same token belong to one thread, and *Show follow-up mails* and *Follow threads* find mails with it, even when their headers do not link them. With a group in the expression its content is the token (`Ticket #(\d+)` gives the number). An invalid expression, or one that could run very long on some subjects, is refused, and a note under the row says why and how to rewrite it. Until you do, nothing that needs the token is written or copied: threads are not recomputed, *Follow threads* copies nothing, and a new mail without a known mail in its headers gets no thread. Empty: headers only | `\[Ticket#\d+\]` |
| Follow field | Front matter field on the first mail of a thread. `false` there means: stop following this thread. *Stop following this thread* and *Follow this thread again* set and remove it. A stopped thread is left out of *Show follow-up mails* and is not copied by *Follow threads*. Empty switches these two commands off | `mail_follow` |
| Fields passed on in a thread | A list of front matter fields (for example `projekt`) that a new note copies unchanged from the previous mail of its thread when it is created. *Align fields in thread* copies the first mail's values into the whole thread. Empty passes nothing on | empty |
| Filename template | Placeholders `{date}`, `{time}`, `{slug}`, `{year}` | `{date}-{time}-{slug}` |
| Extra fields for new mail notes | Fields written once into a note's front matter when it is first created, for example `status: open`; the field `type` is the note's category | `type: mail` |
| Plugins allowed to send | Plugins that send through Mailstone without asking; revoke one to be asked again | none |
| Status bar | Shows the sync state in the status bar (desktop); turn it off if the bar gets too wide | on |
| Open sidebar on startup | Opens the sidebar panel when Obsidian starts | off |
| Settings layout | How the settings page is arranged: *Jump menu* (an overview at the top, a click jumps to the area), *Subpages* or *Single page* | Jump menu |
| Debug log | Writes the IMAP/SMTP dialogue to the developer console, passwords masked. A change takes effect after Obsidian is restarted | off |

The interface follows Obsidian's language: German if Obsidian is set to German, otherwise English.

## Pseudonymization (optional)

Mailstone can hand every new mail to a separate plugin, `pseudonymizer`, before the note is written, so that names, addresses and similar details in the subject, sender, recipients, attachment names and text become placeholders. The setting *Pseudonymize* has three positions: *Off* (the default; Mailstone does not use the plugin), *If available* (pseudonymize while the plugin is ready; if it is missing, not set up or locked, mails are written as plain text) and *Required* (without a ready plugin no new mail is written; it waits on the server and the next sync run fetches it again). While the setting is not *Off*, no `.eml` is stored, because an original is plain text. `pseudonymizer` is a separate plugin that you install from the community plugins in Obsidian (*Settings → Community plugins → Browse*, search for *pseudonymizer*); with *Required*, no new mail is written until it is installed, enabled and set up. Pseudonymizing during a sync has so far only been tested against a stand-in, not against the real plugin.

**Waiting mails.** A mail that cannot be written yet (the plugin is missing, locked or not set up with *Required*, or it wants you to review the mail first) stays on the server. The account line in the sidebar panel shows "N waiting" for it, and so does the notice of a manual sync. The command *Check waiting mails* (listed only while the setting is not *Off*) runs a sync over all accounts, and the pseudonymizer may open its review window for these mails; the background sync and the normal sync command never do.

**Notes you already have.** The setting only affects mails written from then on. *Pseudonymize existing mail notes* (listed while the setting is not *Off*) goes over all mail notes: it takes each original (the `.eml` next to the note, or the message fetched from the server, desktop only), runs it through the pseudonymizer and rebuilds the message section and the mail fields. Before anything is written a preview counts what would change, what needs your review first, and what is skipped and why (message section edited by hand, markers missing, front matter not readable, no original, server not reachable). Notes that need review stay unchanged; Mailstone offers to check them right after the run, and *Check waiting mails* picks them up until Obsidian is restarted. Stored `.eml` files stay and still contain the plain text; *Remove stored .eml files* moves them to the trash. The `mail_eml` link is removed from every note that is rebuilt with placeholders. File names, attachments and your own text outside the message section are not changed. A plain-text copy of every changed note is kept in the plugin folder, so *Undo last retroactive pseudonymization* can restore the notes you have not changed since. The command *Delete plain-text backups of the pseudonymization* removes these copies after asking; those runs can then no longer be undone.

**Sending and replying.** Placeholders are turned back into the original text before anything leaves Mailstone: in the recipients, the subject and the text of a message sent through the plugin API, the calendar-notes transport or the test mail, and in the sender and subject of *Reply to a mail in the external mail client*. For the plugin API this happens before the confirmation dialog, so the dialog shows what is really sent. If a placeholder cannot be resolved, nothing is sent and no dialog opens; a placeholder of a forgotten entry in a recipient field is an error, and in subject or text it is sent as the placeholder (the dialog says so).

**Limits.** Two places hold plain text on purpose: the content of attachments you extract (with their original names), and the copy of a sent message that Mailstone files in the *Sent* folder on the server, because that is what went out and a mailbox is not a vault. Identifiers stay as they are, because Mailstone needs them to recognise a mail: `mail_id`, `in_reply_to` and `references` (Message-IDs, which often contain a domain or an address; `in_reply_to` stays a raw ID as long as the mail it points to has no note), `mail_source` and the date. *Show follow-up mails* lists subject and sender as they are on the server. The ICS part of a calendar invitation sent through the calendar-notes transport and the text attachments of a message are not converted back: if one of them (or the name of an attachment) still contains a placeholder, Mailstone sends nothing and reports how many placeholders it found.

## Command line

Mailstone adds commands to Obsidian's command line interface (it has to be switched on in Obsidian's general settings). They run as `obsidian <command>`, work against the running desktop app and answer in English. `inbox-list`, `follow-ups` and `sync` contact your mail server like the buttons in the app. No command sends a mail or prints a password.

A plugin command in a vault that is not the default vault is reached only with `vault=<Name>` as the **first** argument; without it the interface answers `Error: Command … not found`. The exit code of the interface is 0 even for errors; `obsidian-shell run` turns a failed call into exit code 20. Add `format=json` for scripts and read `ok` in the answer.

| Command | Parameters | What it does |
|---|---|---|
| `mailstone:status` | | Lists the commands and counts and switches: accounts, mail notes, last successful sync, whether Mailstone could send, which plugins may send without asking. No host, user name, address or account label |
| `mailstone:relink` | `all`; `limit=`; `dry-run` | Preview of *Relink mail threads* across all mail notes |
| `mailstone:link-eml` | `all`; `limit=`; `dry-run` | Preview of *Link stored .eml files* |
| `mailstone:remove-eml` | `all`; `limit=`; `dry-run` | Preview of *Remove stored .eml files*; refused while originals are being kept |
| `mailstone:stop-following` | exactly one of `path=`, `file=`; `limit=`; `dry-run` | Preview of *Stop following this thread* for the thread of one mail note |
| `mailstone:resume-following` | exactly one of `path=`, `file=`; `limit=`; `dry-run` | Preview of *Follow this thread again* for the thread of one mail note |
| `mailstone:recompute-threads` | `all`; `limit=`; `dry-run` | Preview of *Recompute threads* across all mail notes; refused without a thread field |
| `mailstone:align-thread-fields` | exactly one of `path=`, `file=`; `limit=`; `dry-run` | Preview of *Align fields in thread* for the thread of one mail note; refused while no field is passed on |
| `mailstone:revoke-sender` | `id=<plugin-id>`; `dry-run` | Takes back a plugin's permission to send without asking, like *Revoke* in the settings. Granting a permission is not possible here |
| `mailstone:inbox-list` | `account=`; `limit=` (at most 100) | Lists the inbox. Gives up after 240 s |
| `mailstone:follow-ups` | `limit=` | Lists follow-up mails of your threads. Gives up after 240 s |
| `mailstone:sync` | `all` or `account=`; `dry-run` | Starts a sync run and returns; with *Follow threads* it copies mails on the server, like the command in the app. `status` shows the progress |
| `mailstone:sync-cancel` | | Stops a run that was started from the command line |
| `mailstone:reply-external` | `path=` or `file=` | Shows what a reply would contain; opens nothing |
| `mailstone:create-task` | `path=` or `file=`; `title=`; `due=` | Shows what the TaskNotes task would contain; creates nothing |

**The note commands only preview.** In the app each of them shows what it would change before it writes, so applying stays in the app: with `dry-run` the preview is an ordinary answer, without it the answer is the error `needs-review` with the same preview. Note paths and changed values name your mails, so both lists end at `limit=` (default 20, at most 1000; the list of changes is a sample of at most 30). `data.total` counts all.

```text
$ obsidian mailstone:relink all dry-run
(dry run, nothing written) Preview for the whole vault, nothing written: Relink threads: 2 note(s) get new wikilinks
change: Mail/2026/second.md
change: Mail/2026/reply.md
Mail/2026/second.md: root@example.invalid -> [[Mail/2026/root]]
Mail/2026/reply.md: root@example.invalid -> [[Mail/2026/root]]
```

The mark of *Stop following this thread* goes on the first mail of the thread, which may be another note than the one you name (answers shortened to the fields that carry the result):

```text
$ obsidian mailstone:stop-following path=Mail/2026/reply.md dry-run format=json
{"ok":true,"effect":"none","dry_run":true,"planned":{"effect":"changed","paths":["Mail/2026/root.md"]},"data":{"target":"Mail/2026/reply.md","total":1, …}, …}
```

`revoke-sender` writes the plugin's own settings only, no file of the vault; `trusted_plugin_ids` in the status names the plugins:

```text
$ obsidian mailstone:revoke-sender id=calendar-notes format=json
{"ok":true,"effect":"changed","paths":[],"state_only":true,"data":{"id":"calendar-notes","trusted_plugins_left":1}, …}
```

Importing, attachments, accounts and sending are not available from the command line.

## Documentation

- [Documentation index](https://github.com/johannes-kaindl/mailstone/blob/main/docs/README.md)
- [Getting started](https://github.com/johannes-kaindl/mailstone/blob/main/docs/getting-started.md) — from installation to your first mail note
- [Troubleshooting](https://github.com/johannes-kaindl/mailstone/blob/main/docs/how-to/troubleshooting.md) — the error messages, what causes them, what to do

## How it works

**The server decides, not the plugin.** A folder on the mail server is the allowlist. Sync reads it, and every message in it becomes a note — no rules engine, no filters in the plugin.

**The Message-ID is the identity.** It survives re-downloads, folder moves and renamed files. The `.eml` next to each note is the fidelity surface: front matter, rendered body and attachments can be rebuilt from it, so a formatting change never costs you data.

**A mail that moves on the server takes its note along.** With *Mirror subfolders*, the next sync moves the note, its `.eml` and its attachments to the matching folder. It also corrects the links inside the note and in the thread fields of the other mails. A note of your own that links to the mail with its folder path needs a correction too, and so does a relative link (`../`) in the mail note. With Obsidian’s *Automatically update internal links* (*Files and links*) switched on, that happens by itself. With it switched off, Obsidian would ask you in a dialog, so the sync leaves that mail where it is. The sidebar shows how many are waiting, and *Move now* (or the command *Move mails relocated on the server*) moves them one after the other while you answer. Whatever you answer, the mail moves; the answer only decides whether the links in your own notes follow. Short links such as `[[Subject]]` keep working, and a mail does not wait because of them. A file that could not be moved, for example because another program had it open, follows with a later sync; until then the note points to it at its old place. One case stays behind: the note got a number added to its name in the new folder and does not link to the file.

**Do not edit notes while that dialog is open.** Obsidian remembers where the link stood when it asked, and writes the new link to exactly that place. If a note that links to the mail changes in between, for example because another device is syncing, the new link overwrites other text in it. Mailstone itself changes no note while the dialog is open.

**The `.eml` is optional.** If you would rather not keep a second copy of the message (and the personal data in it) in the vault, switch off *Save original as .eml*. Notes are written as before; when *Re-render* or *Extract an attachment* then needs the original, Mailstone fetches it from the server by Message-ID, read-only and without marking anything as read, searching the note's folder, then the allowlist and archive folders. That works on the desktop only, and it needs the message to still be on the server; if it is not, the command says which folders it searched. *Remove stored .eml files* moves the ones you already have to the trash (after a preview); the only change to a note is that its `mail_eml` link is removed.

**The link to the original.** A new note carries `mail_eml`, a wikilink to the `.eml` beside it, so you can open the original from the note. For notes written before, run *Link stored .eml files* (notes of mails without a Message-ID are not matched).

**Threads are links, not folders.** With a *Thread field* set (say `vorgang`), every new note gets a link to the earliest mail of its thread, found through `In-Reply-To`, `References` and, failing those, a token in the subject (setting *Thread token in the subject*, default `\[Ticket#\d+\]`; mails with the same token share a thread even when their headers do not link them). For a new note the headers come first: it takes the value of the mail it replies to, so nothing is regrouped at sync time; *Recompute threads* regroups the whole vault when you want it (after a preview, and it changes nothing but that one field), and there headers and token both connect: if a reply carries the token of another thread, the two threads become one. Because the value is an ordinary link, a Base can group by it.

**Fields can travel with the thread.** List front matter fields under *Fields passed on in a thread* (say `projekt`), and a new note copies them from the previous mail of its thread: the mail it replies to, or else the last mail named in `References` that is in your vault, or else the latest earlier mail with the same token in the subject. The previous mail may arrive in the same run; then its value counts. Values are copied as they are, so a list of links stays a list of links and `true` stays `true`; only text, numbers, true/false and lists of text are passed on, and a field Mailstone manages itself (such as `subject`), the *Thread field* and the *Follow field* are refused, with a note under the list. It happens only when a note is created; *Align fields in thread* writes the first mail's values into every note of the thread afterwards (after a preview, front matter only, adding a field where it is missing, never deleting one the first mail lacks).

**Follow-up mails.** *Show follow-up mails* (desktop, command palette) reads the inbox and the sent folder of every account, read-only (`EXAMINE`, `BODY.PEEK`, no `\Seen`), and lists, grouped by thread, the mails of the last 60 days that belong to a thread in your vault through `In-Reply-To`, `References` or the subject token but have no note yet. It shows what is there and writes nothing. *Stop following this thread* and *Follow this thread again* mark the first mail of a thread with `false` in the *Follow field* (after a preview, front matter only); a stopped thread is left out of that list and of the copying below.

**Following threads writes on your mail server (opt-in, off by default).** With *Follow threads* switched on for an account, each sync run first finds those follow-up mails, and then **copies** them (`UID COPY`) from the inbox or sent folder into the allowlist folder on the server, at most 50 per run, oldest first. The normal sync that follows turns the copies into notes in the same run. Why a copy: the allowlist folder stays the one source of truth for what becomes a note, and the mail stays visible where it was. What you should know before you switch it on: the allowlist folder grows by those copies (the mails exist twice on the server and count against your quota); a copy keeps the flags of the original, so an unread mail is unread in the allowlist folder too, and anything else that watches that folder (another tool, a mail rule) sees the copies as new mail; moving a copy out of the folder detaches its note as usual. A mail is never copied twice (Mailstone checks the allowlist folder for its Message-ID first), and a mail without a usable Message-ID is not copied at all. Mailstone reads with `EXAMINE` and `BODY.PEEK` as before and opens the writing connection only when there is something to copy; it never marks anything as read, moves or deletes. Failed copies (quota, rights, a folder that does not exist) count as errors in the run and do not stop it. Nothing is copied either while the *Follow field* is empty or unusable: without it Mailstone could not tell which threads you stopped, so the step is skipped and the sync itself runs as usual. Turn the switch off and nothing is copied any more; copies already made stay.

**Notes are merged, not overwritten.** Your own text lives outside a marked zone (`%% mailstone:begin %%` … `%% mailstone:end %%`) and is compared by hash before any write. If you edited the managed zone, the write is refused rather than silently applied. Sync never deletes a note (only *Undo last .eml import* moves the notes that import created to the trash): a message that leaves the folder is marked `detached`, and putting it back reattaches it. While a note moves to another folder, it has the field `mail_moving` with its path there; the field goes away when everything has arrived. If it stays, a file is still missing at the new place, because another program has it open or Obsidian was closed on the way. The next sync finishes the move, as long as *Mirror subfolders* is on and *Pseudonymize* is Off. If that does not help, close the program that uses the file and sync again. If the account no longer exists in Mailstone, delete the field yourself.

**Two kinds of IMAP session, enforced by the compiler.** The read path cannot call `SELECT`, `UID MOVE` or `UID COPY`; those live on a separate session used only by the inbox actions and by the optional *Follow threads* step. That is why "reading never marks as read" is a property of the type system, not a rule someone has to remember. Architecture and conventions are in [`AGENTS.md`](https://github.com/johannes-kaindl/mailstone/blob/main/AGENTS.md).

## Contributing

Issues and pull requests on [GitHub](https://github.com/johannes-kaindl/mailstone/issues); the canonical repository is on [git.jkaindl.de](https://git.jkaindl.de/jkaindl/mailstone). Test-driven (`npm test`, full check with `npm run gate`); larger features go through brainstorm → spec → plan → TDD. See [`AGENTS.md`](https://github.com/johannes-kaindl/mailstone/blob/main/AGENTS.md).

## License

- **Code:** AGPL-3.0-or-later ([`LICENSE`](https://github.com/johannes-kaindl/mailstone/blob/main/LICENSE); dual-license option in [`LICENSING.md`](https://github.com/johannes-kaindl/mailstone/blob/main/LICENSING.md)).
- **Docs/Text:** CC BY-SA 4.0 ([`LICENSE-DOCS`](https://github.com/johannes-kaindl/mailstone/blob/main/LICENSE-DOCS)).

Copyright © 2026 Johannes Kaindl.

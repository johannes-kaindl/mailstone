# Security Policy

## Supported Versions

Security updates are provided for the most recently released version of Mailstone. Older versions do not receive backported fixes; please update to the latest release.

## Reporting a Vulnerability

Please do **not** report security vulnerabilities through public issues. Report them privately by email to **code@jkaindl.de** (PGP-encrypted mail is welcome). You will receive a prompt acknowledgement and updates as the fix progresses.

## Data Handling / Scope

Mailstone signs in to your mailbox, turns text written by strangers into notes, and can send mail in your name.

- **What is sent, and when?** On the desktop, Mailstone signs in to the IMAP server of every account that has synchronising switched on, without a click: every 5 minutes by default, for the first time one interval after Obsidian has started. The inbox tab, the connection test and the commands that fetch an original from the server connect as well. The phone and tablet apps make no connection.
- **Where to?** To the IMAP and SMTP servers you enter in the settings. Mailstone makes no other network request of its own. Certificate checking cannot be turned off, and Mailstone does not sign in without TLS; the one exception is a server on the same computer (`localhost`).
- **What changes on the server?** Reading does not mark a mail as read. A mail is moved after you confirm *Move to vault*, *Archive* or *Create task* in the inbox tab. *Follow threads* (off by default, per account) copies follow-up mails into the allowlist folder without asking. After sending, a copy goes into the *Sent* folder.
- **Passwords.** They are stored in Obsidian's keychain (`app.secretStorage`) when you confirm the account dialog with *OK*, not in `data.json` or in a note. Each device keeps a password for the servers and user name it was entered for. A server is its host name; the port does not count. The debug log (off by default) writes the dialogue with the server to the developer console with the password masked; mail addresses and folder names appear in it.
- **What is written, and what stays?** Notes, the original `.eml` (on by default) and attachments are ordinary files in your vault, readable for everyone with access to it and for whatever synchronises it. `data.json` holds server names, user names, your sender addresses and the Message-IDs of mails Mailstone has seen. Before an `.eml` import and before pseudonymising existing notes, Mailstone keeps a copy of the affected notes in plain text under `.obsidian/plugins/mailstone/snapshots`; the newest ten runs of each kind stay. If `data.json` is damaged and you start over with default settings, the damaged file stays in the plugin folder as `data-unreadable-….json` until you delete it.
- **Moving notes.** When a mail moves to another folder on the server, the sync moves its note, `.eml` and attachments. If one of your notes links to it and Obsidian does not update links by itself, the move waits for *Move now* in the sidebar, and Obsidian asks about the links. If a linking note changes while that dialog is open, on this device or through file sync, Obsidian can overwrite text in it. Mailstone changes no note during that time, but it cannot prevent changes from elsewhere.
- **Mail text is untrusted.** Before it is written into a note, code blocks, images, raw HTML and unsafe link targets are turned into plain text or removed, so that opening the note does not run code or load images from the sender. Other plugins that act on plain text or links still see that text. The `.eml` and extracted attachments are stored unchanged; treat them like any file from a stranger.
- **Pseudonymising** (off by default, needs the plugin *Pseudonymizer*) replaces what that plugin recognises, not more, and stores no `.eml`. Attachments you extract, Message-IDs and the copy of a sent mail on the server stay in plain text.
- **Other plugins and the command line.** Another plugin can ask Mailstone to send a mail. Mailstone shows recipients, subject and text and sends after you agree; you can allow a plugin permanently and revoke that in the settings. The name a plugin gives is its own statement, so this guards against accidents, not against a hostile plugin. *Calendar Notes*, if installed, sends calendar invitations through Mailstone without this question; whether you are asked is up to that plugin. With Obsidian's command line interface switched on, `inbox-list` prints sender and subject of mails and `follow-ups` prints subjects (both left out while pseudonymising is on). No command sends a mail or prints a password.

If you have questions about the plugin's data handling beyond what is described here, the same private contact applies.

# Security Policy

## Supported versions

The most recently released version receives security fixes.

## Reporting a vulnerability

Please do **not** report security issues as public issues. Instead, email **code@jkaindl.de** (PGP-encrypted if you like). You'll get a prompt acknowledgement and updates on the fix.

## Scope notes

**Connections.** Mailstone talks to the IMAP and SMTP servers you enter in its settings, on the desktop only, and sends nothing anywhere else. Certificate checking cannot be turned off, and Mailstone refuses to sign in without TLS; the only exception is a server on the same computer (`localhost`).

**Passwords** are stored in Obsidian's keychain (`app.secretStorage`), not in `data.json` or the vault. The debug log (off by default) writes the dialogue with the server to the developer console, with the password masked.

**Your mailbox.** Synchronising only reads and does not mark mails as read. Mailstone changes something on the server in three cases: you confirm *Move to vault*, *Archive* or *Create task* in the inbox tab, you switched on *Follow threads* for an account (it copies follow-up mails into the allowlist folder), or a mail was sent (a copy goes into the *Sent* folder).

**Sending for other plugins.** Another plugin can ask Mailstone to send a mail. Mailstone shows sender, recipients, subject and text and sends only after you agree. You can allow a plugin permanently; the settings list these plugins and let you revoke the permission.

**Mail text is untrusted.** Before a mail becomes a note, code blocks, images, raw HTML and unsafe link targets in it are turned into plain text or removed, so that opening the note does not run code or load anything from the sender. Other plugins that act on plain text or links still see that text. The original `.eml` and extracted attachments are stored unchanged; treat them like any file from a stranger.

**Notes, `.eml` files and attachments are ordinary files in your vault**, readable for everyone with access to the vault and for whatever synchronises it. With *Pseudonymize* and the plugin of that name, Mailstone writes placeholders instead of personal data and keeps no `.eml`; the README names the limits.

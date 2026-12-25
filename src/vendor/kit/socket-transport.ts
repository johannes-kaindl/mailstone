// vendored from obsidian-kit@0.169.0, src/pure/socket-transport.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Der Transport-Vertrag liegt in code-kit (`pure/socket-transport`, Welle 48, D36); hier durchgereicht, damit es genau EINE `NetError`-Klasse gibt
// (`instanceof NetError` in `obsidian/node-socket` und in den vendorten Protokoll-Clients sonst gegen zwei verschiedene Klassen prüft).
export * from "../code-kit/socket-transport";

// Minimal-Ambient-Deklaration fuer `node:tls`/`node:net`, nur fuer die dynamischen Imports der vendorten App
// (`vendor/kit-app/mailstone/obsidian/tls-transport.ts`). `tsconfig.json` faehrt `types: []` (kein @types/node fuer src/), daher findet
// `import("node:tls")` sonst keine Typdeklaration (TS2307). Die Datei bleibt im Plugin, weil nur dessen tsconfig ohne Node-Typen laeuft;
// das Kit typprueft die App mit `types: ["node"]`. Sie ist bewusst KEIN Modul (kein Top-Level-import/export): nur so deklariert
// `declare module "node:tls"` ein neues Ambient-Modul statt eine (fehlschlagende) Augmentation (TS2664). Nur das verwendete `connect(...)` ist getypt.
interface NodeSocketLike {
  on(event: "data", listener: (chunk: Uint8Array) => void): void;
  on(event: "end" | "close", listener: () => void): void;
  on(event: "error", listener: (err: Error) => void): void;
  once(event: "error", listener: (err: Error) => void): void;
  removeAllListeners(event: "data"): void;
  write(data: Uint8Array | string, cb: (err?: Error) => void): void;
  end(cb: () => void): void;
  destroy(): void;
}

declare module "node:tls" {
  function connect(
    opts:
      | { host: string; port: number; servername: string; ca?: string[] }
      | { socket: NodeSocketLike; servername: string; ca?: string[] },
    cb: () => void,
  ): NodeSocketLike;
}

declare module "node:net" {
  function connect(opts: { host: string; port: number }, cb: () => void): NodeSocketLike;
}

// vendored from obsidian-kit@0.169.0, src/obsidian/node-socket.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
// Node-TCP/TLS-Socket hinter dem `SocketTransport`-Vertrag (Welle 48, D37). Vorlage: mailstone `tls-transport.ts`. Nur Desktop: die Module kommen über `desktopRequire`.
// Die Zertifikatsprüfung ist nicht abschaltbar (`rejectUnauthorized: true` steht ausdrücklich da). Jeder Fehler bei Verbindung, Handshake oder Grenze zerstört den Socket:
// ein Aufrufer kann danach nicht im Klartext weiterreden. Grenzen: Zeit je Warten (`timeoutMs`), Länge einer Zeile, Länge eines Byte-Blocks, Puffergröße.
// Kein `Buffer` und kein statischer `node:*`-Typimport: Verbraucher fahren `types: []`.
import { errorMessage } from "../code-kit/error-message";
import { desktopRequire } from "./desktop-require";
import { NetError, type ConnectOptions, type SocketTransport } from "../kit/socket-transport";

export interface SocketLimits {
  /** Höchste Länge einer Zeile in Bytes. IMAP-SEARCH-Antworten sind sehr lange Zeilen. Vorgabe 8 MiB. */
  maxLineBytes?: number;
  /** Höchste Länge eines `readBytes`-Blocks (IMAP-Literal: eine ganze Mail). Vorgabe 128 MiB. */
  maxReadBytes?: number;
}

const DEFAULT_MAX_LINE = 8 * 1024 * 1024;
const DEFAULT_MAX_READ = 128 * 1024 * 1024;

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

interface TlsOptions { servername?: string; host?: string; rejectUnauthorized: true; ca?: string[]; checkServerIdentity?: (host: string, cert: unknown) => Error | undefined }

interface NetModule {
  connect(opts: { host: string; port: number }, cb: () => void): NodeSocketLike;
}

interface TlsModule {
  checkServerIdentity(host: string, cert: unknown): Error | undefined;
  connect(opts: TlsOptions & ({ host: string; port: number } | { socket: NodeSocketLike }), cb: () => void): NodeSocketLike;
}

function nodeModules(): { net: NetModule; tls: TlsModule } | null {
  const net = desktopRequire<NetModule>("net");
  const tls = desktopRequire<TlsModule>("tls");
  return net && tls ? { net, tls } : null;
}

const isIpHost = (host: string): boolean => /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");

const CR = 0x0d;
const LF = 0x0a;

/** Lesepuffer mit wachsender Kapazität: Anhängen kostet amortisiert linear (ein `concat` je Paket wäre quadratisch, ein Server fröre Obsidian damit sekundenlang ein).
 *  Geschrieben wird nur hinter dem belegten Ende oder in ein neues Array; herausgegebene Ausschnitte bleiben unverändert. */
function byteQueue(): { readonly view: Uint8Array; append(d: Uint8Array): void; consume(n: number): void; clear(): void } {
  let store = new Uint8Array(0);
  let start = 0;
  let end = 0;
  return {
    get view() {
      return store.subarray(start, end);
    },
    append(d) {
      if (end + d.length > store.length) {
        const next = new Uint8Array(Math.max(65536, (end - start + d.length) * 2));
        next.set(store.subarray(start, end), 0);
        end -= start;
        start = 0;
        store = next;
      }
      store.set(d, end);
      end += d.length;
    },
    consume(n) {
      start += n;
    },
    clear() {
      store = new Uint8Array(0);
      start = 0;
      end = 0;
    },
  };
}

/** Sucht das erste CRLF ab `from`; -1, wenn keins vorhanden ist. */
function indexOfCrlf(buf: Uint8Array, from: number): number {
  for (let i = from; i < buf.length - 1; i += 1) {
    if (buf[i] === CR && buf[i + 1] === LF) return i;
  }
  return -1;
}

const decoder = new TextDecoder("utf-8");

export function nodeSocketTransport(limits: SocketLimits = {}): SocketTransport {
  const maxLine = limits.maxLineBytes ?? DEFAULT_MAX_LINE;
  const maxRead = limits.maxReadBytes ?? DEFAULT_MAX_READ;
  let sock: NodeSocketLike | null = null;
  let generation = 0;
  const rx = byteQueue();
  /** Bis hier ist im Puffer kein CRLF (die Suche beginnt nicht jedes Mal von vorn). */
  let scanned = 0;
  let eof = false;
  let failure: NetError | null = null;
  let waiter: (() => void) | null = null;
  let timeoutMs = 30000;
  let secure = false;
  let hostName = "";
  let extraCa: string | undefined;

  const wake = (): void => {
    const w = waiter;
    waiter = null;
    w?.();
  };

  /** Verbindung endgültig abbrechen: Puffer verwerfen, Socket zerstören. */
  const kill = (error: NetError): NetError => {
    failure ??= error;
    eof = true;
    rx.clear();
    scanned = 0;
    sock?.destroy();
    wake();
    return error;
  };

  const attach = (s: NodeSocketLike): void => {
    sock = s;
    const mine = generation;
    s.on("data", (d: Uint8Array) => {
      if (mine !== generation || failure) return;
      rx.append(d);
      // Ein Server, der schneller schickt als gelesen wird, füllt den Speicher nicht beliebig.
      if (rx.view.length > maxLine + maxRead) kill(new NetError("protocol", "receive buffer limit exceeded"));
      else wake();
    });
    const ended = (): void => {
      if (mine !== generation) return;
      eof = true;
      wake();
    };
    s.on("end", ended);
    s.on("close", ended);
    s.on("error", (e: Error) => {
      if (mine !== generation) return;
      failure ??= new NetError("closed", e.message);
      ended();
    });
  };

  // RFC 6066 verbietet eine IP als SNI. Node prüfte dann gegen `options.host`, implizit also gegen den verbundenen Host und bei STARTTLS gegen `hostName`;
  // die eigene Prüfung nennt für beide Wege denselben Namen (`servername`, sonst `host`).
  const tlsOptions = (tlsModule: TlsModule): TlsOptions => ({
    ...(isIpHost(hostName) ? { checkServerIdentity: (_host: string, cert: unknown) => tlsModule.checkServerIdentity(hostName, cert) } : { servername: hostName }),
    rejectUnauthorized: true,
    ...(extraCa ? { ca: [extraCa] } : {}),
  });

  /** Wartet auf einen Node-Rückruf, höchstens `timeoutMs`. */
  const within = (what: string, start: (done: (error?: NetError) => void) => void): Promise<void> =>
    new Promise((resolve, reject) => {
      let settled = false;
      const done = (error?: NetError): void => {
        if (settled) return;
        settled = true;
        window.clearTimeout(timer);
        if (error) reject(kill(error));
        else resolve();
      };
      const timer = window.setTimeout(() => done(new NetError("timeout", `${what} timed out after ${timeoutMs} ms`)), timeoutMs);
      try {
        start(done);
      } catch (e) {
        done(new NetError("connect", errorMessage(e)));
      }
    });

  const waitData = (): Promise<void> =>
    new Promise((resolve, reject) => {
      const t = window.setTimeout(() => {
        waiter = null;
        reject(new NetError("timeout", `no data within ${timeoutMs} ms`));
      }, timeoutMs);
      waiter = () => {
        window.clearTimeout(t);
        resolve();
      };
    });

  const moreData = async (): Promise<void> => {
    if (failure) throw failure;
    if (eof) throw new NetError("closed", "EOF");
    await waitData();
    // Cast: während des Wartens kann `failure` gesetzt worden sein, TypeScript sieht das nicht.
    const after = failure as NetError | null;
    if (after) throw after;
  };

  return {
    get closed() {
      return sock === null || eof;
    },
    get secure() {
      return secure;
    },

    async connect(opts: ConnectOptions) {
      const mods = nodeModules();
      if (!mods) throw new NetError("connect", "desktop only");
      if (sock && !eof) throw new NetError("connect", "already connected");
      sock?.destroy();
      generation += 1;
      sock = null;
      rx.clear();
      scanned = 0;
      eof = false;
      failure = null;
      secure = false;
      timeoutMs = opts.timeoutMs;
      hostName = opts.servername ?? opts.host;
      extraCa = opts.extraCa;
      const implicit = opts.tls === "implicit";
      await within("connect", (done) => {
        const connected = (): void => {
          if (implicit) secure = true;
          done();
        };
        const s = implicit
          ? mods.tls.connect({ host: opts.host, port: opts.port, ...tlsOptions(mods.tls) }, connected)
          : mods.net.connect({ host: opts.host, port: opts.port }, connected);
        s.once("error", (e: Error) => done(new NetError(implicit ? "tls" : "connect", e.message)));
        attach(s);
      });
    },

    async upgradeTls() {
      const mods = nodeModules();
      if (!mods || !sock || eof) throw new NetError("tls", "no socket");
      if (secure) throw new NetError("tls", "already secure");
      // CVE-2011-0411-Klasse (STARTTLS-Command-Injection): Bytes, die vor dem Handshake im Lesepuffer liegen, kann ein MITM als Klartext
      // eingeschleust haben; nach dem Upgrade würden sie gelesen, als kämen sie über TLS. Werfen statt leeren und die Verbindung abbrechen.
      if (rx.view.length > 0) throw kill(new NetError("tls", "unerwartete Daten vor dem STARTTLS-Handshake"));
      const plain = sock;
      // Vor `tls.connect`: ab hier liest nur noch TLS vom Klartext-Socket.
      plain.removeAllListeners("data");
      await within("TLS handshake", (done) => {
        const s = mods.tls.connect({ socket: plain, host: hostName, ...tlsOptions(mods.tls) }, () => {
          secure = true;
          done();
        });
        s.once("error", (e: Error) => done(new NetError("tls", e.message)));
        attach(s);
      });
    },

    async write(data) {
      if (!sock || eof) throw new NetError("closed", "socket closed");
      const s = sock;
      await within("write", (done) => {
        s.write(data, (e) => done(e ? new NetError("closed", e.message) : undefined));
      });
    },

    async readLine() {
      for (;;) {
        const buf = rx.view;
        const i = indexOfCrlf(buf, Math.max(0, scanned - 1));
        if (i > maxLine || (i < 0 && buf.length > maxLine)) throw kill(new NetError("protocol", `line longer than ${maxLine} bytes`));
        if (i >= 0) {
          const line = decoder.decode(buf.subarray(0, i));
          rx.consume(i + 2);
          scanned = 0;
          return line;
        }
        scanned = buf.length;
        await moreData();
      }
    },

    async readBytes(n) {
      if (!Number.isSafeInteger(n) || n < 0 || n > maxRead) throw kill(new NetError("protocol", `refusing to read ${n} bytes (limit ${maxRead})`));
      while (rx.view.length < n) await moreData();
      const out = rx.view.subarray(0, n);
      rx.consume(n);
      scanned = 0;
      return out;
    },

    async close() {
      if (sock && !eof) {
        const s = sock;
        await new Promise<void>((resolve) => {
          const fallback = window.setTimeout(() => {
            s.destroy();
          }, 2000);
          s.on("close", () => {
            window.clearTimeout(fallback);
            resolve();
          });
          s.end(() => {
            /* Bestaetigung kommt ueber das "close"-Event, s. Fallback-Timer oben. */
          });
        });
      }
      eof = true;
    },
  };
}

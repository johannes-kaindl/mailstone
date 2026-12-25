// vendored from code-kit@0.145.0, src/ts/pure/socket-transport.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** Transport contract for line based protocols (IMAP, SMTP), no implementation here: the real socket is a host concern (obsidian-kit
 *  `obsidian/node-socket`), a test brings a fake.
 *
 *  Origin (Welle 48, D36): mailstone `core/net/types.ts`, first lifted to obsidian-kit `pure/socket-transport` (D37); it lives here so the
 *  protocol clients `imap-client` and `smtp-client` can stand in this library. Pure. */

export type TlsMode = "implicit" | "starttls" | "none";

export interface ConnectOptions {
  host: string;
  port: number;
  tls: TlsMode;
  timeoutMs: number;
  servername?: string;
  /** Trust anchor ONLY for tests and local fake servers. It REPLACES the built-in roots of this connection (Node option `ca`).
   *  Certificate verification stays on; there is deliberately no option to switch it off. */
  extraCa?: string;
}

/** The codes as a LIST with the type derived from it: a consumer that validates a persisted code at runtime cannot fall out of step. */
export const NET_ERROR_CODES = ["connect", "tls", "timeout", "closed", "protocol"] as const;

export type NetErrorCode = (typeof NET_ERROR_CODES)[number];

export class NetError extends Error {
  constructor(
    public readonly code: NetErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "NetError";
  }
}

export interface SocketTransport {
  connect(opts: ConnectOptions): Promise<void>;
  /** STARTTLS handshake on the open connection. Contract: bytes already received but not yet read when the upgrade is asked for
   *  were sent in clear text by the server or an attacker in between and would be read as protected (STARTTLS injection). The
   *  transport then throws `NetError("tls")` and closes; it never keeps or silently drops them. Check: {@link assertUpgradeRefusesBufferedBytes}. */
  upgradeTls(): Promise<void>;
  write(data: Uint8Array | string): Promise<void>;
  /** The next line without CRLF. Throws `NetError("closed")` at EOF, `NetError("timeout")` after `timeoutMs`. */
  readLine(): Promise<string>;
  readBytes(n: number): Promise<Uint8Array>;
  close(): Promise<void>;
  readonly closed: boolean;
  /** True after implicit TLS (`connect` with `tls: "implicit"`) or a successful `upgradeTls()`. */
  readonly secure: boolean;
}

export interface UpgradeHarness {
  /** A transport connected with `tls: "starttls"` to a server the harness controls. */
  transport: SocketTransport;
  /** Writes `text` from the server side in ONE packet and resolves once the transport has received it. */
  serverSends(text: string): Promise<void>;
}

/** Conformance check of the `upgradeTls` contract, for the tests of a transport (no test framework needed): resolves when the
 *  transport refuses the upgrade and closes, rejects otherwise. A transport that does not conform may start the handshake and wait:
 *  bound the call with the timeout of the test. */
export async function assertUpgradeRefusesBufferedBytes(harness: UpgradeHarness): Promise<void> {
  const { transport } = harness;
  await harness.serverSends("220 go ahead\r\n220 injected\r\n");
  const first = await transport.readLine();
  if (first !== "220 go ahead") throw new Error(`upgradeTls check: unexpected first line: ${first}`);
  let refusal: unknown;
  try {
    await transport.upgradeTls();
  } catch (e) {
    refusal = e;
  }
  if (!(refusal instanceof NetError) || refusal.code !== "tls") throw new Error('upgradeTls check: buffered bytes did not give NetError("tls")');
  if (!transport.closed) throw new Error("upgradeTls check: the transport stayed open with buffered bytes");
}

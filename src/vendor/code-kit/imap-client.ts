// vendored from code-kit@0.131.1, src/ts/pure/imap-client.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** IMAP client (RFC 3501, subset) as a state machine over a `SocketTransport`: CAPABILITY, then AUTHENTICATE PLAIN (only with SASL-IR,
 *  otherwise LOGIN), EXAMINE, UID SEARCH, UID FETCH, LOGOUT. Reading is read-only: EXAMINE instead of SELECT, BODY.PEEK instead of
 *  BODY, so a sync never sets `\\Seen`. Writing (SELECT, UID MOVE, UID COPY) needs {@link imapConnectWritable}; `append` is on both.
 *
 *  Origin (Welle 48, D36): mailstone `core/imap/client.ts`, the only carrier; `core/imap/probe.ts` stays there (it knows the plugin's
 *  account). Changed against the source:
 *  - the password and the SASL token are masked in the log and in every `detail` and error text (a server that echoes a command
 *    leaked them);
 *  - a `[CAPABILITY ...` code without `]` was quadratic;
 *  - an empty `Message-ID:` header took the next header line as its value;
 *  - `append` refuses a flag with a line break (it added a command line);
 *  - error texts are English.
 *  Pure: the socket and the timers are ports. */
import { escapeRegExp } from "./regexp-escape";
import { utf8ToBase64 } from "./data-url";
import {
  assertNoCrlf,
  buildUidSet,
  chunk,
  encodeMailboxArg,
  findAtomValue,
  firstLiteral,
  isSearchableValue,
  literalBudget,
  MAX_COMMAND_LITERAL_BYTES,
  parseResponse,
  quoteArg,
  readRawLine,
  type ImapItem,
  type ImapResponse,
  type LiteralBudget,
} from "./imap-wire";
import { decodeMailbox } from "./imap-mailbox";
import { normalizeMessageId } from "./mail-headers";
import { NET_ERROR_CODES, NetError, type SocketTransport, type TlsMode } from "./socket-transport";
import { withTimeout, type TimeoutTimers } from "./timeout";

/** List first, type derived from it; a new network code is an IMAP code without a second mention. */
export const IMAP_ERROR_CODES = ["auth", "folder-missing", "tls-required", ...NET_ERROR_CODES] as const;

export type ImapErrorCode = (typeof IMAP_ERROR_CODES)[number];

/** Upper bound of untagged responses of ONE command. Every read runs under the timeout, the collecting loop around it does not: a server
 *  that never pauses meets every deadline and would grow the array without end. The largest command here is a header fetch over
 *  200 UIDs. */
export const MAX_UNTAGGED_PER_COMMAND = 10_000;

export interface ImapConnectOptions {
  host: string;
  port: number;
  /** `"none"` is only meant for a local fake server; a UI should never offer it. */
  tls: TlsMode;
  username: string;
  password: string;
  /** Timer port of `withTimeout` (`window` in a host). */
  timers: TimeoutTimers;
  timeoutMs?: number;
  log?: (line: string) => void;
  /** Allows authentication over an unencrypted connection (`transport.secure === false`). Set it only for `tls: "none"` on a loopback
   *  host (a local fake server), never from a settings UI. */
  allowInsecureAuth?: boolean;
  /** Upper bound of the literal bytes of one command, default {@link MAX_COMMAND_LITERAL_BYTES}. */
  maxCommandLiteralBytes?: number;
}

export interface ImapReadSession {
  /** Protocol words this client knows (`IMAP4REV1`, `IMAP4REV2`, `AUTH=PLAIN`, `SASL-IR`, `LOGINDISABLED`, `STARTTLS`,
   *  `MOVE`, `UIDPLUS`), upper case; anything else the server announces is dropped. */
  readonly capabilities: string[];
  examine(mailbox: string): Promise<{ ok: true; uidValidity: number; exists: number } | { ok: false; code: ImapErrorCode; detail: string }>;
  uidSearchAll(): Promise<number[]>;
  /** `LIST "" "<prefix>*"` (RFC 3501 § 6.3.8): the folder and everything whose name starts so, foreign neighbours included (`VaultAlt` for
   *  `Vault`); the caller filters by the delimiter. `*` and `%` in the prefix act as wildcards on the server. `null` = LIST refused. Reads only. */
  listMailboxes(prefix: string): Promise<ImapMailbox[] | null>;
  /** `UID SEARCH HEADER <field> "<value>"` (substring, case-insensitive). Reads only. A value with CR, LF, non-ASCII or a space, or a field
   *  name with other characters, gives `[]` WITHOUT a command. */
  uidSearchHeader(field: string, value: string): Promise<number[]>;
  /** `UID SEARCH SINCE <dd-Mon-yyyy>`: messages whose internal date is on or after the day (time and zone ignored); the day is written in UTC. */
  uidSearchSince(date: Date): Promise<number[]>;
  /** uid to normalized Message-ID; `null` for a message without the header. */
  uidFetchMessageIds(uids: readonly number[]): Promise<Map<number, string | null>>;
  /** Flags and a narrow header block (FROM SUBJECT DATE MESSAGE-ID) per UID, the raw material of an inbox list. */
  uidFetchHeaders(uids: readonly number[]): Promise<Map<number, ImapHeaderRow>>;
  /** FLAGS only (system flags and keywords) per UID; a message without flags has an empty list. */
  uidFetchFlags(uids: readonly number[]): Promise<Map<number, string[]>>;
  /** The header block per UID with FROM SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES, BODY.PEEK only, without FLAGS. */
  uidFetchThreadHeaders(uids: readonly number[]): Promise<Map<number, Uint8Array>>;
  /** The raw RFC 5322 bytes via BODY.PEEK[], `null` when the UID is gone. */
  uidFetchBody(uid: number): Promise<Uint8Array | null>;
  /** Stores a message in a folder (RFC 3501 § 6.3.11), for a message the user sent; it does not change foreign mail. */
  append(mailbox: string, bytes: Uint8Array, flags?: readonly string[]): Promise<{ ok: true } | { ok: false; code: ImapErrorCode; detail: string }>;
  logout(): Promise<void>;
}

/** One line of the LIST answer: name (decoded from modified UTF-7), hierarchy delimiter (`null` = flat), attributes. */
export interface ImapMailbox { name: string; delimiter: string | null; flags: string[] }

/** Writing extension of the read session, only from `imapConnectWritable`: a caller that holds a read session cannot reach it. */
export interface ImapWriteSession extends ImapReadSession {
  /** Opens the folder WRITABLE (SELECT). */
  select(mailbox: string): Promise<{ ok: true; uidValidity: number; exists: number } | { ok: false; code: ImapErrorCode; detail: string }>;
  uidMove(uid: number, target: string): Promise<UidMoveResult>;
  /** `UID COPY <uid> "<target>"` from the open folder; the source stays, the copy keeps its flags. Allowed after `examine` as well. */
  uidCopy(uid: number, target: string): Promise<UidCopyResult>;
}

/** `NO` and `BAD` come back as a value, never as a throw; `gone` means the UID matched no message. */
export type UidCopyResult = { ok: true } | { ok: false; code: ImapErrorCode | "gone"; detail: string };

export type UidMoveResult = { ok: true } | { ok: false; code: ImapErrorCode | "unsupported" | "gone"; detail: string };

/** Flags and the raw bytes of a narrow header block; nothing is parsed here. */
export interface ImapHeaderRow {
  uid: number;
  flags: string[];
  header: Uint8Array;
}

export type ImapConnectResult = { ok: true; session: ImapReadSession } | { ok: false; code: ImapErrorCode; detail: string };
export type ImapConnectWritableResult = { ok: true; session: ImapWriteSession } | { ok: false; code: ImapErrorCode; detail: string };

const DEFAULT_TIMEOUT_MS = 30000;
/** UIDs per FETCH command: keeps the line far below any length limit and bounds the cost of one failure. */
const HEADER_BATCH = 200;

/** `flag` of APPEND (RFC 3501 § 9): an atom, or `\\` and an atom. No space, control, non-ASCII or `(){%*"\\]`. */
const FLAG = /^\\?(?:(?![(){%*"\\\]])[\x21-\x7e])+$/;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** `text` is what the server wrote (protocol logic reads it), `shown` the same with secrets masked (errors carry it). */
interface Tagged { status: "OK" | "NO" | "BAD"; text: string; shown: string; untagged: ImapResponse[] }

/** Collects an untagged response within {@link MAX_UNTAGGED_PER_COMMAND}. */
function pushUntagged(untagged: ImapResponse[], r: ImapResponse): void {
  if (untagged.length >= MAX_UNTAGGED_PER_COMMAND) {
    throw new NetError("protocol", `more than ${String(MAX_UNTAGGED_PER_COMMAND)} untagged responses to one command`);
  }
  untagged.push(r);
}

/** Capabilities the write session asks for; extend this together with a new `capabilities.includes` there. */
const READ_AFTER_AUTH: ReadonlySet<string> = new Set(["MOVE", "UIDPLUS"]);
/** The only words `session.capabilities` can hold. A server knows the password from earlier sessions and can spell it as a
 *  capability also before the login, so nothing it writes there is passed on unless it is one of these protocol words. */
const SESSION_CAPABILITIES: ReadonlySet<string> = new Set([
  "IMAP4REV1", "IMAP4REV2", "AUTH=PLAIN", "SASL-IR", "LOGINDISABLED", "STARTTLS", ...READ_AFTER_AUTH,
]);

class Connection {
  private counter = 0;
  constructor(
    readonly transport: SocketTransport,
    private readonly timeoutMs: number,
    private readonly timers: TimeoutTimers,
    private readonly rawLog?: (line: string) => void,
    private readonly maxLiteralBytes: number = MAX_COMMAND_LITERAL_BYTES,
  ) {}

  /** Texts to mask in the log and in error texts: the password in its forms and the SASL token. */
  private secrets: string[] = [];

  hide(...secrets: string[]): void {
    this.secrets = secrets.filter((v) => v.length > 0).sort((a, b) => b.length - a.length);
  }

  redact(text: string): string {
    let out = text;
    for (const secret of this.secrets) out = out.replace(new RegExp(escapeRegExp(secret), "gi"), "****");
    return out;
  }

  oneLiteral(): LiteralBudget {
    return literalBudget(this.maxLiteralBytes, 1);
  }

  log(line: string): void {
    this.rawLog?.(this.redact(line));
  }

  nextTag(): string {
    this.counter += 1;
    return `a${String(this.counter).padStart(3, "0")}`;
  }

  private tagged(m: RegExpExecArray, untagged: ImapResponse[]): Tagged {
    const text = m[2] ?? "";
    return { status: m[1] as "OK" | "NO" | "BAD", text, shown: this.redact(text), untagged };
  }

  /** `withTimeout` returns a union; an expired step becomes a `NetError`. The work itself cannot be cancelled, so the transport is closed. */
  async guard<T>(work: Promise<T>, what: string): Promise<T> {
    const r = await withTimeout(work, this.timeoutMs, this.timers);
    if (r.timedOut) {
      await this.transport.close().catch(() => undefined);
      throw new NetError("timeout", `${what} did not answer within ${String(this.timeoutMs)} ms`);
    }
    return r.value;
  }

  /** Sends a command and reads up to the response with the same tag. `masked` replaces the line in the log; both come without the tag. */
  async command(tag: string, line: string, masked?: string, budget: LiteralBudget = literalBudget(this.maxLiteralBytes)): Promise<Tagged> {
    const full = `${tag} ${line}`;
    this.log(`C: ${masked === undefined ? full : `${tag} ${masked}`}`);
    await this.guard(this.transport.write(`${full}\r\n`), "imap-write");
    const untagged: ImapResponse[] = [];
    for (;;) {
      const raw = await this.guard(readRawLine(this.transport, budget), "imap-read");
      const r = parseResponse(raw);
      this.log(`S: ${raw.text}`);
      if (r.tag === tag) {
        const m = /^(OK|NO|BAD)\b\s*(.*)$/s.exec(r.text);
        if (!m) throw new NetError("protocol", `unreadable completion line: ${this.redact(raw.text)}`);
        return this.tagged(m, untagged);
      }
      if (r.tag !== "*" && r.tag !== "+") throw new NetError("protocol", `foreign tag in the response: ${this.redact(raw.text)}`);
      pushUntagged(untagged, r);
    }
  }

  /** A command with a literal (RFC 3501 § 4.3): the size first, the bytes only after `+`. A server that answers `NO`/`BAD` instead must not
   *  receive them, they would be stray data on a line waiting for the next command. */
  async commandWithLiteral(tag: string, line: string, bytes: Uint8Array): Promise<Tagged> {
    this.log(`C: ${line} (${String(bytes.byteLength)} bytes follow)`);
    await this.guard(this.transport.write(`${tag} ${line}\r\n`), "imap-write");

    const untagged: ImapResponse[] = [];
    const budget = literalBudget(this.maxLiteralBytes);
    for (;;) {
      const raw = await this.guard(readRawLine(this.transport, budget), "imap-read");
      const r = parseResponse(raw);
      this.log(`S: ${raw.text}`);
      if (r.tag === tag) {
        // Completion BEFORE the continuation is a refusal; the bytes stay unwritten.
        const m = /^(OK|NO|BAD)\b\s*(.*)$/s.exec(r.text);
        if (!m) throw new NetError("protocol", `unreadable completion line: ${this.redact(raw.text)}`);
        return this.tagged(m, untagged);
      }
      if (r.tag === "+") break;
      if (r.tag !== "*") throw new NetError("protocol", `foreign tag in the response: ${this.redact(raw.text)}`);
      pushUntagged(untagged, r);
    }

    await this.guard(this.transport.write(bytes), "imap-write-literal");
    await this.guard(this.transport.write("\r\n"), "imap-write");
    for (;;) {
      const raw = await this.guard(readRawLine(this.transport, budget), "imap-read");
      const r = parseResponse(raw);
      this.log(`S: ${raw.text}`);
      if (r.tag === tag) {
        const m = /^(OK|NO|BAD)\b\s*(.*)$/s.exec(r.text);
        if (!m) throw new NetError("protocol", `unreadable completion line: ${this.redact(raw.text)}`);
        return this.tagged(m, untagged);
      }
      if (r.tag !== "*" && r.tag !== "+") throw new NetError("protocol", `foreign tag in the response: ${this.redact(raw.text)}`);
      pushUntagged(untagged, r);
    }
  }
}

function capabilitiesFrom(responses: ImapResponse[]): string[] {
  const out: string[] = [];
  for (const r of responses) {
    if (!/^\*\s+CAPABILITY\b/i.test(`* ${r.text}`)) continue;
    for (const it of r.items) if (it.kind === "atom" && it.value !== "*" && it.value.toUpperCase() !== "CAPABILITY") out.push(it.value.toUpperCase());
  }
  return out;
}

/** Capabilities of a response code `[CAPABILITY a b c]` of a tagged response; many servers announce MOVE and UIDPLUS only after login.
 *  Found with `indexOf`: a regular expression over `[^\]]+` is quadratic on many openings without `]`. */
function capabilitiesFromCode(text: string): string[] {
  const m = /\[CAPABILITY\s/i.exec(text);
  if (!m) return [];
  const end = text.indexOf("]", m.index + m[0].length);
  if (end < 0) return [];
  return text.slice(m.index + m[0].length, end).split(/\s+/).filter((v) => v.length > 0).map((v) => v.toUpperCase());
}

/** `* OK [UIDVALIDITY 42]`: the value sits in the bracket atom (see the tokenizer). */
function bracketNumber(responses: ImapResponse[], key: string): number | null {
  for (const r of responses) {
    for (const it of r.items) {
      if (it.kind !== "atom") continue;
      const m = new RegExp(`^\\[${key}\\s+(\\d+)\\]$`, "i").exec(it.value);
      if (m?.[1]) return Number(m[1]);
    }
  }
  return null;
}

function existsFrom(responses: ImapResponse[]): number {
  for (const r of responses) {
    const m = /^(\d+)\s+EXISTS$/i.exec(r.text);
    if (m?.[1]) return Number(m[1]);
  }
  return 0;
}

/** The FLAGS list of a FETCH item; a message without flags is normal. */
function flagsFrom(items: ImapItem[]): string[] {
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it?.kind !== "atom" || it.value.toUpperCase() !== "FLAGS") continue;
    const list = items[i + 1];
    if (list?.kind !== "list") return [];
    return list.items.filter((v): v is { kind: "atom"; value: string } => v.kind === "atom").map((v) => v.value);
  }
  return [];
}

const textOf = (it: ImapItem | undefined): string | null =>
  it === undefined ? null : it.kind === "atom" || it.kind === "string" ? it.value : it.kind === "literal" ? new TextDecoder().decode(it.bytes) : null;

/** The `* LIST (attributes) "delimiter" name` lines. */
function mailboxesFrom(untagged: ImapResponse[]): ImapMailbox[] {
  const out: ImapMailbox[] = [];
  for (const r of untagged) {
    const [, kind, flags, delimiter, name] = r.items;
    if (kind?.kind !== "atom" || kind.value.toUpperCase() !== "LIST" || flags?.kind !== "list") continue;
    const wire = textOf(name);
    if (wire === null || wire === "") continue;
    out.push({ name: decodeMailbox(wire), delimiter: textOf(delimiter), flags: flags.items.map(textOf).filter((f): f is string => f !== null) });
  }
  return out;
}

/** The UIDs of the `* SEARCH` lines. */
function uidsFromSearch(untagged: ImapResponse[]): number[] {
  const uids: number[] = [];
  for (const resp of untagged) {
    if (!/^SEARCH\b/i.test(resp.text)) continue;
    for (const part of resp.text.split(/\s+/).slice(1)) {
      const n = Number(part);
      if (Number.isSafeInteger(n) && n > 0) uids.push(n);
    }
  }
  return uids;
}

export function messageIdFromHeader(bytes: Uint8Array): string | null {
  const text = new TextDecoder().decode(bytes);
  // Only folding (a line break followed by a space or tab) may stand before the value: `\s*` ran into the next header line.
  const m = /^message-id:(?:[ \t]|\r?\n[ \t])*(.+)$/im.exec(text);
  return m?.[1] ? normalizeMessageId(m[1].trim()) : null;
}

type ConnectedRaw = { ok: true; conn: Connection; capabilities: string[] } | { ok: false; code: ImapErrorCode; detail: string };

/** Connects, authenticates and returns a read-only session. On every failure the transport is closed (the caller has no handle to do it);
 *  on success it stays open. */
export async function imapConnect(transport: SocketTransport, opts: ImapConnectOptions): Promise<ImapConnectResult> {
  const r = await connectRaw(transport, opts);
  return r.ok ? { ok: true, session: makeReadSession(r.conn, r.capabilities) } : r;
}

/** The only way to a writing session; taking it opens the read-only contract on purpose. */
export async function imapConnectWritable(transport: SocketTransport, opts: ImapConnectOptions): Promise<ImapConnectWritableResult> {
  const r = await connectRaw(transport, opts);
  return r.ok ? { ok: true, session: makeWriteSession(r.conn, r.capabilities) } : r;
}

async function connectRaw(transport: SocketTransport, opts: ImapConnectOptions): Promise<ConnectedRaw> {
  let result: ConnectedRaw | undefined;
  try {
    result = await runConnect(transport, opts);
    return result;
  } finally {
    if ((!result || !result.ok) && !transport.closed) await transport.close().catch(() => undefined);
  }
}

async function runConnect(transport: SocketTransport, opts: ImapConnectOptions): Promise<ConnectedRaw> {
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const conn = new Connection(transport, timeoutMs, opts.timers, opts.log, opts.maxCommandLiteralBytes);
  try {
    assertNoCrlf(opts.username, "user name");
    assertNoCrlf(opts.password, "password");
    const token = utf8ToBase64(`\0${opts.username}\0${opts.password}`);
    conn.hide(token, quoteArg(opts.password).slice(1, -1), opts.password);
    await conn.guard(transport.connect({ host: opts.host, port: opts.port, tls: opts.tls, timeoutMs }), "imap-connect");

    const greeting = await conn.guard(readRawLine(transport), "imap-greeting");
    conn.log(`S: ${greeting.text}`);
    if (!/^\*\s+(OK|PREAUTH)\b/i.test(greeting.text)) return { ok: false, code: "protocol", detail: `greeting is not OK: ${conn.redact(greeting.text)}` };

    if (opts.tls === "starttls") {
      const tag = conn.nextTag();
      const r = await conn.command(tag, "STARTTLS");
      if (r.status !== "OK") return { ok: false, code: "tls-required", detail: r.shown };
      await conn.guard(transport.upgradeTls(), "imap-starttls");
    }

    const capTag = conn.nextTag();
    const cap = await conn.command(capTag, "CAPABILITY");
    if (cap.status !== "OK") return { ok: false, code: "protocol", detail: `CAPABILITY refused: ${cap.shown}` };
    const capabilities = capabilitiesFrom(cap.untagged);

    // The initial-response form `AUTHENTICATE PLAIN <base64>` (RFC 4959) needs SASL-IR; `AUTH=PLAIN` alone only says the mechanism exists,
    // and a server without SASL-IR answers BAD, which would read as a wrong password. Without it LOGIN is used.
    const canSaslIr = capabilities.includes("AUTH=PLAIN") && capabilities.includes("SASL-IR");

    // LOGINDISABLED hangs on the same condition: without SASL-IR only LOGIN would be left.
    if (capabilities.includes("LOGINDISABLED") && !canSaslIr) {
      return { ok: false, code: "tls-required", detail: "the server allows no login on this connection (LOGINDISABLED)" };
    }

    // Never send credentials without TLS, also not when a STARTTLS upgrade did not take (`transport.secure` mirrors that).
    if (!transport.secure && !opts.allowInsecureAuth) {
      return { ok: false, code: "tls-required", detail: "no plain text authentication without TLS" };
    }

    const authTag = conn.nextTag();
    const auth = canSaslIr
      ? await conn.command(authTag, `AUTHENTICATE PLAIN ${token}`, `AUTHENTICATE PLAIN ****`)
      : await conn.command(authTag, `LOGIN ${quoteArg(opts.username)} ${quoteArg(opts.password)}`, `LOGIN **** ****`);
    if (auth.status !== "OK") return { ok: false, code: "auth", detail: auth.shown };

    // Union of three sources: CAPABILITY before login, untagged `* CAPABILITY` of the auth answer and its response code.
    // What a server says after it has seen the password is not trusted: it can echo it, whole or in pieces. Only the
    // capabilities this client reads are taken over.
    const fromAuth = [...capabilitiesFrom(auth.untagged), ...capabilitiesFromCode(auth.text)].filter((c) => READ_AFTER_AUTH.has(c));
    const all = new Set([...capabilities, ...fromAuth]);
    return { ok: true, conn, capabilities: [...all].filter((c) => SESSION_CAPABILITIES.has(c)) };
  } catch (e) {
    if (e instanceof NetError) return { ok: false, code: e.code, detail: e.message };
    throw e;
  }
}

function makeReadSession(conn: Connection, capabilities: string[]): ImapReadSession {
  return {
    capabilities,

    async examine(mailbox) {
      const tag = conn.nextTag();
      const r = await conn.command(tag, `EXAMINE ${quoteArg(encodeMailboxArg(mailbox))}`);
      if (r.status === "NO") return { ok: false, code: "folder-missing", detail: r.shown };
      if (r.status !== "OK") return { ok: false, code: "protocol", detail: r.shown };
      const uidValidity = bracketNumber(r.untagged, "UIDVALIDITY");
      if (uidValidity === null) return { ok: false, code: "protocol", detail: "no UIDVALIDITY in the EXAMINE response" };
      return { ok: true, uidValidity, exists: existsFrom(r.untagged) };
    },

    async uidSearchAll() {
      const tag = conn.nextTag();
      const r = await conn.command(tag, "UID SEARCH ALL");
      if (r.status !== "OK") throw new NetError("protocol", `UID SEARCH refused: ${r.shown}`);
      return uidsFromSearch(r.untagged);
    },

    async listMailboxes(prefix) {
      const tag = conn.nextTag();
      const r = await conn.command(tag, `LIST "" ${quoteArg(`${encodeMailboxArg(prefix)}*`)}`);
      return r.status === "OK" ? mailboxesFrom(r.untagged) : null;
    },

    async uidSearchSince(date) {
      const day = `${String(date.getUTCDate()).padStart(2, "0")}-${MONTHS[date.getUTCMonth()]}-${String(date.getUTCFullYear())}`;
      const tag = conn.nextTag();
      const r = await conn.command(tag, `UID SEARCH SINCE ${day}`);
      if (r.status !== "OK") throw new NetError("protocol", `UID SEARCH (date) refused: ${r.shown}`);
      return uidsFromSearch(r.untagged);
    },

    async uidSearchHeader(field, value) {
      if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(field) || !isSearchableValue(value)) return [];
      const tag = conn.nextTag();
      const r = await conn.command(tag, `UID SEARCH HEADER ${field} ${quoteArg(value)}`);
      if (r.status !== "OK") throw new NetError("protocol", `UID SEARCH (header) refused: ${r.shown}`);
      return uidsFromSearch(r.untagged);
    },

    async uidFetchMessageIds(uids) {
      const out = new Map<number, string | null>();
      for (const batch of chunk(uids, HEADER_BATCH)) {
        if (batch.length === 0) continue;
        const tag = conn.nextTag();
        const r = await conn.command(tag, `UID FETCH ${buildUidSet(batch)} (BODY.PEEK[HEADER.FIELDS (MESSAGE-ID)])`);
        if (r.status !== "OK") throw new NetError("protocol", `UID FETCH (header) refused: ${r.shown}`);
        for (const resp of r.untagged) {
          const list = resp.items.find((i) => i.kind === "list");
          if (list?.kind !== "list") continue;
          const uidText = findAtomValue(list.items, "UID");
          const bytes = firstLiteral(list.items);
          if (!uidText || !bytes) continue;
          out.set(Number(uidText), messageIdFromHeader(bytes));
        }
      }
      return out;
    },

    async uidFetchFlags(uids) {
      const out = new Map<number, string[]>();
      if (uids.length === 0) return out;
      for (const batch of chunk(uids, HEADER_BATCH)) {
        const tag = conn.nextTag();
        const r = await conn.command(tag, `UID FETCH ${buildUidSet(batch)} (UID FLAGS)`);
        if (r.status !== "OK") throw new NetError("protocol", `UID FETCH (flags) refused: ${r.shown}`);
        for (const resp of r.untagged) {
          const list = resp.items.find((i) => i.kind === "list");
          if (list?.kind !== "list") continue;
          const uid = Number(findAtomValue(list.items, "UID"));
          // An unsolicited FETCH without FLAGS says nothing about the flags.
          if (!Number.isSafeInteger(uid) || uid <= 0 || !list.items.some((i) => i.kind === "atom" && i.value.toUpperCase() === "FLAGS")) continue;
          out.set(uid, flagsFrom(list.items));
        }
      }
      return out;
    },

    async uidFetchHeaders(uids) {
      const out = new Map<number, ImapHeaderRow>();
      if (uids.length === 0) return out;
      for (const batch of chunk(uids, HEADER_BATCH)) {
        const tag = conn.nextTag();
        const r = await conn.command(
          tag,
          `UID FETCH ${buildUidSet(batch)} (FLAGS BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID)])`,
        );
        if (r.status !== "OK") throw new NetError("protocol", `UID FETCH (header list) refused: ${r.shown}`);
        for (const resp of r.untagged) {
          const list = resp.items.find((i) => i.kind === "list");
          if (list?.kind !== "list") continue;
          const uidText = findAtomValue(list.items, "UID");
          const header = firstLiteral(list.items);
          if (!uidText || !header) continue;
          const uid = Number(uidText);
          if (!Number.isSafeInteger(uid) || uid <= 0) continue;
          out.set(uid, { uid, flags: flagsFrom(list.items), header });
        }
      }
      return out;
    },

    async uidFetchThreadHeaders(uids) {
      const out = new Map<number, Uint8Array>();
      for (const batch of chunk(uids, HEADER_BATCH)) {
        const tag = conn.nextTag();
        const r = await conn.command(
          tag,
          `UID FETCH ${buildUidSet(batch)} (BODY.PEEK[HEADER.FIELDS (FROM SUBJECT DATE MESSAGE-ID IN-REPLY-TO REFERENCES)])`,
        );
        if (r.status !== "OK") throw new NetError("protocol", `UID FETCH (thread headers) refused: ${r.shown}`);
        for (const resp of r.untagged) {
          const list = resp.items.find((i) => i.kind === "list");
          if (list?.kind !== "list") continue;
          const uid = Number(findAtomValue(list.items, "UID"));
          const header = firstLiteral(list.items);
          if (!Number.isSafeInteger(uid) || uid <= 0 || !header) continue;
          out.set(uid, header);
        }
      }
      return out;
    },

    async uidFetchBody(uid) {
      const tag = conn.nextTag();
      // The one message body is the one literal of this command.
      const r = await conn.command(tag, `UID FETCH ${String(uid)} (BODY.PEEK[])`, undefined, conn.oneLiteral());
      if (r.status !== "OK") throw new NetError("protocol", `UID FETCH (body) refused: ${r.shown}`);
      for (const resp of r.untagged) {
        const list = resp.items.find((i) => i.kind === "list");
        if (list?.kind !== "list") continue;
        // Compare numerically: a string comparison would not see "007" as 7.
        if (Number(findAtomValue(list.items, "UID")) !== uid) continue;
        const bytes = firstLiteral(list.items);
        if (bytes) return bytes;
      }
      return null;
    },

    async append(mailbox, bytes, flags) {
      const tag = conn.nextTag();
      for (const flag of flags ?? []) {
        assertNoCrlf(flag, "flag");
        if (!FLAG.test(flag)) throw new NetError("protocol", "flag is neither a system flag nor a keyword");
      }
      const flagPart = flags && flags.length > 0 ? ` (${flags.join(" ")})` : "";
      const r = await conn.commandWithLiteral(
        tag,
        `APPEND ${quoteArg(encodeMailboxArg(mailbox))}${flagPart} {${String(bytes.byteLength)}}`,
        bytes,
      );
      if (r.status === "OK") return { ok: true };
      // TRYCREATE answers a missing folder; any other NO/BAD has another reason (quota, rights).
      const missing = r.status === "NO" && /TRYCREATE|does\s*n.?t exist|unknown mailbox/i.test(r.text);
      return { ok: false, code: missing ? "folder-missing" : "protocol", detail: r.shown };
    },

    async logout() {
      try {
        await conn.command(conn.nextTag(), "LOGOUT");
      } catch {
        /* A failed LOGOUT has no consequence, the connection is closed anyway. */
      } finally {
        if (!conn.transport.closed) await conn.transport.close().catch(() => undefined);
      }
    },
  };
}

function makeWriteSession(conn: Connection, capabilities: string[]): ImapWriteSession {
  const reading = makeReadSession(conn, capabilities);
  return {
    ...reading,

    async select(mailbox) {
      const tag = conn.nextTag();
      const r = await conn.command(tag, `SELECT ${quoteArg(encodeMailboxArg(mailbox))}`);
      if (r.status === "NO") return { ok: false, code: "folder-missing", detail: r.shown };
      if (r.status !== "OK") return { ok: false, code: "protocol", detail: r.shown };
      const uidValidity = bracketNumber(r.untagged, "UIDVALIDITY");
      if (uidValidity === null) return { ok: false, code: "protocol", detail: "no UIDVALIDITY in the SELECT response" };
      return { ok: true, uidValidity, exists: existsFrom(r.untagged) };
    },

    async uidMove(uid, target) {
      // Check first and send NOTHING: without MOVE there is no safe way. The COPY+STORE+EXPUNGE fallback is deliberately absent, a
      // UID-less EXPUNGE removes messages others marked.
      if (!capabilities.includes("MOVE")) {
        return { ok: false, code: "unsupported", detail: "the server does not announce MOVE" };
      }
      const tag = conn.nextTag();
      const r = await conn.command(tag, `UID MOVE ${String(uid)} ${quoteArg(encodeMailboxArg(target))}`);
      if (r.status !== "OK") return { ok: false, code: "protocol", detail: r.shown };

      // RFC 6851 § 3.3: a UID that matches nothing gives OK, only COPYUID or an EXPUNGE line prove the move.
      const copyUid = /\[COPYUID\s/i.test(r.text);
      const expunged = r.untagged.some((u) => /^\d+\s+EXPUNGE\b/i.test(u.text));
      if (!copyUid && !expunged) {
        return { ok: false, code: "gone", detail: "the UID is gone, sync again" };
      }
      return { ok: true };
    },

    async uidCopy(uid, target) {
      // A UID that cannot be one sends no command.
      if (!Number.isSafeInteger(uid) || uid <= 0) return { ok: false, code: "gone", detail: "not a valid UID" };
      const tag = conn.nextTag();
      const r = await conn.command(tag, `UID COPY ${String(uid)} ${quoteArg(encodeMailboxArg(target))}`);
      if (r.status !== "OK") {
        const missing = r.status === "NO" && /TRYCREATE|does\s*n.?t exist|unknown mailbox/i.test(r.text);
        return { ok: false, code: missing ? "folder-missing" : "protocol", detail: r.shown };
      }
      // A UID without a match gives OK. With UIDPLUS (RFC 4315) only COPYUID proves a copy; without it OK counts.
      if (capabilities.includes("UIDPLUS") && !/\[COPYUID\s/i.test(r.text)) {
        return { ok: false, code: "gone", detail: "the UID is gone" };
      }
      return { ok: true };
    },
  };
}

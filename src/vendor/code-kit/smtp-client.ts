// vendored from code-kit@0.145.0, src/ts/pure/smtp-client.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/** SMTP submission (RFC 5321) as a state machine over a `SocketTransport`: greeting, EHLO, optional STARTTLS, AUTH PLAIN, MAIL FROM,
 *  RCPT TO per recipient, DATA, QUIT; {@link smtpProbe} stops after AUTH. Read timeouts are the transport's.
 *
 *  Origin (Welle 48, D36): mailstone `core/smtp/{client,dotstuff}.ts`, the only carrier. Changed against the source:
 *  - a sender or recipient that is no mail address is refused before connecting (it added command lines or parameters);
 *  - a failing QUIT after an accepted message no longer reports a failure (a retry sent the mail twice);
 *  - a reply that is only a code (`250`, allowed by RFC 5321 § 4.2) was a protocol error, after DATA also with a second send;
 *  - a multi-line reply without end grew without limit, now {@link MAX_SMTP_REPLY_LINES};
 *  - the password and the SASL token are masked in the log and every `detail` (a server that echoes a command leaked them);
 *  - `dotStuff` fills a typed array instead of a `number[]` (memory on large attachments) and turns bare CR and LF into CRLF;
 *  - the EHLO name is the option `clientName`, error texts are English.
 *  Pure: the socket is a port. */
import { escapeRegExp } from "./regexp-escape";
import { utf8ToBase64 } from "./data-url";
import { isMailAddress } from "./mail-headers";
import { NetError, type NetErrorCode, type SocketTransport, type TlsMode } from "./socket-transport";

/** Upper bound of the lines of one reply. */
export const MAX_SMTP_REPLY_LINES = 1000;

const LF = 0x0a;
const DOT = 0x2e;
const CR = 0x0d;

/** Passes `message` to `emit` as SMTP wants it on the wire: bare CR and bare LF become CRLF (RFC 5321 § 2.3.8, or a server that
 *  takes them for line ends would see an end marker inside the message), a line that starts with `.` gets a second one, and the
 *  last line ends in CRLF. */
function stuffed(message: Uint8Array, emit: (byte: number) => void): void {
  let atLineStart = true;
  let ended = false;
  for (let i = 0; i < message.length; i++) {
    const byte = message[i] ?? 0;
    ended = byte === CR || byte === LF;
    if (ended) {
      if (byte === CR && message[i + 1] === LF) i++;
      emit(CR);
      emit(LF);
    } else {
      if (atLineStart && byte === DOT) emit(DOT);
      emit(byte);
    }
    atLineStart = ended;
  }
  if (!ended) {
    emit(CR);
    emit(LF);
  }
}

/** SMTP dot stuffing (RFC 5321 § 4.5.2) on bytes, see {@link stuffed}. Linear. */
export function dotStuff(message: Uint8Array): Uint8Array {
  let size = 0;
  stuffed(message, () => size++);
  const out = new Uint8Array(size);
  let at = 0;
  stuffed(message, (byte) => (out[at++] = byte));
  return out;
}

export type SmtpErrorCode = "tls-required" | "auth" | "sender-rejected" | "recipient-rejected" | "data-rejected" | "protocol" | NetErrorCode;

export interface SmtpSendOptions {
  host: string;
  port: number;
  /** `"none"` is only meant for a local fake server; together with `allowInsecureAuth` on a loopback host. */
  tls: TlsMode;
  username: string;
  password: string;
  /** Envelope sender (MAIL FROM); empty is the null sender. */
  from: string;
  recipients: string[];
  message: Uint8Array;
  timeoutMs?: number;
  /** Receives every protocol line (client "C: ", server "S: "). AUTH PLAIN is masked. */
  log?: (line: string) => void;
  /** Allows AUTH PLAIN over an unencrypted connection. Set it only for `tls: "none"` on a loopback host, never from a settings UI. */
  allowInsecureAuth?: boolean;
  /** Name sent with EHLO, default `"localhost"`. */
  clientName?: string;
}

export type SmtpSendResult = { ok: true; response: string; rejected?: string[] } | { ok: false; code: SmtpErrorCode; detail: string; rejected?: string[] };

/** Connection and login of `smtpSend` without envelope and message: the probe goes up to AUTH, never MAIL FROM. */
export type SmtpProbeOptions = Omit<SmtpSendOptions, "from" | "recipients" | "message">;
export type SmtpProbeResult = { ok: true; capabilities: string[] } | { ok: false; code: SmtpErrorCode; detail: string };

const DEFAULT_TIMEOUT_MS = 30000;

/** `lines` have secrets masked (they reach errors and results), `raw` is what the dialogue reads. */
interface SmtpResponse {
  code: number;
  lines: string[];
  raw: string[];
}

type Log = ((line: string) => void) | undefined;

async function readResponse(t: SocketTransport, log?: Log, redact: (text: string) => string = (x) => x): Promise<SmtpResponse | { protocolError: string }> {
  const lines: string[] = [];
  const raw: string[] = [];
  let code: number | undefined;
  for (;;) {
    const line = await t.readLine();
    log?.(`S: ${redact(line)}`);
    const match = /^(\d{3})(?:([ -]).*)?$/.exec(line);
    if (!match) return { protocolError: `unexpected reply line: ${redact(line)}` };
    lines.push(redact(line));
    raw.push(line);
    // All lines of one reply carry the same code (RFC 5321 § 4.2.1); a mix would let the last line overrule a refusal.
    code ??= Number(match[1]);
    if (Number(match[1]) !== code) return { protocolError: `reply codes differ: ${lines.join(" | ")}` };
    if (match[2] !== "-") return { code, lines, raw };
    if (lines.length >= MAX_SMTP_REPLY_LINES) return { protocolError: `more than ${String(MAX_SMTP_REPLY_LINES)} reply lines` };
  }
}

async function send(t: SocketTransport, line: string, log?: Log, maskedLog?: string): Promise<void> {
  log?.(`C: ${maskedLog ?? line}`);
  await t.write(`${line}\r\n`);
}

/** After the message is accepted or the test is done, a failing QUIT changes nothing. */
async function quit(t: SocketTransport, log: Log | undefined, redact: (text: string) => string): Promise<void> {
  try {
    await send(t, "QUIT", log);
    await readResponse(t, log, redact);
  } catch {
    /* ignored */
  }
}

/** Masks the password and the SASL token of these options. */
function redactor(opts: { username: string; password: string }): (text: string) => string {
  const secrets = [utf8ToBase64(`\0${opts.username}\0${opts.password}`), opts.password].filter((v) => v.length > 0);
  return (text) => secrets.reduce((out, secret) => out.replace(new RegExp(escapeRegExp(secret), "gi"), "****"), text);
}

/** A reason to refuse the envelope, `null` when it is fine. Anything but a plain address would add command lines or parameters;
 *  the empty sender is the null sender. */
function envelopeError(from: string, recipients: readonly string[]): SmtpSendResult | null {
  if (from !== "" && !isMailAddress(from)) return fail("sender-rejected", "the sender is not a mail address");
  const rejected = recipients.filter((v) => !isMailAddress(v));
  return rejected.length > 0 ? fail("recipient-rejected", "a recipient is not a mail address", rejected) : null;
}

function fail(code: SmtpErrorCode, detail: string, rejected?: string[]): SmtpSendResult {
  return rejected ? { ok: false, code, detail, rejected } : { ok: false, code, detail };
}

export async function smtpSend(transport: SocketTransport, opts: SmtpSendOptions): Promise<SmtpSendResult> {
  const refused = envelopeError(opts.from, opts.recipients);
  try {
    if (refused) return refused;
    return await runDialog(transport, opts);
  } catch (e) {
    if (e instanceof NetError) return fail(e.code, e.message);
    throw e;
  } finally {
    if (!transport.closed) await transport.close().catch(() => undefined);
  }
}

/** Connect, greeting, EHLO, optional STARTTLS (with a second EHLO), AUTH PLAIN. On success the EHLO lines after an upgrade. */
async function connectEhloAuth(transport: SocketTransport, opts: SmtpProbeOptions): Promise<{ capabilities: string[] } | { result: SmtpSendResult }> {
  const log = opts.log;
  const redact = redactor(opts);
  const clientName = opts.clientName ?? "localhost";
  if (/[\s\0]/.test(clientName)) return { result: fail("protocol", "the client name contains whitespace") };
  await transport.connect({
    host: opts.host,
    port: opts.port,
    tls: opts.tls,
    timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });

  const greeting = await readResponse(transport, log, redact);
  if ("protocolError" in greeting) return { result: fail("protocol", greeting.protocolError) };
  if (greeting.code !== 220) return { result: fail("protocol", `greeting is not 220: ${greeting.lines.join(" | ")}`) };

  let capabilities = await ehlo(transport, clientName, log, redact);
  if ("result" in capabilities) return capabilities;

  if (opts.tls === "starttls") {
    if (!capabilities.raw.some((l) => /^250[ -]STARTTLS/i.test(l))) {
      return { result: fail("tls-required", "the server does not offer STARTTLS") };
    }
    await send(transport, "STARTTLS", log);
    const starttlsResponse = await readResponse(transport, log, redact);
    if ("protocolError" in starttlsResponse) return { result: fail("protocol", starttlsResponse.protocolError) };
    if (starttlsResponse.code !== 220) return { result: fail("tls-required", `STARTTLS refused: ${starttlsResponse.lines.join(" | ")}`) };
    await transport.upgradeTls();
    capabilities = await ehlo(transport, clientName, log, redact);
    if ("result" in capabilities) return capabilities;
  }

  if (!transport.secure && !opts.allowInsecureAuth) {
    return { result: fail("tls-required", "no plain text authentication without TLS") };
  }

  const authToken = utf8ToBase64(`\0${opts.username}\0${opts.password}`);
  await send(transport, `AUTH PLAIN ${authToken}`, log, "AUTH PLAIN ****");
  const authResponse = await readResponse(transport, log, redact);
  if ("protocolError" in authResponse) return { result: fail("protocol", authResponse.protocolError) };
  if (authResponse.code !== 235) return { result: fail("auth", authResponse.lines.join(" | ")) };

  return { capabilities: capabilities.lines };
}

async function runDialog(transport: SocketTransport, opts: SmtpSendOptions): Promise<SmtpSendResult> {
  const log = opts.log;
  const redact = redactor(opts);
  const dial = await connectEhloAuth(transport, opts);
  if ("result" in dial) return dial.result;

  await send(transport, `MAIL FROM:<${opts.from}>`, log);
  const mailResponse = await readResponse(transport, log, redact);
  if ("protocolError" in mailResponse) return fail("protocol", mailResponse.protocolError);
  if (mailResponse.code !== 250) return fail("sender-rejected", mailResponse.lines.join(" | "));

  const rejected: string[] = [];
  let accepted = 0;
  for (const recipient of opts.recipients) {
    await send(transport, `RCPT TO:<${recipient}>`, log);
    const rcptResponse = await readResponse(transport, log, redact);
    if ("protocolError" in rcptResponse) return fail("protocol", rcptResponse.protocolError);
    if (rcptResponse.code === 250 || rcptResponse.code === 251) {
      accepted += 1;
    } else {
      rejected.push(recipient);
    }
  }
  if (accepted === 0) {
    return fail("recipient-rejected", `all recipients refused: ${rejected.join(", ")}`, rejected);
  }

  await send(transport, "DATA", log);
  const dataResponse = await readResponse(transport, log, redact);
  if ("protocolError" in dataResponse) return fail("protocol", dataResponse.protocolError);
  if (dataResponse.code !== 354) return fail("data-rejected", dataResponse.lines.join(" | "));

  const body = dotStuff(opts.message);
  log?.("C: (message)");
  await transport.write(body);
  await send(transport, ".", log);
  const finalResponse = await readResponse(transport, log, redact);
  if ("protocolError" in finalResponse) return fail("protocol", finalResponse.protocolError);
  if (finalResponse.code !== 250) return fail("data-rejected", finalResponse.lines.join(" | "));

  await quit(transport, log, redact);

  const response = finalResponse.lines[finalResponse.lines.length - 1] ?? "";
  return rejected.length > 0 ? { ok: true, response, rejected } : { ok: true, response };
}

/** Connection test: the dialogue of `smtpSend` up to AUTH, then QUIT. `capabilities` are the EHLO lines after a STARTTLS upgrade. */
export async function smtpProbe(transport: SocketTransport, opts: SmtpProbeOptions): Promise<SmtpProbeResult> {
  try {
    const dial = await connectEhloAuth(transport, opts);
    // A "result" comes from `fail()` only (always `ok: false`); success carries "capabilities".
    if ("result" in dial && !dial.result.ok) return { ok: false, code: dial.result.code, detail: dial.result.detail };
    if ("result" in dial) return { ok: false, code: "protocol", detail: "unexpected dialogue state" };
    await quit(transport, opts.log, redactor(opts));
    return { ok: true, capabilities: dial.capabilities };
  } catch (e) {
    if (e instanceof NetError) return { ok: false, code: e.code, detail: e.message };
    throw e;
  } finally {
    if (!transport.closed) await transport.close().catch(() => undefined);
  }
}

async function ehlo(t: SocketTransport, clientName: string, log: Log, redact: (text: string) => string): Promise<SmtpResponse | { result: SmtpSendResult }> {
  await send(t, `EHLO ${clientName}`, log);
  const response = await readResponse(t, log, redact);
  if ("protocolError" in response) return { result: fail("protocol", response.protocolError) };
  if (response.code !== 250) return { result: fail("protocol", `EHLO refused: ${response.lines.join(" | ")}`) };
  return response;
}

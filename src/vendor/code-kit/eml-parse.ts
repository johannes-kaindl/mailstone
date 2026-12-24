// vendored from code-kit@0.140.0, src/ts/pure/eml-parse.ts — do not hand-edit; re-vendor via tools/sync-kit.sh
/**
 * Reads an `.eml` into one normalised shape. The MIME parser is a port: its result has the shape of `postal-mime`'s, so a consumer
 * passes `(bytes) => PostalMime.parse(bytes, { attachmentEncoding: "arraybuffer" })`.
 *
 * Moved from mailstone `core/mime/{parse,types}.ts` (Welle 48, D35). Everything in the result is foreign data: names are not safe
 * file names, `html` is not safe markup.
 */
import { fallbackId, normalizeMessageId, splitReferences, type MailAddress } from "./mail-headers";

export interface MailAttachmentMeta {
  name: string;
  type: string;
  size: number;
  contentId?: string;
  inline: boolean;
  /** Unique key of this attachment within the mail: the contentId where there is one and it is still free, else "<index>:<name>".
   *  Two attachments can carry the same file name, so fetch the bytes from `attachmentData` by this key, never by `name`. */
  key: string;
}

export interface ParsedMail {
  /** Normalised Message-ID, or `noid-<sha256[:32]>`. */
  id: string;
  messageIdRaw: string | null;
  inReplyTo: string | null;
  references: string[];
  from: MailAddress | null;
  to: MailAddress[];
  cc: MailAddress[];
  subject: string;
  /** From the `Date` header; `null` when it cannot be read. */
  date: Date | null;
  text: string | null;
  html: string | null;
  attachments: MailAttachmentMeta[];
  attachmentData: Map<string, Uint8Array>;
  rawSize: number;
}

export interface RawEmlAddress {
  name?: string;
  address?: string;
  group?: { name?: string; address?: string }[];
}

export interface RawEmlAttachment {
  filename?: string | null;
  mimeType: string;
  disposition?: string | null;
  related?: boolean;
  contentId?: string;
  content: ArrayBuffer | Uint8Array | string;
}

export interface RawEml {
  messageId?: string;
  date?: string;
  inReplyTo?: string;
  references?: string;
  from?: RawEmlAddress;
  to?: RawEmlAddress[];
  cc?: RawEmlAddress[];
  subject?: string;
  text?: string;
  html?: string;
  attachments: RawEmlAttachment[];
}

export type EmlParser = (bytes: Uint8Array) => Promise<RawEml>;

function flat(list: RawEmlAddress[]): MailAddress[] {
  const out: MailAddress[] = [];
  for (const a of list) {
    if (a.group) for (const g of a.group) out.push({ name: g.name ?? "", address: g.address ?? "" });
    else if (a.address) out.push({ name: a.name ?? "", address: a.address });
  }
  return out;
}

function bytesOf(c: RawEmlAttachment["content"]): Uint8Array {
  if (c instanceof Uint8Array) return c;
  return typeof c === "string" ? new TextEncoder().encode(c) : new Uint8Array(c);
}

export async function parseEml(bytes: Uint8Array, parser: EmlParser): Promise<ParsedMail> {
  const e = await parser(bytes);
  const from = flat(e.from ? [e.from] : [])[0] ?? null;
  const dateIso = e.date ?? "";
  const date = dateIso ? new Date(dateIso) : null;
  const attachments: MailAttachmentMeta[] = [];
  const attachmentData = new Map<string, Uint8Array>();
  e.attachments.forEach((a, index) => {
    const data = bytesOf(a.content);
    const contentId = a.contentId ? (normalizeMessageId(a.contentId) ?? undefined) : undefined;
    const inline = a.disposition === "inline" || a.related === true || !!contentId;
    const name = a.filename ?? (contentId ? `inline-${contentId}` : `attachment-${index + 1}`);
    // TNEF (Exchange): one type, so that a renderer recognises it; never unpacked.
    const type = a.mimeType === "application/ms-tnef" || name.toLowerCase() === "winmail.dat" ? "application/ms-tnef" : a.mimeType;
    // The contentId stays the key where it is free (inline images are looked up by it). A sender can repeat it, or write one that
    // reads like "<index>:<name>"; a taken key would overwrite the bytes of the earlier attachment.
    let key = contentId ?? `${index}:${name}`;
    if (attachmentData.has(key)) key = `${index}:${name}`;
    while (attachmentData.has(key)) key = `${index}:${key}`;
    const meta: MailAttachmentMeta = { name, type, size: data.byteLength, inline, key };
    if (contentId) meta.contentId = contentId;
    attachments.push(meta);
    attachmentData.set(key, data);
  });
  return {
    id: normalizeMessageId(e.messageId) ?? fallbackId(dateIso, from?.address ?? "", e.subject ?? ""),
    messageIdRaw: e.messageId ?? null,
    inReplyTo: normalizeMessageId(e.inReplyTo),
    references: splitReferences(e.references),
    from,
    to: flat(e.to ?? []),
    cc: flat(e.cc ?? []),
    subject: e.subject ?? "",
    date: date && !Number.isNaN(date.getTime()) ? date : null,
    text: e.text ?? null,
    html: e.html ?? null,
    attachments,
    attachmentData,
    rawSize: bytes.byteLength,
  };
}

import {
  computeSha256Hex,
  decodeBase64Strict,
  utf8Decode,
  utf8Encode,
} from './crypto.js';
import {
  DEFAULT_MAX_HTML_BYTES,
  sanitizeMailHtml,
  type SanitizedMailHtml,
  type SanitizeMailHtmlOptions,
} from './messages.js';

export const DEFAULT_MAX_EML_BYTES = 25 * 1024 * 1024;
export const DEFAULT_MAX_EML_PARTS = 64;
export const DEFAULT_MAX_EML_DEPTH = 12;
export const DEFAULT_MAX_EML_HEADERS = 256;

export interface ParseEmlOptions {
  maxBytes?: number;
  maxParts?: number;
  maxDepth?: number;
  maxHeaders?: number;
  sanitizeOptions?: SanitizeMailHtmlOptions;
}

export interface ParsedEmlAttachment {
  id: string;
  filename: string;
  declaredMimeType: string;
  contentId: string | null;
  isInline: boolean;
  sizeBytes: number;
  sha256: string;
  bytes: Uint8Array;
}

export interface ParsedEmlMessage {
  headers: ReadonlyMap<string, readonly string[]>;
  messageId: string | null;
  inReplyTo: string | null;
  references: readonly string[];
  threadKey: string;
  subject: string;
  from: string;
  to: readonly string[];
  cc: readonly string[];
  date: string | null;
  textBody: string;
  rawHtmlBody: string;
  htmlPreview: SanitizedMailHtml;
  attachments: readonly ParsedEmlAttachment[];
  inlineByCid: ReadonlyMap<string, ParsedEmlAttachment>;
  truncated: boolean;
}

export class EmlParseError extends Error {
  readonly code: 'budget_exceeded' | 'malformed_eml';

  constructor(code: 'budget_exceeded' | 'malformed_eml', message: string) {
    super(message);
    this.name = 'EmlParseError';
    this.code = code;
  }
}

function decodeQuotedPrintableBytes(input: string, underscoreAsSpace = false): Uint8Array {
  const bytes: number[] = [];
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (underscoreAsSpace && ch === '_') {
      bytes.push(0x20);
      continue;
    }
    if (ch === '=') {
      if (input[i + 1] === '\r' && input[i + 2] === '\n') {
        i += 2;
        continue;
      }
      if (input[i + 1] === '\n') {
        i += 1;
        continue;
      }
      const hex = input.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    const code = input.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else {
      const encoded = utf8Encode(ch);
      for (const b of encoded) {
        bytes.push(b);
      }
    }
  }
  return new Uint8Array(bytes);
}

/**
 * Decode RFC 2047 encoded-words (`=?charset?Q|B?encoded?=`), collapsing linear whitespace
 * between adjacent encoded-words per RFC 2047 Section 6.2.
 */
export function decodeRfc2047Words(input: string): string {
  const collapsed = input.replace(/(\?=)[ \t]+(=\?)/g, '$1$2');
  return collapsed.replace(
    /=\?([^?\s]+)\?([bBqQ])\?([^?]*)\?=/g,
    (full: string, charset: string, encoding: string, text: string): string => {
      const enc = encoding.toUpperCase();
      if (enc === 'B') {
        const decoded = decodeBase64Strict(text, 1024 * 1024);
        return decoded ? utf8Decode(decoded, charset) : full;
      }
      if (enc === 'Q') {
        return utf8Decode(decodeQuotedPrintableBytes(text, true), charset);
      }
      return full;
    },
  );
}

function splitHeaderAndBody(raw: string): { headerBlock: string; body: string } {
  const crlfSplit = raw.indexOf('\r\n\r\n');
  const lfSplit = raw.indexOf('\n\n');
  if (crlfSplit >= 0 && (lfSplit < 0 || crlfSplit < lfSplit)) {
    return {
      headerBlock: raw.slice(0, crlfSplit),
      body: raw.slice(crlfSplit + 4),
    };
  }
  if (lfSplit >= 0) {
    return {
      headerBlock: raw.slice(0, lfSplit),
      body: raw.slice(lfSplit + 2),
    };
  }
  return { headerBlock: raw, body: '' };
}

function parseHeaders(headerBlock: string, maxHeaders: number): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const lines = headerBlock.split(/\r?\n/);
  const unfolded: string[] = [];

  for (const line of lines) {
    if (line === '') {
      continue;
    }
    if ((line.startsWith(' ') || line.startsWith('\t')) && unfolded.length > 0) {
      unfolded[unfolded.length - 1] += ' ' + line.trim();
    } else {
      if (unfolded.length >= maxHeaders) {
        break;
      }
      unfolded.push(line);
    }
  }

  for (const entry of unfolded) {
    const colon = entry.indexOf(':');
    if (colon <= 0) {
      continue;
    }
    const name = entry.slice(0, colon).trim().toLowerCase();
    const value = entry.slice(colon + 1).trim();
    if (name === '') {
      continue;
    }
    const existing = map.get(name);
    if (existing) {
      existing.push(value);
    } else {
      map.set(name, [value]);
    }
  }

  return map;
}

interface ParsedParameterizedHeader {
  value: string;
  params: Map<string, string>;
}

function parseParameterizedHeader(raw: string): ParsedParameterizedHeader {
  const params = new Map<string, string>();
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  let escapeNext = false;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i]!;
    if (escapeNext) {
      current += ch;
      escapeNext = false;
      continue;
    }
    if (ch === '\\' && inQuotes) {
      escapeNext = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      continue;
    }
    if (ch === ';' && !inQuotes) {
      parts.push(current.trim());
      current = '';
      continue;
    }
    current += ch;
  }
  if (current.trim() !== '') {
    parts.push(current.trim());
  }

  const value = (parts[0] ?? '').toLowerCase();
  for (let i = 1; i < parts.length; i++) {
    const segment = parts[i]!;
    const eq = segment.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    const key = segment.slice(0, eq).trim().toLowerCase();
    const val = segment.slice(eq + 1).trim();
    params.set(key, val);
  }

  return { value, params };
}

function decodeRfc2231Value(raw: string): string {
  const match = /^([^']*)'[^']*'(.*)$/.exec(raw);
  if (!match) {
    return decodeRfc2047Words(raw);
  }
  const charset = match[1] || 'utf-8';
  const encoded = match[2]!;
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === '%' && /^[0-9a-fA-F]{2}$/.test(encoded.slice(i + 1, i + 3))) {
      bytes.push(Number.parseInt(encoded.slice(i + 1, i + 3), 16));
      i += 2;
    } else {
      bytes.push(encoded.charCodeAt(i) & 0xff);
    }
  }
  return utf8Decode(new Uint8Array(bytes), charset);
}

function extractFilename(
  disposition: ParsedParameterizedHeader,
  contentType: ParsedParameterizedHeader,
): string | null {
  const rawStar = disposition.params.get('filename*') ?? contentType.params.get('name*');
  if (rawStar) {
    return decodeRfc2231Value(rawStar);
  }
  const rawPlain = disposition.params.get('filename') ?? contentType.params.get('name');
  if (rawPlain) {
    return decodeRfc2047Words(rawPlain);
  }
  return null;
}

function decodeTransferBody(body: string, transferEncoding: string, maxBytes: number): Uint8Array {
  const enc = transferEncoding.trim().toLowerCase();
  if (enc === 'base64') {
    const decoded = decodeBase64Strict(body, maxBytes);
    if (decoded !== null) {
      return decoded;
    }
    // Lenient fallback for slightly ragged line padding within budget
    const stripped = body.replace(/[^A-Za-z0-9+/=]/g, '');
    const padMissing = (4 - (stripped.length % 4)) % 4;
    const padded = stripped + '='.repeat(padMissing);
    const retry = decodeBase64Strict(padded, maxBytes);
    return retry ?? new Uint8Array(0);
  }
  if (enc === 'quoted-printable') {
    return decodeQuotedPrintableBytes(body, false);
  }
  return utf8Encode(body);
}

function splitMultipartBody(body: string, boundary: string): string[] {
  const delimiter = `--${boundary}`;
  const closing = `--${boundary}--`;
  const lines = body.split(/\r?\n/);
  const parts: string[] = [];
  let current: string[] | null = null;

  for (const line of lines) {
    const trimmed = line.trimEnd();
    if (trimmed === closing) {
      if (current !== null) {
        parts.push(current.join('\r\n'));
      }
      break;
    }
    if (trimmed === delimiter) {
      if (current !== null) {
        parts.push(current.join('\r\n'));
      }
      current = [];
      continue;
    }
    if (current !== null) {
      current.push(line);
    }
  }

  return parts;
}

function parseAddressList(values: readonly string[] | undefined): string[] {
  if (!values || values.length === 0) {
    return [];
  }
  const out: string[] = [];
  for (const headerVal of values) {
    const decoded = decodeRfc2047Words(headerVal);
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < decoded.length; i++) {
      const ch = decoded[i]!;
      if (ch === '"') {
        inQuotes = !inQuotes;
        current += ch;
      } else if (ch === ',' && !inQuotes) {
        const trimmed = current.trim();
        if (trimmed !== '') out.push(trimmed);
        current = '';
      } else {
        current += ch;
      }
    }
    const tail = current.trim();
    if (tail !== '') out.push(tail);
  }
  return out;
}

function normalizeMessageIdToken(raw: string | undefined): string | null {
  if (!raw) {
    return null;
  }
  const match = /<([^<>\s]+)>/.exec(raw);
  if (match) {
    return match[1]!.trim();
  }
  const trimmed = raw.trim();
  return trimmed === '' ? null : trimmed;
}

function extractMessageIds(values: readonly string[] | undefined): string[] {
  if (!values || values.length === 0) {
    return [];
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  const re = /<([^<>\s]+)>/g;
  for (const raw of values) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) !== null) {
      const id = m[1]!.trim();
      if (id !== '' && !seen.has(id)) {
        seen.add(id);
        ids.push(id);
      }
    }
  }
  return ids;
}

/**
 * Bounded RFC 5322 / MIME `.eml` parser.
 * Browser-safe and Node-safe; enforces byte, part, header, and nesting depth budgets.
 */
export function parseEml(
  input: string | Uint8Array,
  options: ParseEmlOptions = {},
): ParsedEmlMessage {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_EML_BYTES;
  const maxParts = options.maxParts ?? DEFAULT_MAX_EML_PARTS;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_EML_DEPTH;
  const maxHeaders = options.maxHeaders ?? DEFAULT_MAX_EML_HEADERS;

  const rawBytes = typeof input === 'string' ? utf8Encode(input) : input;
  if (rawBytes.byteLength > maxBytes) {
    throw new EmlParseError(
      'budget_exceeded',
      `EML payload (${rawBytes.byteLength} bytes) exceeds maximum allowed size (${maxBytes} bytes)`,
    );
  }

  const rawText = typeof input === 'string' ? input : utf8Decode(input);
  const { headerBlock, body } = splitHeaderAndBody(rawText);
  const headers = parseHeaders(headerBlock, maxHeaders);

  const textParts: string[] = [];
  const htmlParts: string[] = [];
  const attachments: ParsedEmlAttachment[] = [];
  const inlineByCid = new Map<string, ParsedEmlAttachment>();
  const state = { partCount: 0, truncated: false };

  const walkEntity = (
    entityHeaders: Map<string, string[]>,
    entityBody: string,
    depth: number,
  ): void => {
    if (depth > maxDepth || state.partCount >= maxParts) {
      state.truncated = true;
      return;
    }
    state.partCount++;

    const ctRaw = entityHeaders.get('content-type')?.[0] ?? 'text/plain; charset=utf-8';
    const cdRaw = entityHeaders.get('content-disposition')?.[0] ?? '';
    const cteRaw = entityHeaders.get('content-transfer-encoding')?.[0] ?? '7bit';
    const cidRaw = entityHeaders.get('content-id')?.[0];

    const contentType = parseParameterizedHeader(ctRaw);
    const disposition = parseParameterizedHeader(cdRaw);
    const mime = contentType.value || 'text/plain';
    const charset = contentType.params.get('charset') ?? 'utf-8';

    if (mime.startsWith('multipart/')) {
      const boundary = contentType.params.get('boundary');
      if (!boundary) {
        return;
      }
      const subParts = splitMultipartBody(entityBody, boundary);
      for (const subRaw of subParts) {
        if (state.partCount >= maxParts) {
          state.truncated = true;
          break;
        }
        const split = splitHeaderAndBody(subRaw);
        const subHeaders = parseHeaders(split.headerBlock, maxHeaders);
        walkEntity(subHeaders, split.body, depth + 1);
      }
      return;
    }

    const filename = extractFilename(disposition, contentType);
    const contentId = cidRaw ? cidRaw.trim().replace(/^<|>$/g, '') : null;
    const isAttachment =
      disposition.value === 'attachment' ||
      filename !== null ||
      (disposition.value === 'inline' && contentId !== null && !mime.startsWith('text/')) ||
      (mime !== 'text/plain' && mime !== 'text/html');

    const decodedBytes = decodeTransferBody(entityBody, cteRaw, maxBytes);

    if (isAttachment) {
      const attId = `part-${attachments.length + 1}`;
      const att: ParsedEmlAttachment = {
        id: attId,
        filename: filename ?? `attachment-${attachments.length + 1}`,
        declaredMimeType: mime,
        contentId,
        isInline: disposition.value === 'inline' || contentId !== null,
        sizeBytes: decodedBytes.byteLength,
        sha256: computeSha256Hex(decodedBytes),
        bytes: decodedBytes,
      };
      attachments.push(att);
      if (contentId !== null && contentId !== '') {
        inlineByCid.set(contentId, att);
      }
      return;
    }

    const decodedText = utf8Decode(decodedBytes, charset);
    if (mime === 'text/html') {
      htmlParts.push(decodedText);
    } else {
      textParts.push(decodedText);
    }
  };

  walkEntity(headers, body, 1);

  const rawHtmlBody = htmlParts.join('\n');
  const htmlPreview = sanitizeMailHtml(rawHtmlBody, {
    maxBytes: DEFAULT_MAX_HTML_BYTES,
    ...options.sanitizeOptions,
  });
  const textBody = textParts.length > 0 ? textParts.join('\n') : htmlPreview.plainText;

  const messageId = normalizeMessageIdToken(headers.get('message-id')?.[0]);
  const inReplyTo = normalizeMessageIdToken(headers.get('in-reply-to')?.[0]);
  const references = extractMessageIds(headers.get('references'));
  const threadKey =
    references[0] ?? inReplyTo ?? messageId ?? `eml-sha256:${computeSha256Hex(rawBytes).slice(0, 24)}`;

  const subject = decodeRfc2047Words(headers.get('subject')?.[0] ?? '');
  const from = decodeRfc2047Words(headers.get('from')?.[0] ?? '');
  const to = parseAddressList(headers.get('to'));
  const cc = parseAddressList(headers.get('cc'));
  const rawDate = headers.get('date')?.[0] ?? null;
  let date: string | null = null;
  if (rawDate !== null) {
    const parsedTime = Date.parse(rawDate);
    date = Number.isNaN(parsedTime) ? rawDate : new Date(parsedTime).toISOString();
  }

  return {
    headers,
    messageId,
    inReplyTo,
    references,
    threadKey,
    subject,
    from,
    to,
    cc,
    date,
    textBody,
    rawHtmlBody,
    htmlPreview,
    attachments,
    inlineByCid,
    truncated: state.truncated,
  };
}

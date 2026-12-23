import { createHash } from 'node:crypto';

export const MAIL_MODULE_ID = 'vaulter/mail';
export const HTML_SOURCE_VIEWER_KEY = 'vaulter/html-source';
export const PDF_VIEWER_KEY = 'vaulter/pdf';
export const DEFAULT_MAX_HTML_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const DEFAULT_MAX_HTML_NODES = 50_000;
export const DEFAULT_MAX_HTML_DEPTH = 128;

export interface ExcludedMailConstruct {
  kind: string;
  reason: string;
  path: string;
}

export interface BlockedRemoteImage {
  url: string;
  attr: string;
  path: string;
  reason: string;
}

export interface HtmlViewerHandoff {
  viewerKey: typeof HTML_SOURCE_VIEWER_KEY;
  mode: 'restricted-static';
  sandbox: '';
  referrerPolicy: 'no-referrer';
  blockRemoteImages: true;
  allowScripts: false;
  allowForms: false;
  allowNetwork: false;
  csp: string;
  srcDoc: string;
  exceededBudget: boolean;
}

export interface SanitizedMailHtml {
  html: string;
  plainText: string;
  blockedRemoteImages: BlockedRemoteImage[];
  excluded: ExcludedMailConstruct[];
  exceededBudget: boolean;
  viewerHandoff: HtmlViewerHandoff;
}

export interface SanitizeMailHtmlOptions {
  maxBytes?: number;
  maxNodes?: number;
  maxDepth?: number;
  allowSafeInlineDataImages?: boolean;
}

export interface AttachmentFormatProbe {
  filename: string;
  declaredMimeType: string;
  sniffedMimeType: string;
  signatureMatched: boolean;
  mimeMismatch: boolean;
  dangerousExecutable: boolean;
  canOpenInPdfViewer: boolean;
  reason: string | null;
}

export interface PdfViewerHandoff {
  viewerKey: typeof PDF_VIEWER_KEY;
  mode: 'read-only';
  handle: string;
  mimeType: 'application/pdf';
  activeContent: false;
  scripts: false;
  embeddedFiles: false;
  autoActions: false;
}

export interface MessageReference {
  messageKey: string;
  accountId: string;
  mailboxId: string;
  providerMessageId: string;
  threadId: string;
  subject: string;
  href: string;
}

export interface OfficeHandoffAttachment {
  handle: string;
  filename: string;
  declaredMimeType: string;
  sizeBytes: number;
  expiresAt: string;
}

export interface OfficeHandoffPayload {
  kind: 'vaulter-mail-handoff';
  version: 1;
  selectedText: string | null;
  attachmentHandle: OfficeHandoffAttachment | null;
  messageRef: MessageReference;
}

export function assertNonEmptyId(value: string, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`${label} must be a non-empty string`);
  }
  return value;
}

/**
 * Collision-free composite key encoding.
 * Using JSON tuple encoding ensures ("a:b", "c") never collides with ("a", "b:c").
 */
export function makeMessageKey(accountId: string, providerMessageId: string): string {
  assertNonEmptyId(accountId, 'accountId');
  assertNonEmptyId(providerMessageId, 'providerMessageId');
  return `mail:v1:${JSON.stringify([accountId, providerMessageId])}`;
}

export function makeAttachmentKey(
  accountId: string,
  providerMessageId: string,
  providerAttachmentId: string,
): string {
  assertNonEmptyId(accountId, 'accountId');
  assertNonEmptyId(providerMessageId, 'providerMessageId');
  assertNonEmptyId(providerAttachmentId, 'providerAttachmentId');
  return `att:v1:${JSON.stringify([accountId, providerMessageId, providerAttachmentId])}`;
}

export function makeThreadKey(accountId: string, providerThreadId: string): string {
  assertNonEmptyId(accountId, 'accountId');
  assertNonEmptyId(providerThreadId, 'providerThreadId');
  return `thr:v1:${JSON.stringify([accountId, providerThreadId])}`;
}

export function makeFolderKey(
  accountId: string,
  mailboxId: string,
  providerFolderId: string,
): string {
  assertNonEmptyId(accountId, 'accountId');
  assertNonEmptyId(mailboxId, 'mailboxId');
  assertNonEmptyId(providerFolderId, 'providerFolderId');
  return `fld:v1:${JSON.stringify([accountId, mailboxId, providerFolderId])}`;
}

export function makeMailboxKey(accountId: string, mailboxId: string): string {
  assertNonEmptyId(accountId, 'accountId');
  assertNonEmptyId(mailboxId, 'mailboxId');
  return `mbx:v1:${JSON.stringify([accountId, mailboxId])}`;
}

export function computeSha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

const ALLOWED_TAGS = new Set([
  'p',
  'div',
  'span',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'small',
  'mark',
  'ul',
  'ol',
  'li',
  'table',
  'thead',
  'tbody',
  'tfoot',
  'tr',
  'th',
  'td',
  'caption',
  'pre',
  'code',
  'blockquote',
  'br',
  'hr',
  'img',
]);

const SKIP_CONTENT_TAGS = new Set([
  'script',
  'style',
  'iframe',
  'frame',
  'object',
  'embed',
  'applet',
  'svg',
  'meta',
  'base',
  'link',
  'input',
  'button',
  'select',
  'textarea',
]);

const FORBIDDEN_REASONS: Record<string, string> = {
  script: 'Active scripts are excluded from restricted mail preview',
  style: 'Custom stylesheets are excluded from restricted mail preview',
  form: 'Interactive forms are excluded from restricted mail preview',
  input: 'Form controls are excluded from restricted mail preview',
  button: 'Interactive controls are excluded from restricted mail preview',
  select: 'Form controls are excluded from restricted mail preview',
  textarea: 'Form controls are excluded from restricted mail preview',
  iframe: 'Nested frames are excluded from restricted mail preview',
  frame: 'Nested frames are excluded from restricted mail preview',
  object: 'Plugins are excluded from restricted mail preview',
  embed: 'Plugins are excluded from restricted mail preview',
  applet: 'Plugins are excluded from restricted mail preview',
  svg: 'Inline SVG is excluded from restricted mail preview',
  base: 'Base URL overrides are excluded from restricted mail preview',
  meta: 'Meta/refresh directives are excluded from restricted mail preview',
  link: 'External stylesheet and resource links are excluded from restricted mail preview',
  a: 'Navigation links are stripped in restricted mail preview',
};

const VOID_TAGS = new Set(['br', 'hr', 'img', 'meta', 'link', 'base', 'input', 'embed']);

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  img: new Set(['alt', 'src', 'width', 'height']),
  th: new Set(['colspan', 'rowspan', 'scope']),
  td: new Set(['colspan', 'rowspan']),
};

const SAFE_INLINE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isRemoteOrExternalUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed === '') {
    return false;
  }
  return /^(https?:|ftp:|cid:|\/\/)/i.test(trimmed);
}

interface HtmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<HtmlNode | string>;
}

function parseMailAttributes(
  rawAttrs: string,
  tag: string,
  path: string,
  excluded: ExcludedMailConstruct[],
  blockedRemoteImages: BlockedRemoteImage[],
  allowSafeInlineDataImages: boolean,
): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex =
    /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;

  while ((match = attrRegex.exec(rawAttrs)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';

    if (name.startsWith('on')) {
      excluded.push({
        kind: `attr:${name}`,
        reason: 'Event handler attributes are excluded from restricted mail preview',
        path: `${path}@${name}`,
      });
      continue;
    }

    if (name === 'style') {
      if (/url\s*\(/i.test(value)) {
        blockedRemoteImages.push({
          url: value,
          attr: 'style',
          path: `${path}@style`,
          reason: 'Inline CSS url() resource loading is blocked in mail preview',
        });
      }
      excluded.push({
        kind: 'attr:style',
        reason: 'Inline styles are excluded from restricted mail preview',
        path: `${path}@style`,
      });
      continue;
    }

    if (name === 'srcset' || name === 'background' || name === 'poster') {
      blockedRemoteImages.push({
        url: value,
        attr: name,
        path: `${path}@${name}`,
        reason: `External resource attribute "${name}" is blocked in mail preview`,
      });
      excluded.push({
        kind: `attr:${name}`,
        reason: 'External media attributes are excluded from restricted mail preview',
        path: `${path}@${name}`,
      });
      continue;
    }

    if (name === 'href' || name === 'action' || name === 'formaction') {
      excluded.push({
        kind: `attr:${name}`,
        reason: 'Navigation and submission attributes are excluded from restricted mail preview',
        path: `${path}@${name}`,
      });
      continue;
    }

    if (tag === 'img' && name === 'src') {
      if (allowSafeInlineDataImages && SAFE_INLINE_DATA_IMAGE_RE.test(value.trim())) {
        attrs.src = value.trim();
        continue;
      }
      blockedRemoteImages.push({
        url: value,
        attr: 'src',
        path: `${path}@src`,
        reason: isRemoteOrExternalUrl(value)
          ? 'Remote image loading is blocked by mail privacy policy'
          : 'Non-allowlisted image source is blocked by mail preview policy',
      });
      excluded.push({
        kind: 'attr:src',
        reason: 'Image source excluded from restricted mail preview',
        path: `${path}@src`,
      });
      continue;
    }

    const allowedForTag = ALLOWED_ATTRS[tag];
    if (allowedForTag && allowedForTag.has(name)) {
      if ((name === 'width' || name === 'height' || name === 'colspan' || name === 'rowspan') && !/^\d{1,5}$/.test(value)) {
        continue;
      }
      attrs[name] = value;
    }
  }

  return attrs;
}

function renderHtmlNodes(nodes: Array<HtmlNode | string>): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (typeof node === 'string') {
      parts.push(escapeHtml(node));
      continue;
    }
    const attrStr = Object.entries(node.attrs)
      .map(([key, val]) => ` ${key}="${escapeHtml(val)}"`)
      .join('');
    if (VOID_TAGS.has(node.tag)) {
      parts.push(`<${node.tag}${attrStr}>`);
    } else {
      parts.push(`<${node.tag}${attrStr}>${renderHtmlNodes(node.children)}</${node.tag}>`);
    }
  }
  return parts.join('');
}

function renderPlainText(nodes: Array<HtmlNode | string>): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (typeof node === 'string') {
      parts.push(node);
      continue;
    }
    if (node.tag === 'br' || node.tag === 'hr') {
      parts.push('\n');
      continue;
    }
    parts.push(renderPlainText(node.children));
    if (
      node.tag === 'p' ||
      node.tag === 'div' ||
      node.tag === 'li' ||
      node.tag === 'tr' ||
      /^h[1-6]$/.test(node.tag)
    ) {
      parts.push('\n');
    }
  }
  return parts.join('').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Sanitize an HTML mail body for restricted HT01 (`vaulter/html-source`) static rendering.
 * Remote images, scripts, styles, forms, iframes, SVGs, and event handlers are always blocked.
 */
export function sanitizeMailHtml(
  rawHtml: string,
  options: SanitizeMailHtmlOptions = {},
): SanitizedMailHtml {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_HTML_BYTES;
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_HTML_NODES;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_HTML_DEPTH;
  const allowSafeInlineDataImages = options.allowSafeInlineDataImages === true;

  const byteLength = Buffer.byteLength(rawHtml, 'utf8');
  const csp = allowSafeInlineDataImages
    ? "default-src 'none'; img-src data:;"
    : "default-src 'none'; img-src 'none';";

  if (byteLength > maxBytes) {
    const excluded: ExcludedMailConstruct[] = [
      {
        kind: 'budget:bytes',
        reason: `HTML body (${byteLength} bytes) exceeds limit (${maxBytes} bytes)`,
        path: '/',
      },
    ];
    return {
      html: '',
      plainText: '',
      blockedRemoteImages: [],
      excluded,
      exceededBudget: true,
      viewerHandoff: {
        viewerKey: HTML_SOURCE_VIEWER_KEY,
        mode: 'restricted-static',
        sandbox: '',
        referrerPolicy: 'no-referrer',
        blockRemoteImages: true,
        allowScripts: false,
        allowForms: false,
        allowNetwork: false,
        csp,
        srcDoc: `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}"></head><body></body></html>`,
        exceededBudget: true,
      },
    };
  }

  const excluded: ExcludedMailConstruct[] = [];
  const blockedRemoteImages: BlockedRemoteImage[] = [];
  const root: HtmlNode = { tag: '#root', attrs: {}, children: [] };
  const stack: Array<{ tag: string; node: HtmlNode; path: string; skip: boolean }> = [
    { tag: '#root', node: root, path: '/', skip: false },
  ];

  let nodeCount = 0;
  let exceededBudget = false;

  const tokenRegex =
    /<!--[\s\S]*?-->|<\/([a-zA-Z][a-zA-Z0-9-]*)\s*>|<([a-zA-Z][a-zA-Z0-9-]*)(\s[^>]*?)?(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(rawHtml)) !== null) {
    if (nodeCount >= maxNodes) {
      exceededBudget = true;
      break;
    }

    const closingTag = match[1]?.toLowerCase();
    const openingTag = match[2]?.toLowerCase();
    const rawAttrs = match[3] ?? '';
    const selfClosing = match[4] === '/';
    const text = match[5];

    if (closingTag) {
      for (let i = stack.length - 1; i > 0; i--) {
        if (stack[i].tag === closingTag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }

    if (openingTag) {
      const parent = stack[stack.length - 1];
      if (stack.length > maxDepth) {
        exceededBudget = true;
        break;
      }

      const path = `${parent.path}${openingTag}[${parent.node.children.length}]`;

      if (parent.skip) {
        if (!VOID_TAGS.has(openingTag) && !selfClosing) {
          stack.push({
            tag: openingTag,
            node: { tag: openingTag, attrs: {}, children: [] },
            path,
            skip: true,
          });
        }
        continue;
      }

      if (!ALLOWED_TAGS.has(openingTag)) {
        const reason =
          FORBIDDEN_REASONS[openingTag] ??
          `Unsupported element <${openingTag}> excluded from restricted mail preview`;
        excluded.push({
          kind: `tag:${openingTag}`,
          reason,
          path,
        });
        if (!VOID_TAGS.has(openingTag) && !selfClosing) {
          const skipContent = SKIP_CONTENT_TAGS.has(openingTag);
          stack.push({
            tag: openingTag,
            // Preserve safe inner text for non-skipped disallowed wrappers like <a> and <form>.
            node: skipContent ? { tag: openingTag, attrs: {}, children: [] } : parent.node,
            path,
            skip: skipContent,
          });
        }
        continue;
      }

      const attrs = parseMailAttributes(
        rawAttrs,
        openingTag,
        path,
        excluded,
        blockedRemoteImages,
        allowSafeInlineDataImages,
      );
      const node: HtmlNode = { tag: openingTag, attrs, children: [] };
      parent.node.children.push(node);
      nodeCount++;

      if (!VOID_TAGS.has(openingTag) && !selfClosing) {
        stack.push({ tag: openingTag, node, path, skip: false });
      }
      continue;
    }

    if (text !== undefined) {
      const parent = stack[stack.length - 1];
      if (!parent.skip && text.length > 0) {
        parent.node.children.push(text);
        nodeCount++;
      }
    }
  }

  const html = renderHtmlNodes(root.children);
  const plainText = renderPlainText(root.children);
  const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}"></head><body>${html}</body></html>`;

  return {
    html,
    plainText,
    blockedRemoteImages,
    excluded,
    exceededBudget,
    viewerHandoff: {
      viewerKey: HTML_SOURCE_VIEWER_KEY,
      mode: 'restricted-static',
      sandbox: '',
      referrerPolicy: 'no-referrer',
      blockRemoteImages: true,
      allowScripts: false,
      allowForms: false,
      allowNetwork: false,
      csp,
      srcDoc,
      exceededBudget,
    },
  };
}

const DANGEROUS_EXTENSIONS = new Set([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.scr',
  '.ps1',
  '.sh',
  '.js',
  '.vbs',
]);

function getExtension(filename: string): string {
  const dot = filename.lastIndexOf('.');
  if (dot < 0) {
    return '';
  }
  return filename.slice(dot).toLowerCase();
}

function startsWithBytes(bytes: Uint8Array, prefix: number[]): boolean {
  if (bytes.length < prefix.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}

function sniffMimeFromBytes(bytes: Uint8Array): string {
  // %PDF-
  if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    return 'application/pdf';
  }
  // PNG
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  // JPEG
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg';
  }
  // GIF87a / GIF89a
  if (
    startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38, 0x37, 0x61]) ||
    startsWithBytes(bytes, [0x47, 0x49, 0x46, 0x38, 0x39, 0x61])
  ) {
    return 'image/gif';
  }
  // ZIP
  if (startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04])) {
    return 'application/zip';
  }
  // ELF executable
  if (startsWithBytes(bytes, [0x7f, 0x45, 0x4c, 0x46])) {
    return 'application/x-elf';
  }
  // PE/MZ executable
  if (startsWithBytes(bytes, [0x4d, 0x5a])) {
    return 'application/x-msdownload';
  }
  // Shebang script (#!)
  if (startsWithBytes(bytes, [0x23, 0x21])) {
    return 'text/x-shellscript';
  }
  const head = Buffer.from(bytes.subarray(0, 64)).toString('utf8').trimStart().toLowerCase();
  if (head.startsWith('<!doctype html') || head.startsWith('<html') || head.startsWith('<script')) {
    return 'text/html';
  }
  if (head.startsWith('%pdf-') === false && bytes.length > 0) {
    return 'application/octet-stream';
  }
  return 'application/octet-stream';
}

const EXECUTABLE_MIMES = new Set([
  'application/x-elf',
  'application/x-msdownload',
  'application/x-dosexec',
  'text/x-shellscript',
  'application/javascript',
  'text/javascript',
]);

/**
 * Probe attachment format by magic bytes and extension.
 * Per composition.md, MIME/signature mismatches fall back safely and never blindly trust declared headers.
 */
export function probeAttachmentFormat(
  filename: string,
  declaredMimeType: string,
  bytes: Uint8Array,
): AttachmentFormatProbe {
  const normalizedDeclared = declaredMimeType.split(';')[0].trim().toLowerCase();
  const sniffed = sniffMimeFromBytes(bytes);
  const ext = getExtension(filename);

  const dangerousExecutable =
    EXECUTABLE_MIMES.has(sniffed) ||
    EXECUTABLE_MIMES.has(normalizedDeclared) ||
    DANGEROUS_EXTENSIONS.has(ext);

  const pdfDeclaredOrExt = normalizedDeclared === 'application/pdf' || ext === '.pdf';
  const isRealPdf = sniffed === 'application/pdf';

  let mimeMismatch = false;
  let reason: string | null = null;

  if (pdfDeclaredOrExt && !isRealPdf) {
    mimeMismatch = true;
    reason = `Declared PDF (${normalizedDeclared || ext}) does not match magic bytes (${sniffed})`;
  } else if (isRealPdf && normalizedDeclared !== '' && normalizedDeclared !== 'application/pdf') {
    mimeMismatch = true;
    reason = `PDF magic bytes conflict with declared MIME type "${normalizedDeclared}"`;
  } else if (
    (normalizedDeclared === 'image/png' ||
      normalizedDeclared === 'image/jpeg' ||
      normalizedDeclared === 'image/gif') &&
    sniffed !== normalizedDeclared
  ) {
    mimeMismatch = true;
    reason = `Declared image MIME (${normalizedDeclared}) does not match magic bytes (${sniffed})`;
  } else if (
    (normalizedDeclared.startsWith('text/plain') || normalizedDeclared === 'application/pdf') &&
    sniffed === 'text/html'
  ) {
    mimeMismatch = true;
    reason = `Declared MIME (${normalizedDeclared}) conflicts with HTML content signature`;
  }

  if (dangerousExecutable && reason === null) {
    reason = `Executable attachment type blocked (${ext || sniffed})`;
  }

  const canOpenInPdfViewer =
    isRealPdf && normalizedDeclared === 'application/pdf' && !mimeMismatch && !dangerousExecutable;

  return {
    filename,
    declaredMimeType: normalizedDeclared,
    sniffedMimeType: sniffed,
    signatureMatched: !mimeMismatch,
    mimeMismatch,
    dangerousExecutable,
    canOpenInPdfViewer,
    reason,
  };
}

export function buildPdfViewerHandoff(handle: string, probe: AttachmentFormatProbe): PdfViewerHandoff | null {
  assertNonEmptyId(handle, 'handle');
  if (!probe.canOpenInPdfViewer) {
    return null;
  }
  return {
    viewerKey: PDF_VIEWER_KEY,
    mode: 'read-only',
    handle,
    mimeType: 'application/pdf',
    activeContent: false,
    scripts: false,
    embeddedFiles: false,
    autoActions: false,
  };
}

export function buildMessageReference(message: {
  key: string;
  accountId: string;
  mailboxId: string;
  providerMessageId: string;
  threadId: string;
  subject: string;
}): MessageReference {
  const query = new URLSearchParams({
    account: message.accountId,
    mailbox: message.mailboxId,
    message: message.providerMessageId,
  });
  return {
    messageKey: message.key,
    accountId: message.accountId,
    mailboxId: message.mailboxId,
    providerMessageId: message.providerMessageId,
    threadId: message.threadId,
    subject: message.subject,
    href: `vaulter-mail://message?${query.toString()}`,
  };
}

/**
 * Build the narrow Office handoff payload:
 * selected plain text, temporary opaque attachment handle, and safe message reference.
 * Raw secrets and executable HTML are never included.
 */
export function buildOfficeHandoff(input: {
  message: {
    key: string;
    accountId: string;
    mailboxId: string;
    providerMessageId: string;
    threadId: string;
    subject: string;
  };
  selectedText?: string | null;
  attachmentHandle?: OfficeHandoffAttachment | null;
}): OfficeHandoffPayload {
  return {
    kind: 'vaulter-mail-handoff',
    version: 1,
    selectedText: input.selectedText ?? null,
    attachmentHandle: input.attachmentHandle
      ? {
          handle: input.attachmentHandle.handle,
          filename: input.attachmentHandle.filename,
          declaredMimeType: input.attachmentHandle.declaredMimeType,
          sizeBytes: input.attachmentHandle.sizeBytes,
          expiresAt: input.attachmentHandle.expiresAt,
        }
      : null,
    messageRef: buildMessageReference(input.message),
  };
}

import { defaultTreeAdapter, parse, type DefaultTreeAdapterTypes } from 'parse5';
import {
  computeSha256Hex,
  decodeBase64Strict,
  encodeBase64,
  utf8ByteLength,
  utf8Decode,
} from './crypto.js';

export { computeSha256Hex };

export const MAIL_MODULE_ID = 'vaulter/mail';
export const HTML_SOURCE_VIEWER_KEY = 'vaulter/html-source';
export const PDF_VIEWER_KEY = 'vaulter/pdf';
export const DEFAULT_MAX_HTML_BYTES = 4 * 1024 * 1024;
export const DEFAULT_MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;
export const DEFAULT_MAX_HTML_NODES = 50_000;
export const DEFAULT_MAX_HTML_DEPTH = 128;
export const DEFAULT_MAX_INLINE_IMAGE_BYTES = 512 * 1024;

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
  maxInlineImageBytes?: number;
  allowSafeInlineDataImages?: boolean;
}

export interface AttachmentFormatProbe {
  filename: string;
  declaredMimeType: string;
  sniffedMimeType: string;
  verifiedMimeType: string;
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
  if (typeof value !== 'string' || value.trim().length === 0) {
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

const ALLOWED_TAGS = new Set<string>([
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

const SKIP_CONTENT_TAGS = new Set<string>([
  'script',
  'style',
  'iframe',
  'frame',
  'frameset',
  'object',
  'embed',
  'applet',
  'svg',
  'math',
  'meta',
  'base',
  'link',
  'input',
  'button',
  'select',
  'textarea',
  'head',
  'title',
  'noscript',
  'template',
  'xmp',
  'noembed',
  'noframes',
  'video',
  'audio',
  'picture',
  'source',
  'track',
  'canvas',
  'portal',
  'dialog',
]);

/**
 * Map prevents Object.prototype lookup bugs (e.g. `<toString>`, `<constructor>`, `<__proto__>`).
 */
const FORBIDDEN_REASONS = new Map<string, string>([
  ['script', 'Active scripts are excluded from restricted mail preview'],
  ['style', 'Custom stylesheets are excluded from restricted mail preview'],
  ['form', 'Interactive forms are excluded from restricted mail preview'],
  ['input', 'Form controls are excluded from restricted mail preview'],
  ['button', 'Interactive controls are excluded from restricted mail preview'],
  ['select', 'Form controls are excluded from restricted mail preview'],
  ['textarea', 'Form controls are excluded from restricted mail preview'],
  ['iframe', 'Nested frames are excluded from restricted mail preview'],
  ['frame', 'Nested frames are excluded from restricted mail preview'],
  ['frameset', 'Nested frames are excluded from restricted mail preview'],
  ['object', 'Plugins are excluded from restricted mail preview'],
  ['embed', 'Plugins are excluded from restricted mail preview'],
  ['applet', 'Plugins are excluded from restricted mail preview'],
  ['svg', 'Inline SVG is excluded from restricted mail preview'],
  ['math', 'MathML is excluded from restricted mail preview'],
  ['base', 'Base URL overrides are excluded from restricted mail preview'],
  ['meta', 'Meta/refresh directives are excluded from restricted mail preview'],
  ['link', 'External stylesheet and resource links are excluded from restricted mail preview'],
  ['title', 'Document title metadata is excluded from restricted mail preview'],
  ['noscript', 'Noscript fallback markup is excluded from restricted mail preview'],
  ['template', 'HTML templates are excluded from restricted mail preview'],
  ['xmp', 'Raw text elements are excluded from restricted mail preview'],
  ['noembed', 'Legacy embed fallbacks are excluded from restricted mail preview'],
  ['noframes', 'Legacy frame fallbacks are excluded from restricted mail preview'],
  ['video', 'Media elements are excluded from restricted mail preview'],
  ['audio', 'Media elements are excluded from restricted mail preview'],
  ['picture', 'Responsive picture elements are excluded from restricted mail preview'],
  ['source', 'External media sources are excluded from restricted mail preview'],
  ['a', 'Navigation links are stripped in restricted mail preview'],
]);

const VOID_TAGS = new Set<string>(['br', 'hr', 'img']);

const ALLOWED_ATTRS = new Map<string, ReadonlySet<string>>([
  ['img', new Set(['alt', 'src', 'width', 'height'])],
  ['th', new Set(['colspan', 'rowspan', 'scope'])],
  ['td', new Set(['colspan', 'rowspan'])],
]);

const SAFE_INLINE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/i;
const CSS_URL_RE = /url\s*\(\s*(['"]?)([^)'"]+)\1\s*\)/gi;
const CSS_IMPORT_RE = /@import\s+(?:url\s*\(\s*)?(['"]?)([^)'";\s]+)\1/gi;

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

function startsWithBytes(bytes: Uint8Array, prefix: readonly number[]): boolean {
  if (bytes.byteLength < prefix.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}

function isWebpBytes(bytes: Uint8Array): boolean {
  return (
    bytes.byteLength >= 12 &&
    startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46]) && // RIFF
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50 // WEBP
  );
}

/**
 * Validate a base64 `data:image/(png|jpeg|webp)` URI by size cap and actual raster magic bytes.
 * Returns a canonically re-encoded data URI, or null if rejected (including any SVG/HTML payload).
 */
function validateSafeInlineDataImage(rawUrl: string, maxInlineImageBytes: number): string | null {
  const match = SAFE_INLINE_DATA_IMAGE_RE.exec(rawUrl.trim());
  if (!match) {
    return null;
  }
  const declaredSubtype = match[1]!.toLowerCase();
  const payload = match[2]!;
  const decoded = decodeBase64Strict(payload, maxInlineImageBytes);
  if (!decoded || decoded.byteLength === 0 || decoded.byteLength > maxInlineImageBytes) {
    return null;
  }

  let verifiedSubtype: 'png' | 'jpeg' | 'webp' | null = null;
  if (startsWithBytes(decoded, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    verifiedSubtype = 'png';
  } else if (startsWithBytes(decoded, [0xff, 0xd8, 0xff])) {
    verifiedSubtype = 'jpeg';
  } else if (isWebpBytes(decoded)) {
    verifiedSubtype = 'webp';
  }

  if (verifiedSubtype === null || verifiedSubtype !== declaredSubtype) {
    return null;
  }

  return `data:image/${verifiedSubtype};base64,${encodeBase64(decoded)}`;
}

interface SanitizedElementNode {
  tag: string;
  attrs: Map<string, string>;
  children: Array<SanitizedElementNode | string>;
}

function inspectExternalTrackersOnElement(
  el: DefaultTreeAdapterTypes.Element,
  path: string,
  blockedRemoteImages: BlockedRemoteImage[],
  excluded: ExcludedMailConstruct[],
  recordNonTrackerExclusions: boolean,
): void {
  const tag = el.tagName.toLowerCase();
  for (const attr of el.attrs) {
    const name = attr.name.toLowerCase();
    const value = attr.value;

    if (name.startsWith('on')) {
      if (recordNonTrackerExclusions) {
        excluded.push({
          kind: `attr:${name}`,
          reason: 'Event handler attributes are excluded from restricted mail preview',
          path: `${path}@${name}`,
        });
      }
      continue;
    }

    if (name === 'style') {
      CSS_URL_RE.lastIndex = 0;
      let cssMatch: RegExpExecArray | null;
      let foundCssUrl = false;
      while ((cssMatch = CSS_URL_RE.exec(value)) !== null) {
        foundCssUrl = true;
        blockedRemoteImages.push({
          url: cssMatch[2]!.trim(),
          attr: 'style',
          path: `${path}@style`,
          reason: 'Inline CSS url() resource loading is blocked in mail preview',
        });
      }
      if (!foundCssUrl && /url\s*\(/i.test(value)) {
        blockedRemoteImages.push({
          url: value,
          attr: 'style',
          path: `${path}@style`,
          reason: 'Inline CSS url() resource loading is blocked in mail preview',
        });
      }
      if (recordNonTrackerExclusions) {
        excluded.push({
          kind: 'attr:style',
          reason: 'Inline styles are excluded from restricted mail preview',
          path: `${path}@style`,
        });
      }
      continue;
    }

    if (name === 'srcset' || name === 'background' || name === 'poster') {
      if (value.trim() !== '') {
        blockedRemoteImages.push({
          url: value,
          attr: name,
          path: `${path}@${name}`,
          reason: `External resource attribute "${name}" is blocked in mail preview`,
        });
      }
      if (recordNonTrackerExclusions) {
        excluded.push({
          kind: `attr:${name}`,
          reason: 'External media attributes are excluded from restricted mail preview',
          path: `${path}@${name}`,
        });
      }
      continue;
    }

    if (name === 'action' || name === 'formaction') {
      if (recordNonTrackerExclusions) {
        excluded.push({
          kind: `attr:${name}`,
          reason: 'Navigation and submission attributes are excluded from restricted mail preview',
          path: `${path}@${name}`,
        });
      }
      continue;
    }

    if (
      tag !== 'img' &&
      (name === 'src' || name === 'href' || name === 'xlink:href' || name === 'data' || name === 'ping')
    ) {
      if (
        (tag === 'link' ||
          tag === 'source' ||
          tag === 'video' ||
          tag === 'audio' ||
          tag === 'iframe' ||
          tag === 'frame' ||
          tag === 'embed' ||
          tag === 'object' ||
          tag === 'input' ||
          tag === 'image' ||
          tag === 'feimage') &&
        isRemoteOrExternalUrl(value)
      ) {
        blockedRemoteImages.push({
          url: value.trim(),
          attr: name,
          path: `${path}@${name}`,
          reason: `External resource reference on <${tag}> is blocked in mail preview`,
        });
      }
      if (recordNonTrackerExclusions && name === 'href') {
        excluded.push({
          kind: `attr:${name}`,
          reason: 'Navigation and submission attributes are excluded from restricted mail preview',
          path: `${path}@${name}`,
        });
      }
    }
  }

  if (tag === 'style') {
    const cssText = collectRawText(el);
    CSS_URL_RE.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = CSS_URL_RE.exec(cssText)) !== null) {
      const target = m[2]!.trim();
      if (target !== '') {
        blockedRemoteImages.push({
          url: target,
          attr: 'style-body',
          path: `${path}#text`,
          reason: 'Stylesheet url() resource loading is blocked in mail preview',
        });
      }
    }
    CSS_IMPORT_RE.lastIndex = 0;
    while ((m = CSS_IMPORT_RE.exec(cssText)) !== null) {
      const target = m[2]!.trim();
      if (target !== '') {
        blockedRemoteImages.push({
          url: target,
          attr: 'style-import',
          path: `${path}#text`,
          reason: 'Stylesheet @import loading is blocked in mail preview',
        });
      }
    }
  }
}

function collectRawText(node: DefaultTreeAdapterTypes.ParentNode): string {
  const parts: string[] = [];
  for (const child of node.childNodes) {
    if (defaultTreeAdapter.isTextNode(child)) {
      parts.push(child.value);
    }
  }
  return parts.join('');
}

function sanitizeAllowedElementAttributes(
  el: DefaultTreeAdapterTypes.Element,
  tag: string,
  path: string,
  excluded: ExcludedMailConstruct[],
  blockedRemoteImages: BlockedRemoteImage[],
  allowSafeInlineDataImages: boolean,
  maxInlineImageBytes: number,
  state: { emittedSafeInlineImage: boolean },
): Map<string, string> {
  const attrs = new Map<string, string>();
  const allowedForTag = ALLOWED_ATTRS.get(tag);

  for (const attr of el.attrs) {
    const name = attr.name.toLowerCase();
    const value = attr.value;

    if (name.startsWith('on')) {
      excluded.push({
        kind: `attr:${name}`,
        reason: 'Event handler attributes are excluded from restricted mail preview',
        path: `${path}@${name}`,
      });
      continue;
    }

    if (name === 'style') {
      CSS_URL_RE.lastIndex = 0;
      let cssMatch: RegExpExecArray | null;
      let foundUrl = false;
      while ((cssMatch = CSS_URL_RE.exec(value)) !== null) {
        foundUrl = true;
        blockedRemoteImages.push({
          url: cssMatch[2]!.trim(),
          attr: 'style',
          path: `${path}@style`,
          reason: 'Inline CSS url() resource loading is blocked in mail preview',
        });
      }
      if (!foundUrl && /url\s*\(/i.test(value)) {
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
      if (value.trim() !== '') {
        blockedRemoteImages.push({
          url: value,
          attr: name,
          path: `${path}@${name}`,
          reason: `External resource attribute "${name}" is blocked in mail preview`,
        });
      }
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
      if (allowSafeInlineDataImages) {
        const canonical = validateSafeInlineDataImage(value, maxInlineImageBytes);
        if (canonical !== null) {
          attrs.set('src', canonical);
          state.emittedSafeInlineImage = true;
          continue;
        }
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

    if (allowedForTag && allowedForTag.has(name)) {
      if (
        (name === 'width' || name === 'height' || name === 'colspan' || name === 'rowspan') &&
        !/^\d{1,5}$/.test(value.trim())
      ) {
        continue;
      }
      if (name === 'scope' && !/^(row|col|rowgroup|colgroup)$/i.test(value.trim())) {
        continue;
      }
      attrs.set(name, value);
    }
  }

  return attrs;
}

function renderHtmlNodes(nodes: Array<SanitizedElementNode | string>): string {
  const parts: string[] = [];
  for (const node of nodes) {
    if (typeof node === 'string') {
      parts.push(escapeHtml(node));
      continue;
    }
    let attrStr = '';
    for (const [key, val] of node.attrs.entries()) {
      attrStr += ` ${key}="${escapeHtml(val)}"`;
    }
    if (VOID_TAGS.has(node.tag)) {
      parts.push(`<${node.tag}${attrStr}>`);
    } else {
      parts.push(`<${node.tag}${attrStr}>${renderHtmlNodes(node.children)}</${node.tag}>`);
    }
  }
  return parts.join('');
}

function renderPlainText(nodes: Array<SanitizedElementNode | string>): string {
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

function buildStrictCsp(emittedSafeInlineImage: boolean): string {
  if (emittedSafeInlineImage) {
    return "default-src 'none'; script-src 'none'; style-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; img-src data:;";
  }
  return "default-src 'none'; script-src 'none'; style-src 'none'; object-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; img-src 'none';";
}

/**
 * Sanitize an HTML mail body using the WHATWG HTML5 `parse5` parser for restricted
 * HT01 (`vaulter/html-source`) static rendering.
 *
 * Security guarantees:
 * - Handles `>` inside quoted attributes, `<img/src=...>`, unclosed comments, `<!DOCTYPE>`,
 *   and Outlook conditional comments via spec-compliant HTML5 parsing.
 * - Inspects external tracker URLs on ALL tags before stripping them.
 * - Decodes HTML entities once during parsing and escapes once on output (no double-escaping).
 * - Blocks scripts, styles, forms, iframes, SVGs, MathML, templates, media tags, and event handlers.
 * - When `allowSafeInlineDataImages` is true, validates decoded byte length + raster magic bytes
 *   (PNG/JPEG/WebP only; never SVG) and emits `img-src 'none'` if no verified inline image exists.
 */
export function sanitizeMailHtml(
  rawHtml: string,
  options: SanitizeMailHtmlOptions = {},
): SanitizedMailHtml {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_HTML_BYTES;
  const maxNodes = options.maxNodes ?? DEFAULT_MAX_HTML_NODES;
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_HTML_DEPTH;
  const maxInlineImageBytes = options.maxInlineImageBytes ?? DEFAULT_MAX_INLINE_IMAGE_BYTES;
  const allowSafeInlineDataImages = options.allowSafeInlineDataImages === true;

  const byteLength = utf8ByteLength(rawHtml);

  if (byteLength > maxBytes) {
    const csp = buildStrictCsp(false);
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
  const root: SanitizedElementNode = { tag: '#root', attrs: new Map(), children: [] };
  const state = {
    nodeCount: 0,
    exceededBudget: false,
    emittedSafeInlineImage: false,
  };

  const doc = parse(rawHtml);

  const scanSkippedSubtreeForTrackers = (
    node: DefaultTreeAdapterTypes.Node,
    path: string,
    depth: number,
  ): void => {
    if (state.exceededBudget) {
      return;
    }
    if (depth > maxDepth || state.nodeCount >= maxNodes) {
      state.exceededBudget = true;
      return;
    }
    if (!defaultTreeAdapter.isElementNode(node)) {
      return;
    }
    state.nodeCount++;
    inspectExternalTrackersOnElement(node, path, blockedRemoteImages, excluded, false);
    const childNodes = node.childNodes;
    for (let i = 0; i < childNodes.length; i++) {
      const child = childNodes[i]!;
      if (defaultTreeAdapter.isElementNode(child)) {
        scanSkippedSubtreeForTrackers(
          child,
          `${path}/${child.tagName.toLowerCase()}[${i}]`,
          depth + 1,
        );
      }
    }
  };

  const walk = (
    node: DefaultTreeAdapterTypes.Node,
    outParent: SanitizedElementNode,
    path: string,
    depth: number,
    inHead: boolean,
  ): void => {
    if (state.exceededBudget) {
      return;
    }
    if (depth > maxDepth) {
      state.exceededBudget = true;
      return;
    }
    if (state.nodeCount >= maxNodes) {
      state.exceededBudget = true;
      return;
    }

    if (defaultTreeAdapter.isCommentNode(node) || defaultTreeAdapter.isDocumentTypeNode(node)) {
      return;
    }

    if (defaultTreeAdapter.isTextNode(node)) {
      if (!inHead && node.value.length > 0) {
        outParent.children.push(node.value);
        state.nodeCount++;
      }
      return;
    }

    if (!defaultTreeAdapter.isElementNode(node)) {
      return;
    }

    const tag = node.tagName.toLowerCase();

    // Structural document wrappers produced by HTML5 parser.
    if (tag === 'html') {
      inspectExternalTrackersOnElement(node, '/html', blockedRemoteImages, excluded, true);
      for (const child of node.childNodes) {
        walk(child, outParent, '/', depth, false);
      }
      return;
    }

    if (tag === 'head') {
      inspectExternalTrackersOnElement(node, '/head', blockedRemoteImages, excluded, true);
      for (let i = 0; i < node.childNodes.length; i++) {
        const child = node.childNodes[i]!;
        if (defaultTreeAdapter.isElementNode(child)) {
          const childTag = child.tagName.toLowerCase();
          const childPath = `/head/${childTag}[${i}]`;
          const reason =
            FORBIDDEN_REASONS.get(childTag) ??
            `Head element <${childTag}> excluded from restricted mail preview`;
          excluded.push({
            kind: `tag:${childTag}`,
            reason,
            path: childPath,
          });
          scanSkippedSubtreeForTrackers(child, childPath, depth + 1);
        }
      }
      return;
    }

    if (tag === 'body') {
      inspectExternalTrackersOnElement(node, '/body', blockedRemoteImages, excluded, true);
      for (const child of node.childNodes) {
        walk(child, outParent, '/', depth, false);
      }
      return;
    }

    const childPath = `${path}${tag}[${outParent.children.length}]`;

    if (!ALLOWED_TAGS.has(tag)) {
      const reason =
        FORBIDDEN_REASONS.get(tag) ??
        `Unsupported element <${tag}> excluded from restricted mail preview`;
      excluded.push({
        kind: `tag:${tag}`,
        reason,
        path: childPath,
      });

      // Always inspect attributes/trackers BEFORE stripping the element.
      inspectExternalTrackersOnElement(node, childPath, blockedRemoteImages, excluded, true);

      if (SKIP_CONTENT_TAGS.has(tag)) {
        // Still inspect descendant tags for blocked remote trackers, but never emit text or markup.
        for (let i = 0; i < node.childNodes.length; i++) {
          const child = node.childNodes[i]!;
          if (defaultTreeAdapter.isElementNode(child)) {
            scanSkippedSubtreeForTrackers(
              child,
              `${childPath}/${child.tagName.toLowerCase()}[${i}]`,
              depth + 1,
            );
          }
        }
        return;
      }

      // Preserve safe inner text/elements for harmless wrappers (e.g., <a>, <form>, <font>, <center>, <section>).
      for (const child of node.childNodes) {
        walk(child, outParent, `${childPath}/`, depth + 1, inHead);
      }
      return;
    }

    const attrs = sanitizeAllowedElementAttributes(
      node,
      tag,
      childPath,
      excluded,
      blockedRemoteImages,
      allowSafeInlineDataImages,
      maxInlineImageBytes,
      state,
    );
    const outNode: SanitizedElementNode = { tag, attrs, children: [] };
    outParent.children.push(outNode);
    state.nodeCount++;

    if (!VOID_TAGS.has(tag)) {
      for (const child of node.childNodes) {
        walk(child, outNode, `${childPath}/`, depth + 1, inHead);
      }
    }
  };

  for (const child of doc.childNodes) {
    walk(child, root, '/', 1, false);
  }

  const csp = buildStrictCsp(state.emittedSafeInlineImage);
  const html = renderHtmlNodes(root.children);
  const plainText = renderPlainText(root.children);
  const srcDoc = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}"></head><body>${html}</body></html>`;

  return {
    html,
    plainText,
    blockedRemoteImages,
    excluded,
    exceededBudget: state.exceededBudget,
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
      exceededBudget: state.exceededBudget,
    },
  };
}

export const DANGEROUS_EXTENSIONS: ReadonlySet<string> = new Set([
  '.exe',
  '.dll',
  '.bat',
  '.cmd',
  '.com',
  '.msi',
  '.scr',
  '.ps1',
  '.sh',
  '.bash',
  '.zsh',
  '.js',
  '.mjs',
  '.cjs',
  '.jse',
  '.vbs',
  '.vbe',
  '.wsf',
  '.wsh',
  '.hta',
  '.jar',
  '.lnk',
  '.pif',
  '.reg',
  '.docm',
  '.xlsm',
  '.pptm',
  '.dotm',
  '.xltm',
  '.potm',
  '.html',
  '.htm',
  '.xhtml',
  '.svg',
  '.svgz',
  '.app',
  '.dmg',
  '.pkg',
  '.elf',
  '.so',
  '.dylib',
]);

export function getFilenameExtension(filename: string): string {
  const trimmed = filename.trim();
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0) {
    return '';
  }
  return trimmed.slice(dot).toLowerCase();
}

/**
 * Sanitize and validate a target filename before committing to Drive.
 * Strips ASCII control characters, Unicode BiDi override characters, path separators,
 * and rejects traversal (`..`), empty names, overly long names, or dangerous extensions.
 */
export function sanitizeTargetFilename(rawFilename: string): {
  filename: string;
  valid: boolean;
  reason: string | null;
} {
  if (typeof rawFilename !== 'string') {
    return { filename: '', valid: false, reason: 'Filename must be a string' };
  }

  // Reject path separators or parent traversal explicitly before normalizing.
  if (rawFilename.includes('/') || rawFilename.includes('\\') || rawFilename.includes('\0')) {
    return { filename: '', valid: false, reason: 'Filename must not contain path separators or null bytes' };
  }

  // Strip control chars (0x00-0x1F, 0x7F) and BiDi spoofing overrides (U+202A..202E, U+2066..2069).
  const cleaned = rawFilename
    .replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();

  if (cleaned === '' || cleaned === '.' || cleaned === '..' || cleaned.includes('..')) {
    return { filename: '', valid: false, reason: 'Filename contains invalid traversal or is empty' };
  }

  if (cleaned.length > 255) {
    return { filename: '', valid: false, reason: 'Filename exceeds 255 character limit' };
  }

  const ext = getFilenameExtension(cleaned);
  if (ext !== '' && DANGEROUS_EXTENSIONS.has(ext)) {
    return { filename: cleaned, valid: false, reason: `Dangerous attachment extension blocked (${ext})` };
  }

  return { filename: cleaned, valid: true, reason: null };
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
  // WebP
  if (isWebpBytes(bytes)) {
    return 'image/webp';
  }
  // ZIP (local file header, empty archive, or spanned archive)
  if (
    startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWithBytes(bytes, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWithBytes(bytes, [0x50, 0x4b, 0x07, 0x08])
  ) {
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
  // Mach-O 32/64-bit & Universal/Fat binaries
  if (
    startsWithBytes(bytes, [0xfe, 0xed, 0xfa, 0xce]) ||
    startsWithBytes(bytes, [0xfe, 0xed, 0xfa, 0xcf]) ||
    startsWithBytes(bytes, [0xce, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(bytes, [0xcf, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(bytes, [0xca, 0xfe, 0xba, 0xbe]) ||
    startsWithBytes(bytes, [0xbe, 0xba, 0xfe, 0xca])
  ) {
    return 'application/x-mach-binary';
  }
  // Windows Shell Link (.lnk)
  if (startsWithBytes(bytes, [0x4c, 0x00, 0x00, 0x00, 0x01, 0x14, 0x02, 0x00])) {
    return 'application/x-ms-shortcut';
  }
  // Shebang script (#!)
  if (startsWithBytes(bytes, [0x23, 0x21])) {
    return 'text/x-shellscript';
  }

  const head = utf8Decode(bytes.subarray(0, 512)).trimStart().toLowerCase();
  if (
    head.startsWith('<svg') ||
    (head.startsWith('<?xml') && /<svg[\s>]/i.test(head))
  ) {
    return 'image/svg+xml';
  }
  if (
    head.startsWith('<!doctype html') ||
    head.startsWith('<html') ||
    head.startsWith('<script') ||
    head.startsWith('<head') ||
    head.startsWith('<body') ||
    head.startsWith('<iframe') ||
    head.startsWith('<object')
  ) {
    return 'text/html';
  }
  return 'application/octet-stream';
}

const DANGEROUS_MIMES: ReadonlySet<string> = new Set([
  'application/x-elf',
  'application/x-msdownload',
  'application/x-dosexec',
  'application/x-mach-binary',
  'application/x-executable',
  'application/x-sharedlib',
  'application/x-ms-shortcut',
  'application/hta',
  'application/java-archive',
  'text/x-shellscript',
  'application/x-sh',
  'application/javascript',
  'text/javascript',
  'application/ecmascript',
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
  'application/vnd.ms-word.document.macroenabled.12',
  'application/vnd.ms-excel.sheet.macroenabled.12',
  'application/vnd.ms-powerpoint.presentation.macroenabled.12',
]);

const SAFE_ZIP_BASED_OOXML_MIMES: ReadonlySet<string> = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

const SAFE_TEXT_DECLARED_MIMES: ReadonlySet<string> = new Set([
  'text/plain',
  'text/csv',
  'text/markdown',
  'application/json',
  'message/rfc822',
  'application/octet-stream',
]);

/**
 * Probe attachment format by magic bytes, declared MIME, and extension.
 * Blocks executables, HTML/SVG active content, macro Office documents, and spoofed MIME types.
 * Produces `verifiedMimeType` for downstream Drive commits so raw declared MIME is never blindly trusted.
 */
export function probeAttachmentFormat(
  filename: string,
  declaredMimeType: string,
  bytes: Uint8Array,
): AttachmentFormatProbe {
  const normalizedDeclared = declaredMimeType.split(';')[0]!.trim().toLowerCase();
  const sniffed = sniffMimeFromBytes(bytes);
  const ext = getFilenameExtension(filename);

  const dangerousExecutable =
    DANGEROUS_MIMES.has(sniffed) ||
    DANGEROUS_MIMES.has(normalizedDeclared) ||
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
      normalizedDeclared === 'image/gif' ||
      normalizedDeclared === 'image/webp') &&
    sniffed !== normalizedDeclared
  ) {
    mimeMismatch = true;
    reason = `Declared image MIME (${normalizedDeclared}) does not match magic bytes (${sniffed})`;
  } else if (
    (normalizedDeclared.startsWith('text/plain') || normalizedDeclared === 'application/pdf') &&
    (sniffed === 'text/html' || sniffed === 'image/svg+xml')
  ) {
    mimeMismatch = true;
    reason = `Declared MIME (${normalizedDeclared}) conflicts with active content signature (${sniffed})`;
  } else if (SAFE_ZIP_BASED_OOXML_MIMES.has(normalizedDeclared) && sniffed !== 'application/zip') {
    mimeMismatch = true;
    reason = `Declared OOXML MIME (${normalizedDeclared}) does not match ZIP container signature (${sniffed})`;
  }

  if (dangerousExecutable && reason === null) {
    reason = `Dangerous attachment type blocked (${ext || sniffed || normalizedDeclared})`;
  }

  let verifiedMimeType = sniffed;
  if (sniffed === 'application/zip' && SAFE_ZIP_BASED_OOXML_MIMES.has(normalizedDeclared) && !dangerousExecutable) {
    verifiedMimeType = normalizedDeclared;
  } else if (sniffed === 'application/octet-stream' && SAFE_TEXT_DECLARED_MIMES.has(normalizedDeclared)) {
    verifiedMimeType = normalizedDeclared;
  }

  const canOpenInPdfViewer =
    isRealPdf && normalizedDeclared === 'application/pdf' && !mimeMismatch && !dangerousExecutable;

  return {
    filename,
    declaredMimeType: normalizedDeclared,
    sniffedMimeType: sniffed,
    verifiedMimeType,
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

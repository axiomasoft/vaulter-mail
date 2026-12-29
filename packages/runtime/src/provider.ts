import {
  computeSha256Hex,
  computeSha256Text,
  generateOpaqueToken,
  generateUuid,
} from './crypto.js';
import {
  assertNonEmptyId,
  buildOfficeHandoff,
  buildPdfViewerHandoff,
  DEFAULT_MAX_ATTACHMENT_BYTES,
  DEFAULT_MAX_HTML_BYTES,
  makeAttachmentKey,
  makeFolderKey,
  makeMailboxKey,
  makeMessageKey,
  makeThreadKey,
  probeAttachmentFormat,
  sanitizeMailHtml,
  sanitizeTargetFilename,
  type AttachmentFormatProbe,
  type OfficeHandoffPayload,
  type PdfViewerHandoff,
  type SanitizedMailHtml,
} from './messages.js';

export const DEFAULT_MAX_PAGE_SIZE = 100;
export const DEFAULT_HANDLE_TTL_SECONDS = 300;
export const DEFAULT_MAX_HANDLE_TTL_SECONDS = 3600;

export type MailErrorCode =
  | 'send_not_supported'
  | 'account_not_found'
  | 'account_revoked'
  | 'mailbox_not_found'
  | 'cursor_mismatch'
  | 'message_not_found'
  | 'message_deleted'
  | 'attachment_not_found'
  | 'handle_invalid'
  | 'handle_expired'
  | 'handle_revoked'
  | 'invalid_ttl'
  | 'invalid_filename'
  | 'limit_exceeded'
  | 'idempotency_payload_mismatch'
  | 'unauthorized'
  | 'destination_revoked'
  | 'source_verification_failed'
  | 'oversize_attachment'
  | 'scan_rejected'
  | 'commit_failed';

export class MailProviderError extends Error {
  readonly code: MailErrorCode;

  constructor(code: MailErrorCode, message: string) {
    super(message);
    this.name = 'MailProviderError';
    this.code = code;
  }
}

export type MailPermission = 'mail.read' | 'mail.attachment.handle' | 'mail.export.drive';

export interface MailRetentionPolicy {
  deleteMessageDeletesDriveCopy: false;
  disconnectAccountDeletesDriveCopy: false;
  handleTtlSeconds: number;
}

export interface MailAccount {
  id: string;
  providerId: string;
  address: string;
  displayName: string;
  /** Opaque host vault reference; plaintext secrets are never stored in vaulter-mail or exposed in public views. */
  secretRef: string;
  permissions: readonly MailPermission[];
  retentionPolicy: MailRetentionPolicy;
  status: 'active' | 'revoked';
  epoch: number;
  revokedAt: string | null;
}

/**
 * Public UI/API projection of MailAccount: strictly omits `secretRef`.
 */
export type PublicMailAccount = Omit<MailAccount, 'secretRef'>;

export interface Mailbox {
  key: string;
  id: string;
  accountId: string;
  providerMailboxId: string;
  name: string;
}

export interface Folder {
  key: string;
  accountId: string;
  mailboxId: string;
  providerFolderId: string;
  name: string;
  role: 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash' | 'custom';
}

/**
 * Separate mailbox provider cursor.
 * Intentionally decoupled from Drive change feed cursors.
 */
export interface MailCursor {
  accountId: string;
  mailboxId: string;
  providerCursor: string;
  pageToken: string | null;
  epoch: number;
  generation: number;
  updatedAt: string;
}

export interface Thread {
  key: string;
  accountId: string;
  mailboxId: string;
  providerThreadId: string;
  subject: string;
  messageKeys: string[];
  updatedAt: string;
}

export interface AttachmentMetadata {
  key: string;
  id: string;
  accountId: string;
  mailboxId: string;
  messageKey: string;
  providerMessageId: string;
  providerAttachmentId: string;
  filename: string;
  declaredMimeType: string;
  sizeBytes: number;
  sha256: string | null;
}

export interface MailMessage {
  key: string;
  accountId: string;
  mailboxId: string;
  folderKey: string;
  threadKey: string;
  threadId: string;
  providerMessageId: string;
  subject: string;
  from: string;
  to: readonly string[];
  cc: readonly string[];
  sentAt: string;
  textBody: string;
  htmlPreview: SanitizedMailHtml;
  attachmentKeys: string[];
  deletedInProvider: boolean;
}

export interface AttachmentHandle {
  token: string;
  accountId: string;
  accountEpoch: number;
  mailboxId: string;
  messageKey: string;
  attachmentKey: string;
  providerAttachmentId: string;
  principalId: string;
  workspaceId: string;
  filename: string;
  declaredMimeType: string;
  sizeBytes: number;
  issuedAt: string;
  expiresAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
}

export interface MailProviderActor {
  principalId: string;
  workspaceId: string;
}

export interface AuthorizationPort {
  canReadMail(actor: MailProviderActor, accountId: string): boolean | Promise<boolean>;
  canSaveToDrive(
    actor: MailProviderActor,
    destinationFolderId: string,
  ): boolean | Promise<boolean>;
}

export interface ScanResult {
  status: 'clean' | 'infected' | 'error';
  reason?: string;
}

export interface ScannerPort {
  scan(
    bytes: Uint8Array,
    context: {
      operationId: string;
      filename: string;
      mimeType: string;
      sha256: string;
    },
  ): ScanResult | Promise<ScanResult>;
}

export interface DriveObjectRecord {
  driveObjectId: string;
  workspaceId: string;
  destinationFolderId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  bytes: Uint8Array;
  originOperationId: string;
  committedAt: string;
}

export interface DriveSavePort {
  commit(input: {
    operationId: string;
    workspaceId: string;
    destinationFolderId: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    bytes: Uint8Array;
  }): Promise<{ driveObjectId: string; committedAt: string }>;
  getObject(driveObjectId: string): DriveObjectRecord | null | Promise<DriveObjectRecord | null>;
}

export type SaveReceiptStatus = 'committed' | 'aborted' | 'failed';

/**
 * Independent receipt stored outside mail records so message deletion or
 * mail account disconnect never erases confirmed Drive save evidence.
 */
export interface SaveReceipt {
  receiptId: string;
  operationId: string;
  requestFingerprint: string;
  principalId: string;
  status: SaveReceiptStatus;
  workspaceId: string;
  destinationFolderId: string;
  driveObjectId: string | null;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string | null;
  sourceAccountId: string;
  sourceMailboxId: string;
  sourceMessageKey: string;
  sourceAttachmentKey: string;
  sourceAttachmentId: string;
  verifiedAt: string | null;
  scannedAt: string | null;
  committedAt: string | null;
  errorCode: MailErrorCode | null;
  errorMessage: string | null;
}

function makeWorkspaceOperationKey(workspaceId: string, operationId: string): string {
  return `op:v1:${JSON.stringify([workspaceId, operationId])}`;
}

export class SaveReceiptStore {
  private readonly byId = new Map<string, SaveReceipt>();
  private readonly byWorkspaceOperation = new Map<string, SaveReceipt>();

  put(receipt: SaveReceipt): SaveReceipt {
    const copy: SaveReceipt = { ...receipt };
    this.byId.set(copy.receiptId, copy);
    this.byWorkspaceOperation.set(
      makeWorkspaceOperationKey(copy.workspaceId, copy.operationId),
      copy,
    );
    return copy;
  }

  getById(receiptId: string): SaveReceipt | null {
    const found = this.byId.get(receiptId);
    return found ? { ...found } : null;
  }

  getByWorkspaceOperation(workspaceId: string, operationId: string): SaveReceipt | null {
    const found = this.byWorkspaceOperation.get(
      makeWorkspaceOperationKey(workspaceId, operationId),
    );
    return found ? { ...found } : null;
  }

  listForWorkspace(workspaceId: string): SaveReceipt[] {
    const out: SaveReceipt[] = [];
    for (const entry of this.byId.values()) {
      if (entry.workspaceId === workspaceId) {
        out.push({ ...entry });
      }
    }
    return out;
  }
}

export class InMemoryDriveSavePort implements DriveSavePort {
  private readonly objects = new Map<string, DriveObjectRecord>();
  private readonly byWorkspaceOperation = new Map<string, DriveObjectRecord>();

  async commit(input: {
    operationId: string;
    workspaceId: string;
    destinationFolderId: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
    sha256: string;
    bytes: Uint8Array;
  }): Promise<{ driveObjectId: string; committedAt: string }> {
    const opKey = makeWorkspaceOperationKey(input.workspaceId, input.operationId);
    const existing = this.byWorkspaceOperation.get(opKey);
    if (existing) {
      if (
        existing.destinationFolderId !== input.destinationFolderId ||
        existing.name !== input.name ||
        existing.mimeType !== input.mimeType ||
        existing.sha256 !== input.sha256
      ) {
        throw new MailProviderError(
          'idempotency_payload_mismatch',
          `Operation "${input.operationId}" was already committed with different parameters`,
        );
      }
      return { driveObjectId: existing.driveObjectId, committedAt: existing.committedAt };
    }
    const driveObjectId = `drv_${generateUuid()}`;
    const committedAt = new Date().toISOString();
    const record: DriveObjectRecord = {
      driveObjectId,
      workspaceId: input.workspaceId,
      destinationFolderId: input.destinationFolderId,
      name: input.name,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      sha256: input.sha256,
      bytes: new Uint8Array(input.bytes),
      originOperationId: input.operationId,
      committedAt,
    };
    this.objects.set(driveObjectId, record);
    this.byWorkspaceOperation.set(opKey, record);
    return { driveObjectId, committedAt };
  }

  getObject(driveObjectId: string): DriveObjectRecord | null {
    const found = this.objects.get(driveObjectId);
    return found ? { ...found, bytes: new Uint8Array(found.bytes) } : null;
  }

  count(): number {
    return this.objects.size;
  }
}

export interface IncomingFolder {
  providerFolderId: string;
  name: string;
  role: Folder['role'];
}

export interface IncomingAttachment {
  providerAttachmentId: string;
  filename: string;
  declaredMimeType: string;
  sizeBytes: number;
  sha256?: string | null;
  bytes: Uint8Array;
}

export interface IncomingMessage {
  providerMessageId: string;
  providerThreadId: string;
  providerFolderId: string;
  subject: string;
  from: string;
  to: readonly string[];
  cc?: readonly string[];
  sentAt: string;
  textBody?: string;
  htmlBody?: string;
  attachments?: readonly IncomingAttachment[];
}

export interface MailSyncPage {
  accountId: string;
  mailboxId: string;
  expectedCursor: string | null;
  nextCursor: string;
  pageToken?: string | null;
  folders?: readonly IncomingFolder[];
  messages: readonly IncomingMessage[];
}

export interface MailSyncSummary {
  accountId: string;
  mailboxId: string;
  addedMessages: number;
  updatedMessages: number;
  deduplicatedMessages: number;
  addedAttachments: number;
  deduplicatedAttachments: number;
  cursor: MailCursor;
}

export interface ReadOnlyMailProviderOptions {
  authorization: AuthorizationPort;
  scanner: ScannerPort;
  driveSave: DriveSavePort;
  receiptStore?: SaveReceiptStore;
  maxAttachmentBytes?: number;
  maxHtmlBytes?: number;
  maxPageSize?: number;
  defaultHandleTtlSeconds?: number;
  maxHandleTtlSeconds?: number;
  allowSafeInlineDataImages?: boolean;
  clock?: () => Date;
}

export interface SaveAttachmentInput {
  operationId: string;
  handleToken: string;
  actor: MailProviderActor;
  destinationFolderId: string;
  targetFilename?: string;
}

export interface OpenedAttachmentResult {
  handle: AttachmentHandle;
  attachment: AttachmentMetadata;
  probe: AttachmentFormatProbe;
  pdfViewerHandoff: PdfViewerHandoff | null;
}

export interface SavedCopyStatus {
  receipt: SaveReceipt;
  driveObjectExists: boolean;
  driveObject: Omit<DriveObjectRecord, 'bytes'> | null;
  mailAccountActive: boolean;
  mailMessageDeleted: boolean;
}

const DEFAULT_READ_ONLY_PERMISSIONS: readonly MailPermission[] = Object.freeze([
  'mail.read',
  'mail.attachment.handle',
  'mail.export.drive',
]);

function toPublicAccount(account: MailAccount): PublicMailAccount {
  const { secretRef: _omitted, ...publicView } = account;
  return {
    ...publicView,
    permissions: [...publicView.permissions],
    retentionPolicy: { ...publicView.retentionPolicy },
  };
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, idx) => item === b[idx]);
}

function assertValidActor(actor: MailProviderActor): void {
  assertNonEmptyId(actor.principalId, 'actor.principalId');
  assertNonEmptyId(actor.workspaceId, 'actor.workspaceId');
}

function computeSaveRequestFingerprint(input: {
  handleToken: string;
  destinationFolderId: string;
  targetFilename: string | null;
}): string {
  return computeSha256Text(
    JSON.stringify({
      handleToken: input.handleToken,
      destinationFolderId: input.destinationFolderId,
      targetFilename: input.targetFilename,
    }),
  );
}

interface InFlightSaveEntry {
  principalId: string;
  fingerprint: string;
  promise: Promise<SaveReceipt>;
}

/**
 * Hardened Read-Only Mail Provider for Vaulter Office.
 *
 * Security & correctness invariants:
 * - Zero send capability in read-only runtime mode.
 * - `secretRef` is stored privately and NEVER exposed via `getAccount` / `PublicMailAccount`.
 * - Strictly monotonic `epoch` per account ID across disconnect/re-registration.
 * - Every read, list, handle, delete, disconnect, and save call enforces actor authorization.
 * - Actor-bound (`principalId`, `workspaceId`) & epoch-bound opaque handles with validated finite integer TTLs.
 * - Workspace-scoped `(workspaceId, operationId)` idempotency with actor ownership, SHA-256 request
 *   payload digest mismatch detection (`idempotency_payload_mismatch`), and in-flight mutex deduplication.
 * - Target filename sanitization & dangerous extension blocking on BOTH original & target filenames.
 * - Verified canonical MIME (`probe.verifiedMimeType`) passed to Drive commit, never raw declared MIME.
 * - Atomic `syncPage` validating cursor CAS, `maxPageSize`, `maxAttachmentBytes`, and epoch before mutating state.
 * - `disconnectAccount` purges local mailbox/message/attachment state while preserving confirmed Drive copies and receipts.
 */
export class ReadOnlyMailProvider {
  readonly mode = 'read-only' as const;
  readonly sendEnabled = false as const;

  private readonly authorization: AuthorizationPort;
  private readonly scanner: ScannerPort;
  private readonly driveSave: DriveSavePort;
  readonly receipts: SaveReceiptStore;
  private readonly maxAttachmentBytes: number;
  private readonly maxHtmlBytes: number;
  private readonly maxPageSize: number;
  private readonly defaultHandleTtlSeconds: number;
  private readonly maxHandleTtlSeconds: number;
  private readonly allowSafeInlineDataImages: boolean;
  private readonly clock: () => Date;

  private readonly accounts = new Map<string, MailAccount>();
  private readonly highestEpochs = new Map<string, number>();
  private readonly mailboxes = new Map<string, Mailbox>();
  private readonly folders = new Map<string, Folder>();
  private readonly cursors = new Map<string, MailCursor>();
  private readonly threads = new Map<string, Thread>();
  private readonly messages = new Map<string, MailMessage>();
  private readonly attachments = new Map<string, AttachmentMetadata>();
  private readonly attachmentBytes = new Map<string, Uint8Array>();
  private readonly handles = new Map<string, AttachmentHandle>();
  private readonly inFlightSaves = new Map<string, InFlightSaveEntry>();

  constructor(options: ReadOnlyMailProviderOptions) {
    this.authorization = options.authorization;
    this.scanner = options.scanner;
    this.driveSave = options.driveSave;
    this.receipts = options.receiptStore ?? new SaveReceiptStore();
    this.maxAttachmentBytes = options.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
    this.maxHtmlBytes = options.maxHtmlBytes ?? DEFAULT_MAX_HTML_BYTES;
    this.maxPageSize = options.maxPageSize ?? DEFAULT_MAX_PAGE_SIZE;
    this.maxHandleTtlSeconds = options.maxHandleTtlSeconds ?? DEFAULT_MAX_HANDLE_TTL_SECONDS;
    this.defaultHandleTtlSeconds = this.validateTtl(
      options.defaultHandleTtlSeconds ?? DEFAULT_HANDLE_TTL_SECONDS,
    );
    this.allowSafeInlineDataImages = options.allowSafeInlineDataImages === true;
    this.clock = options.clock ?? (() => new Date());
  }

  /**
   * Explicitly reject any attempt to execute a mail send command in this read-only module.
   */
  assertCommandAllowed(commandId: string): void {
    const normalized = commandId.trim().toLowerCase();
    if (
      normalized === 'send' ||
      normalized === 'mail.send' ||
      normalized === 'message.send' ||
      normalized === 'compose' ||
      normalized.endsWith('.send')
    ) {
      throw new MailProviderError(
        'send_not_supported',
        'Mail sending is disabled in read-only mode; opt-in compose requires recipient confirmation and outbox tracking.',
      );
    }
  }

  registerAccount(input: {
    id: string;
    providerId: string;
    address: string;
    displayName: string;
    secretRef: string;
    handleTtlSeconds?: number;
  }): PublicMailAccount {
    const id = assertNonEmptyId(input.id, 'account.id');
    const providerId = assertNonEmptyId(input.providerId, 'account.providerId');
    const secretRef = assertNonEmptyId(input.secretRef, 'account.secretRef');
    const ttl = this.validateTtl(input.handleTtlSeconds ?? this.defaultHandleTtlSeconds);

    // Strictly monotonic epoch: re-registering an existing or previously revoked account NEVER resets to 1.
    const prevEpoch = Math.max(
      this.highestEpochs.get(id) ?? 0,
      this.accounts.get(id)?.epoch ?? 0,
    );
    const nextEpoch = prevEpoch + 1;
    this.highestEpochs.set(id, nextEpoch);

    // If re-registering over an existing account, revoke any older epoch handles.
    for (const handle of this.handles.values()) {
      if (handle.accountId === id && handle.revokedAt === null) {
        this.revokeHandleInternal(handle.token, 'account_reregistered');
      }
    }

    const account: MailAccount = {
      id,
      providerId,
      address: input.address,
      displayName: input.displayName,
      secretRef,
      permissions: DEFAULT_READ_ONLY_PERMISSIONS,
      retentionPolicy: {
        deleteMessageDeletesDriveCopy: false,
        disconnectAccountDeletesDriveCopy: false,
        handleTtlSeconds: ttl,
      },
      status: 'active',
      epoch: nextEpoch,
      revokedAt: null,
    };
    this.accounts.set(id, account);
    return toPublicAccount(account);
  }

  async getAccount(accountId: string, actor: MailProviderActor): Promise<PublicMailAccount | null> {
    assertValidActor(actor);
    const account = this.accounts.get(accountId);
    if (!account) {
      return null;
    }
    const canRead = await this.authorization.canReadMail(actor, account.id);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to read mail account "${account.id}"`,
      );
    }
    return toPublicAccount(account);
  }

  registerMailbox(input: {
    id: string;
    accountId: string;
    providerMailboxId: string;
    name: string;
  }): Mailbox {
    const account = this.requireActiveAccount(input.accountId);
    const key = makeMailboxKey(account.id, input.id);
    const mailbox: Mailbox = {
      key,
      id: assertNonEmptyId(input.id, 'mailbox.id'),
      accountId: account.id,
      providerMailboxId: assertNonEmptyId(input.providerMailboxId, 'mailbox.providerMailboxId'),
      name: input.name,
    };
    this.mailboxes.set(key, mailbox);
    return { ...mailbox };
  }

  async getMailboxCursor(
    accountId: string,
    mailboxId: string,
    actor: MailProviderActor,
  ): Promise<MailCursor | null> {
    assertValidActor(actor);
    this.requireActiveAccount(accountId);
    const canRead = await this.authorization.canReadMail(actor, accountId);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to read mailbox cursor for account "${accountId}"`,
      );
    }
    const cursor = this.cursors.get(makeMailboxKey(accountId, mailboxId));
    return cursor ? { ...cursor } : null;
  }

  /**
   * Atomically and idempotently ingest a page from the mail provider using the mailbox's separate cursor.
   * Validates ALL items, limits (`maxPageSize`, `maxAttachmentBytes`), cursor CAS, and epoch BEFORE mutating state.
   */
  async syncPage(page: MailSyncPage, actor: MailProviderActor): Promise<MailSyncSummary> {
    assertValidActor(actor);
    assertNonEmptyId(page.nextCursor, 'page.nextCursor');

    const account = this.requireActiveAccount(page.accountId);
    const startEpoch = account.epoch;
    const canRead = await this.authorization.canReadMail(actor, account.id);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to read mail account "${account.id}"`,
      );
    }

    const mailboxKey = makeMailboxKey(account.id, page.mailboxId);
    if (!this.mailboxes.has(mailboxKey)) {
      throw new MailProviderError(
        'mailbox_not_found',
        `Mailbox "${page.mailboxId}" not found for account "${account.id}"`,
      );
    }

    if (page.messages.length > this.maxPageSize) {
      throw new MailProviderError(
        'limit_exceeded',
        `Sync page contains ${page.messages.length} messages, exceeding maxPageSize (${this.maxPageSize})`,
      );
    }

    const existingCursor = this.cursors.get(mailboxKey) ?? null;
    if (existingCursor === null && page.expectedCursor !== null) {
      throw new MailProviderError(
        'cursor_mismatch',
        `Expected cursor "${page.expectedCursor}" but mailbox has no persisted cursor`,
      );
    }
    if (existingCursor !== null && page.expectedCursor === null) {
      throw new MailProviderError(
        'cursor_mismatch',
        `Expected null cursor but mailbox already has persisted cursor "${existingCursor.providerCursor}"`,
      );
    }
    if (existingCursor !== null && existingCursor.providerCursor !== page.expectedCursor) {
      throw new MailProviderError(
        'cursor_mismatch',
        `Expected cursor "${page.expectedCursor}" does not match current mailbox cursor "${existingCursor.providerCursor}"`,
      );
    }

    // Phase 1: Stage & validate all folders, messages, and attachments BEFORE mutating state.
    const stagedFolders: Folder[] = [];
    for (const incomingFolder of page.folders ?? []) {
      const folderKey = makeFolderKey(account.id, page.mailboxId, incomingFolder.providerFolderId);
      stagedFolders.push({
        key: folderKey,
        accountId: account.id,
        mailboxId: page.mailboxId,
        providerFolderId: incomingFolder.providerFolderId,
        name: incomingFolder.name,
        role: incomingFolder.role,
      });
    }

    interface StagedAttachment {
      meta: AttachmentMetadata;
      bytes: Uint8Array;
    }

    interface StagedMessage {
      message: MailMessage;
      attachments: StagedAttachment[];
    }

    const stagedMessages: StagedMessage[] = [];
    const seenAttachmentKeysInPage = new Set<string>();

    for (const incoming of page.messages) {
      this.requireActiveAccountEpoch(account.id, startEpoch);

      const messageKey = makeMessageKey(account.id, incoming.providerMessageId);
      const folderKey = makeFolderKey(account.id, page.mailboxId, incoming.providerFolderId);
      const threadKey = makeThreadKey(account.id, incoming.providerThreadId);

      const htmlPreview = sanitizeMailHtml(incoming.htmlBody ?? '', {
        maxBytes: this.maxHtmlBytes,
        allowSafeInlineDataImages: this.allowSafeInlineDataImages,
      });
      const textBody = incoming.textBody ?? htmlPreview.plainText;

      const attachmentKeys: string[] = [];
      const stagedAtts: StagedAttachment[] = [];

      for (const att of incoming.attachments ?? []) {
        if (att.sizeBytes < 0 || !Number.isFinite(att.sizeBytes)) {
          throw new MailProviderError(
            'source_verification_failed',
            `Attachment "${att.filename}" has invalid sizeBytes`,
          );
        }
        if (att.bytes.byteLength > this.maxAttachmentBytes || att.sizeBytes > this.maxAttachmentBytes) {
          throw new MailProviderError(
            'oversize_attachment',
            `Attachment "${att.filename}" exceeds maximum allowed size (${this.maxAttachmentBytes} bytes)`,
          );
        }

        const attachmentKey = makeAttachmentKey(
          account.id,
          incoming.providerMessageId,
          att.providerAttachmentId,
        );
        attachmentKeys.push(attachmentKey);

        if (!this.attachments.has(attachmentKey) && !seenAttachmentKeysInPage.has(attachmentKey)) {
          seenAttachmentKeysInPage.add(attachmentKey);
          const sha256 = att.sha256 ?? computeSha256Hex(att.bytes);
          stagedAtts.push({
            meta: {
              key: attachmentKey,
              id: attachmentKey,
              accountId: account.id,
              mailboxId: page.mailboxId,
              messageKey,
              providerMessageId: incoming.providerMessageId,
              providerAttachmentId: att.providerAttachmentId,
              filename: att.filename,
              declaredMimeType: att.declaredMimeType.split(';')[0]!.trim().toLowerCase(),
              sizeBytes: att.sizeBytes,
              sha256,
            },
            bytes: new Uint8Array(att.bytes),
          });
        }
      }

      stagedMessages.push({
        message: {
          key: messageKey,
          accountId: account.id,
          mailboxId: page.mailboxId,
          folderKey,
          threadKey,
          threadId: incoming.providerThreadId,
          providerMessageId: incoming.providerMessageId,
          subject: incoming.subject,
          from: incoming.from,
          to: [...incoming.to],
          cc: [...(incoming.cc ?? [])],
          sentAt: incoming.sentAt,
          textBody,
          htmlPreview,
          attachmentKeys,
          deletedInProvider: false,
        },
        attachments: stagedAtts,
      });
    }

    // Final epoch check right before synchronous atomic commit.
    this.requireActiveAccountEpoch(account.id, startEpoch);

    // Phase 2: Synchronous atomic commit to local state.
    for (const folder of stagedFolders) {
      this.folders.set(folder.key, folder);
    }

    let addedMessages = 0;
    let updatedMessages = 0;
    let deduplicatedMessages = 0;
    let addedAttachments = 0;
    let deduplicatedAttachments = 0;

    for (const staged of stagedMessages) {
      for (const attKey of staged.message.attachmentKeys) {
        if (this.attachments.has(attKey)) {
          deduplicatedAttachments++;
        }
      }
      for (const att of staged.attachments) {
        if (!this.attachments.has(att.meta.key)) {
          this.attachments.set(att.meta.key, att.meta);
          this.attachmentBytes.set(att.meta.key, att.bytes);
          addedAttachments++;
        }
      }

      const existingMsg = this.messages.get(staged.message.key);
      if (!existingMsg) {
        this.messages.set(staged.message.key, staged.message);
        addedMessages++;
      } else {
        const sameContent =
          existingMsg.folderKey === staged.message.folderKey &&
          existingMsg.threadKey === staged.message.threadKey &&
          existingMsg.subject === staged.message.subject &&
          existingMsg.from === staged.message.from &&
          sameStringArray(existingMsg.to, staged.message.to) &&
          sameStringArray(existingMsg.cc, staged.message.cc) &&
          existingMsg.sentAt === staged.message.sentAt &&
          existingMsg.textBody === staged.message.textBody &&
          existingMsg.htmlPreview.html === staged.message.htmlPreview.html &&
          existingMsg.deletedInProvider === staged.message.deletedInProvider &&
          sameStringArray(existingMsg.attachmentKeys, staged.message.attachmentKeys);

        if (sameContent) {
          deduplicatedMessages++;
        } else {
          this.messages.set(staged.message.key, staged.message);
          updatedMessages++;
        }
      }

      const existingThread = this.threads.get(staged.message.threadKey);
      if (!existingThread) {
        this.threads.set(staged.message.threadKey, {
          key: staged.message.threadKey,
          accountId: account.id,
          mailboxId: page.mailboxId,
          providerThreadId: staged.message.threadId,
          subject: staged.message.subject,
          messageKeys: [staged.message.key],
          updatedAt: staged.message.sentAt,
        });
      } else if (!existingThread.messageKeys.includes(staged.message.key)) {
        existingThread.messageKeys.push(staged.message.key);
        if (staged.message.sentAt > existingThread.updatedAt) {
          existingThread.updatedAt = staged.message.sentAt;
        }
      }
    }

    const cursor: MailCursor = {
      accountId: account.id,
      mailboxId: page.mailboxId,
      providerCursor: page.nextCursor,
      pageToken: page.pageToken ?? null,
      epoch: startEpoch,
      generation: existingCursor ? existingCursor.generation + 1 : 1,
      updatedAt: this.clock().toISOString(),
    };
    this.cursors.set(mailboxKey, cursor);

    return {
      accountId: account.id,
      mailboxId: page.mailboxId,
      addedMessages,
      updatedMessages,
      deduplicatedMessages,
      addedAttachments,
      deduplicatedAttachments,
      cursor: { ...cursor },
    };
  }

  async getMessage(messageKey: string, actor: MailProviderActor): Promise<MailMessage> {
    assertValidActor(actor);
    const message = this.messages.get(messageKey);
    if (!message) {
      throw new MailProviderError('message_not_found', `Message "${messageKey}" not found`);
    }
    this.requireActiveAccount(message.accountId);
    const canRead = await this.authorization.canReadMail(actor, message.accountId);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to read message "${messageKey}"`,
      );
    }
    return this.cloneMessage(message);
  }

  async listMessages(
    accountId: string,
    actor: MailProviderActor,
    mailboxId?: string,
  ): Promise<MailMessage[]> {
    assertValidActor(actor);
    this.requireActiveAccount(accountId);
    const canRead = await this.authorization.canReadMail(actor, accountId);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to list messages for account "${accountId}"`,
      );
    }
    const out: MailMessage[] = [];
    for (const message of this.messages.values()) {
      if (message.accountId !== accountId) {
        continue;
      }
      if (mailboxId !== undefined && message.mailboxId !== mailboxId) {
        continue;
      }
      out.push(this.cloneMessage(message));
    }
    return out;
  }

  async listFolders(
    accountId: string,
    actor: MailProviderActor,
    mailboxId?: string,
  ): Promise<Folder[]> {
    assertValidActor(actor);
    this.requireActiveAccount(accountId);
    const canRead = await this.authorization.canReadMail(actor, accountId);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to list folders for account "${accountId}"`,
      );
    }
    const out: Folder[] = [];
    for (const folder of this.folders.values()) {
      if (folder.accountId !== accountId) {
        continue;
      }
      if (mailboxId !== undefined && folder.mailboxId !== mailboxId) {
        continue;
      }
      out.push({ ...folder });
    }
    return out;
  }

  async listThreads(
    accountId: string,
    actor: MailProviderActor,
    mailboxId?: string,
  ): Promise<Thread[]> {
    assertValidActor(actor);
    this.requireActiveAccount(accountId);
    const canRead = await this.authorization.canReadMail(actor, accountId);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to list threads for account "${accountId}"`,
      );
    }
    const out: Thread[] = [];
    for (const thread of this.threads.values()) {
      if (thread.accountId !== accountId) {
        continue;
      }
      if (mailboxId !== undefined && thread.mailboxId !== mailboxId) {
        continue;
      }
      out.push({ ...thread, messageKeys: [...thread.messageKeys] });
    }
    return out;
  }

  async listAttachmentsForMessage(
    messageKey: string,
    actor: MailProviderActor,
  ): Promise<AttachmentMetadata[]> {
    assertValidActor(actor);
    const message = this.messages.get(messageKey);
    if (!message) {
      throw new MailProviderError('message_not_found', `Message "${messageKey}" not found`);
    }
    this.requireActiveAccount(message.accountId);
    const canRead = await this.authorization.canReadMail(actor, message.accountId);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to list attachments for message "${messageKey}"`,
      );
    }
    const out: AttachmentMetadata[] = [];
    for (const attKey of message.attachmentKeys) {
      const meta = this.attachments.get(attKey);
      if (meta) {
        out.push({ ...meta });
      }
    }
    return out;
  }

  /**
   * Issue a temporary actor-bound, workspace-bound, epoch-bound opaque handle for an attachment.
   */
  async createAttachmentHandle(
    messageKey: string,
    providerAttachmentId: string,
    actor: MailProviderActor,
    ttlSeconds?: number,
  ): Promise<AttachmentHandle> {
    assertValidActor(actor);
    const message = this.messages.get(messageKey);
    if (!message) {
      throw new MailProviderError('message_not_found', `Message "${messageKey}" not found`);
    }
    if (message.deletedInProvider) {
      throw new MailProviderError('message_deleted', `Message "${messageKey}" has been deleted`);
    }
    const account = this.requireActiveAccount(message.accountId);
    const canRead = await this.authorization.canReadMail(actor, account.id);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to access attachments of "${account.id}"`,
      );
    }

    const attachmentKey = makeAttachmentKey(
      message.accountId,
      message.providerMessageId,
      providerAttachmentId,
    );
    const attachment = this.attachments.get(attachmentKey);
    if (!attachment || !message.attachmentKeys.includes(attachmentKey)) {
      throw new MailProviderError(
        'attachment_not_found',
        `Attachment "${providerAttachmentId}" not found on message "${messageKey}"`,
      );
    }

    const effectiveTtl = this.validateTtl(ttlSeconds ?? account.retentionPolicy.handleTtlSeconds);
    const now = this.clock();
    const expiresAt = new Date(now.getTime() + effectiveTtl * 1000);
    const token = generateOpaqueToken('mhatt_', 24);

    const handle: AttachmentHandle = {
      token,
      accountId: account.id,
      accountEpoch: account.epoch,
      mailboxId: message.mailboxId,
      messageKey: message.key,
      attachmentKey,
      providerAttachmentId,
      principalId: actor.principalId,
      workspaceId: actor.workspaceId,
      filename: attachment.filename,
      declaredMimeType: attachment.declaredMimeType,
      sizeBytes: attachment.sizeBytes,
      issuedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString(),
      revokedAt: null,
      revokedReason: null,
    };
    this.handles.set(token, handle);
    return { ...handle };
  }

  /**
   * Resolve an actor-bound handle to inspect its format and build a restricted PF01 handoff for verified PDFs.
   */
  async openAttachmentForViewer(
    handleToken: string,
    actor: MailProviderActor,
  ): Promise<OpenedAttachmentResult> {
    assertValidActor(actor);
    const handle = this.requireValidHandle(handleToken, actor);
    const canRead = await this.authorization.canReadMail(actor, handle.accountId);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        'Actor is not authorized to read attachment handle',
      );
    }
    const attachment = this.attachments.get(handle.attachmentKey);
    const bytes = this.attachmentBytes.get(handle.attachmentKey);
    if (!attachment || !bytes) {
      throw new MailProviderError('attachment_not_found', 'Attachment bytes are unavailable');
    }
    const probe = probeAttachmentFormat(attachment.filename, attachment.declaredMimeType, bytes);
    const pdfViewerHandoff = buildPdfViewerHandoff(handle.token, probe);
    return {
      handle: { ...handle },
      attachment: { ...attachment },
      probe,
      pdfViewerHandoff,
    };
  }

  async buildOfficeHandoffForMessage(
    messageKey: string,
    actor: MailProviderActor,
    options: {
      selectedText?: string | null;
      handleToken?: string | null;
    } = {},
  ): Promise<OfficeHandoffPayload> {
    const message = await this.getMessage(messageKey, actor);
    let attachmentHandle: {
      handle: string;
      filename: string;
      declaredMimeType: string;
      sizeBytes: number;
      expiresAt: string;
    } | null = null;

    if (options.handleToken) {
      const handle = this.requireValidHandle(options.handleToken, actor);
      if (handle.messageKey !== message.key) {
        throw new MailProviderError(
          'handle_invalid',
          'Attachment handle does not belong to the specified message',
        );
      }
      attachmentHandle = {
        handle: handle.token,
        filename: handle.filename,
        declaredMimeType: handle.declaredMimeType,
        sizeBytes: handle.sizeBytes,
        expiresAt: handle.expiresAt,
      };
    }

    return buildOfficeHandoff({
      message,
      selectedText: options.selectedText ?? null,
      attachmentHandle,
    });
  }

  /**
   * Explicit command to save an attachment into Drive as an independent object.
   *
   * Pipeline:
   * 1. Workspace-scoped `(workspaceId, operationId)` idempotency + payload digest verification + in-flight mutex.
   * 2. Validate active account, actor-bound handle, TTL, epoch, and message state.
   * 3. Enforce `canReadMail(actor, handle.accountId)` BEFORE scan.
   * 4. Validate & sanitize `targetFilename` (blocking path traversal and dangerous extensions on BOTH names).
   * 5. Verify source (size cap, declared size, SHA-256, magic-byte & MIME probe).
   * 6. Check destination authorization (`canSaveToDrive`) BEFORE scan.
   * 7. Scan attachment bytes.
   * 8. Re-verify account epoch, handle validity, message state, `canReadMail`, and `canSaveToDrive` AFTER scan.
   * 9. Commit independent Drive object using `probe.verifiedMimeType` and persist workspace-scoped SaveReceipt.
   */
  async saveAttachmentToDrive(input: SaveAttachmentInput): Promise<SaveReceipt> {
    assertNonEmptyId(input.operationId, 'operationId');
    assertNonEmptyId(input.destinationFolderId, 'destinationFolderId');
    assertValidActor(input.actor);

    const opKey = makeWorkspaceOperationKey(input.actor.workspaceId, input.operationId);
    const fingerprint = computeSaveRequestFingerprint({
      handleToken: input.handleToken,
      destinationFolderId: input.destinationFolderId,
      targetFilename: input.targetFilename ?? null,
    });

    const existingReceipt = this.receipts.getByWorkspaceOperation(
      input.actor.workspaceId,
      input.operationId,
    );
    if (existingReceipt) {
      if (existingReceipt.principalId !== input.actor.principalId) {
        throw new MailProviderError(
          'unauthorized',
          'Actor is not authorized to replay another principal’s save operation',
        );
      }
      if (existingReceipt.requestFingerprint !== fingerprint) {
        throw new MailProviderError(
          'idempotency_payload_mismatch',
          `Operation "${input.operationId}" was already used with different request arguments`,
        );
      }
      return existingReceipt;
    }

    // Per-(workspaceId, operationId) in-flight mutex eliminates concurrent TOCTOU races.
    const inFlight = this.inFlightSaves.get(opKey);
    if (inFlight) {
      if (inFlight.principalId !== input.actor.principalId) {
        throw new MailProviderError(
          'unauthorized',
          'Actor is not authorized to attach to another principal’s in-flight save operation',
        );
      }
      if (inFlight.fingerprint !== fingerprint) {
        throw new MailProviderError(
          'idempotency_payload_mismatch',
          `Operation "${input.operationId}" is already in-flight with different request arguments`,
        );
      }
      return inFlight.promise;
    }

    const runPromise = this.executeSaveAttachmentToDrive(input, fingerprint);
    this.inFlightSaves.set(opKey, {
      principalId: input.actor.principalId,
      fingerprint,
      promise: runPromise,
    });

    try {
      return await runPromise;
    } finally {
      this.inFlightSaves.delete(opKey);
    }
  }

  private async executeSaveAttachmentToDrive(
    input: SaveAttachmentInput,
    requestFingerprint: string,
  ): Promise<SaveReceipt> {
    const handle = this.requireValidHandle(input.handleToken, input.actor);
    const accountEpoch = handle.accountEpoch;

    const canReadBefore = await this.authorization.canReadMail(input.actor, handle.accountId);
    if (!canReadBefore) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to read mail account "${handle.accountId}"`,
      );
    }

    const attachment = this.attachments.get(handle.attachmentKey);
    const bytes = this.attachmentBytes.get(handle.attachmentKey);
    if (!attachment || !bytes) {
      throw new MailProviderError('attachment_not_found', 'Attachment payload not found');
    }

    const rawTargetName = input.targetFilename ?? attachment.filename;

    const recordAbort = (
      code: MailErrorCode,
      message: string,
      partial: {
        filename?: string;
        sha256?: string | null;
        mimeType?: string;
        verifiedAt?: string | null;
        scannedAt?: string | null;
        status?: SaveReceiptStatus;
      } = {},
    ): SaveReceipt => {
      return this.receipts.put({
        receiptId: `rcpt_${generateUuid()}`,
        operationId: input.operationId,
        requestFingerprint,
        principalId: input.actor.principalId,
        status: partial.status ?? 'aborted',
        workspaceId: input.actor.workspaceId,
        destinationFolderId: input.destinationFolderId,
        driveObjectId: null,
        filename: partial.filename ?? rawTargetName,
        mimeType: partial.mimeType ?? attachment.declaredMimeType,
        sizeBytes: bytes.byteLength,
        sha256: partial.sha256 ?? null,
        sourceAccountId: handle.accountId,
        sourceMailboxId: handle.mailboxId,
        sourceMessageKey: handle.messageKey,
        sourceAttachmentKey: handle.attachmentKey,
        sourceAttachmentId: handle.providerAttachmentId,
        verifiedAt: partial.verifiedAt ?? null,
        scannedAt: partial.scannedAt ?? null,
        committedAt: null,
        errorCode: code,
        errorMessage: message,
      });
    };

    // Validate BOTH original attachment filename and caller-specified targetFilename.
    const originalCheck = sanitizeTargetFilename(attachment.filename);
    if (!originalCheck.valid) {
      return recordAbort(
        'source_verification_failed',
        originalCheck.reason ?? 'Original attachment filename is unsafe',
      );
    }

    const targetCheck = sanitizeTargetFilename(rawTargetName);
    if (!targetCheck.valid) {
      return recordAbort(
        'invalid_filename',
        targetCheck.reason ?? 'Target filename is invalid or uses a blocked extension',
      );
    }
    const safeFilename = targetCheck.filename;

    // Up-front size ceiling.
    if (bytes.byteLength > this.maxAttachmentBytes || attachment.sizeBytes > this.maxAttachmentBytes) {
      return recordAbort(
        'oversize_attachment',
        `Attachment exceeds maximum allowed size of ${this.maxAttachmentBytes} bytes`,
        { filename: safeFilename },
      );
    }

    // Source verification: exact byte length, SHA-256, and magic-byte probe.
    if (bytes.byteLength !== attachment.sizeBytes) {
      return recordAbort(
        'source_verification_failed',
        `Attachment byte length (${bytes.byteLength}) does not match declared size (${attachment.sizeBytes})`,
        { filename: safeFilename },
      );
    }

    const sha256 = computeSha256Hex(bytes);
    if (attachment.sha256 !== null && attachment.sha256 !== sha256) {
      return recordAbort(
        'source_verification_failed',
        'Attachment SHA-256 digest does not match declared metadata',
        { filename: safeFilename, sha256 },
      );
    }

    const probe = probeAttachmentFormat(attachment.filename, attachment.declaredMimeType, bytes);
    if (probe.dangerousExecutable) {
      return recordAbort(
        'source_verification_failed',
        probe.reason ?? 'Dangerous attachment is not allowed to be saved to Drive',
        { filename: safeFilename, sha256, mimeType: probe.verifiedMimeType },
      );
    }
    if (probe.mimeMismatch) {
      return recordAbort(
        'source_verification_failed',
        probe.reason ?? 'Attachment MIME type does not match its content signature',
        { filename: safeFilename, sha256, mimeType: probe.verifiedMimeType },
      );
    }

    // Also probe under target filename so renaming e.g. a benign file to .pdf with PNG bytes fails cleanly.
    const targetProbe = probeAttachmentFormat(safeFilename, probe.verifiedMimeType, bytes);
    if (targetProbe.dangerousExecutable || targetProbe.mimeMismatch) {
      return recordAbort(
        'source_verification_failed',
        targetProbe.reason ?? 'Target filename extension conflicts with verified attachment content',
        { filename: safeFilename, sha256, mimeType: probe.verifiedMimeType },
      );
    }

    const verifiedMimeType = probe.verifiedMimeType;
    const verifiedAt = this.clock().toISOString();

    // Destination authorization BEFORE scan.
    const authorizedBefore = await this.authorization.canSaveToDrive(
      input.actor,
      input.destinationFolderId,
    );
    if (!authorizedBefore) {
      return recordAbort(
        'destination_revoked',
        `Destination "${input.destinationFolderId}" is not authorized for write`,
        { filename: safeFilename, sha256, mimeType: verifiedMimeType, verifiedAt },
      );
    }

    // Scan step (async boundary where account disconnect or permission revoke may occur).
    let scanResult: ScanResult;
    try {
      scanResult = await this.scanner.scan(new Uint8Array(bytes), {
        operationId: input.operationId,
        filename: safeFilename,
        mimeType: verifiedMimeType,
        sha256,
      });
    } catch (error) {
      return recordAbort(
        'scan_rejected',
        error instanceof Error ? error.message : 'Attachment scan failed',
        { filename: safeFilename, sha256, mimeType: verifiedMimeType, verifiedAt, status: 'failed' },
      );
    }

    if (scanResult.status !== 'clean') {
      return recordAbort(
        'scan_rejected',
        scanResult.reason ?? `Attachment scan returned "${scanResult.status}"`,
        { filename: safeFilename, sha256, mimeType: verifiedMimeType, verifiedAt },
      );
    }

    const scannedAt = this.clock().toISOString();

    // Re-check account epoch, handle status, message state, and BOTH authorizations AFTER async scan.
    const currentAccount = this.accounts.get(handle.accountId);
    if (!currentAccount || currentAccount.status !== 'active' || currentAccount.epoch !== accountEpoch) {
      this.revokeHandleInternal(handle.token, 'account_disconnected');
      return recordAbort(
        'account_revoked',
        'Mail account was disconnected during transfer; handle destroyed and Drive object was not created',
        { filename: safeFilename, sha256, mimeType: verifiedMimeType, verifiedAt, scannedAt },
      );
    }

    const freshHandle = this.handles.get(handle.token);
    if (
      !freshHandle ||
      freshHandle.revokedAt !== null ||
      this.isExpired(freshHandle) ||
      freshHandle.principalId !== input.actor.principalId ||
      freshHandle.workspaceId !== input.actor.workspaceId
    ) {
      return recordAbort(
        'handle_revoked',
        'Attachment handle was revoked or expired during transfer',
        { filename: safeFilename, sha256, mimeType: verifiedMimeType, verifiedAt, scannedAt },
      );
    }

    const message = this.messages.get(handle.messageKey);
    if (!message || message.deletedInProvider) {
      return recordAbort(
        'message_deleted',
        'Source message was deleted during transfer',
        { filename: safeFilename, sha256, mimeType: verifiedMimeType, verifiedAt, scannedAt },
      );
    }

    const canReadAfter = await this.authorization.canReadMail(input.actor, handle.accountId);
    if (!canReadAfter) {
      return recordAbort(
        'unauthorized',
        'Mail read authorization was revoked before commit',
        { filename: safeFilename, sha256, mimeType: verifiedMimeType, verifiedAt, scannedAt },
      );
    }

    const authorizedBeforeCommit = await this.authorization.canSaveToDrive(
      input.actor,
      input.destinationFolderId,
    );
    if (!authorizedBeforeCommit) {
      return recordAbort(
        'destination_revoked',
        `Destination "${input.destinationFolderId}" permission was revoked before commit`,
        { filename: safeFilename, sha256, mimeType: verifiedMimeType, verifiedAt, scannedAt },
      );
    }

    // Commit independent Drive object with verified canonical MIME (never raw untrusted declaredMimeType).
    let commitResult: { driveObjectId: string; committedAt: string };
    try {
      commitResult = await this.driveSave.commit({
        operationId: input.operationId,
        workspaceId: input.actor.workspaceId,
        destinationFolderId: input.destinationFolderId,
        name: safeFilename,
        mimeType: verifiedMimeType,
        sizeBytes: bytes.byteLength,
        sha256,
        bytes: new Uint8Array(bytes),
      });
    } catch (error) {
      return recordAbort(
        'commit_failed',
        error instanceof Error ? error.message : 'Drive commit failed',
        {
          filename: safeFilename,
          sha256,
          mimeType: verifiedMimeType,
          verifiedAt,
          scannedAt,
          status: 'failed',
        },
      );
    }

    return this.receipts.put({
      receiptId: `rcpt_${generateUuid()}`,
      operationId: input.operationId,
      requestFingerprint,
      principalId: input.actor.principalId,
      status: 'committed',
      workspaceId: input.actor.workspaceId,
      destinationFolderId: input.destinationFolderId,
      driveObjectId: commitResult.driveObjectId,
      filename: safeFilename,
      mimeType: verifiedMimeType,
      sizeBytes: bytes.byteLength,
      sha256,
      sourceAccountId: handle.accountId,
      sourceMailboxId: handle.mailboxId,
      sourceMessageKey: handle.messageKey,
      sourceAttachmentKey: handle.attachmentKey,
      sourceAttachmentId: handle.providerAttachmentId,
      verifiedAt,
      scannedAt,
      committedAt: commitResult.committedAt,
      errorCode: null,
      errorMessage: null,
    });
  }

  /**
   * Verify the status of a previously saved Drive copy scoped strictly to workspace & actor.
   * Works even after message deletion or mail account disconnect.
   */
  async verifySavedCopyStatus(
    receiptId: string,
    actor: MailProviderActor,
  ): Promise<SavedCopyStatus | null> {
    assertValidActor(actor);
    const receipt = this.receipts.getById(receiptId);
    if (!receipt || receipt.workspaceId !== actor.workspaceId) {
      return null;
    }
    if (receipt.principalId !== actor.principalId) {
      throw new MailProviderError(
        'unauthorized',
        'Actor is not authorized to inspect another principal’s save receipt',
      );
    }

    let driveObject: Omit<DriveObjectRecord, 'bytes'> | null = null;
    if (receipt.driveObjectId) {
      const found = await this.driveSave.getObject(receipt.driveObjectId);
      if (found && found.workspaceId === actor.workspaceId) {
        const { bytes: _omitted, ...metadata } = found;
        driveObject = metadata;
      }
    }

    const account = this.accounts.get(receipt.sourceAccountId);
    const message = this.messages.get(receipt.sourceMessageKey);

    return {
      receipt,
      driveObjectExists: driveObject !== null,
      driveObject,
      mailAccountActive: account !== undefined && account.status === 'active',
      mailMessageDeleted: message ? message.deletedInProvider : true,
    };
  }

  /**
   * Delete a message from the mail provider state only.
   * Requires actor authorization, invalidates unconsumed temporary handles for that message,
   * and NEVER deletes explicitly saved Drive objects or their receipts.
   */
  async deleteMessage(messageKey: string, actor: MailProviderActor): Promise<boolean> {
    assertValidActor(actor);
    const message = this.messages.get(messageKey);
    if (!message) {
      return false;
    }
    this.requireActiveAccount(message.accountId);
    const canRead = await this.authorization.canReadMail(actor, message.accountId);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to delete message "${messageKey}"`,
      );
    }
    message.deletedInProvider = true;
    for (const handle of this.handles.values()) {
      if (handle.messageKey === messageKey && handle.revokedAt === null) {
        this.revokeHandleInternal(handle.token, 'message_deleted');
      }
    }
    return true;
  }

  /**
   * Disconnect and revoke a mail account.
   * Requires actor authorization, increments monotonic epoch, destroys ALL temporary handles,
   * purges local cached mailboxes/folders/cursors/threads/messages/attachments/bytes for the account,
   * and leaves all previously confirmed Drive objects and SaveReceipts intact.
   */
  async disconnectAccount(
    accountId: string,
    actor: MailProviderActor,
  ): Promise<{ destroyedHandles: number; purgedMessages: number; purgedAttachments: number }> {
    assertValidActor(actor);
    const account = this.accounts.get(accountId);
    if (!account) {
      throw new MailProviderError('account_not_found', `Mail account "${accountId}" not found`);
    }
    const canRead = await this.authorization.canReadMail(actor, account.id);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to disconnect mail account "${accountId}"`,
      );
    }

    account.status = 'revoked';
    account.epoch += 1;
    this.highestEpochs.set(accountId, Math.max(this.highestEpochs.get(accountId) ?? 0, account.epoch));
    account.revokedAt = this.clock().toISOString();

    let destroyedHandles = 0;
    for (const handle of this.handles.values()) {
      if (handle.accountId === accountId && handle.revokedAt === null) {
        this.revokeHandleInternal(handle.token, 'account_disconnected');
        destroyedHandles++;
      }
    }

    for (const [key, mbx] of this.mailboxes.entries()) {
      if (mbx.accountId === accountId) {
        this.mailboxes.delete(key);
        this.cursors.delete(key);
      }
    }
    for (const [key, fld] of this.folders.entries()) {
      if (fld.accountId === accountId) {
        this.folders.delete(key);
      }
    }
    for (const [key, thr] of this.threads.entries()) {
      if (thr.accountId === accountId) {
        this.threads.delete(key);
      }
    }

    let purgedMessages = 0;
    for (const [key, msg] of this.messages.entries()) {
      if (msg.accountId === accountId) {
        this.messages.delete(key);
        purgedMessages++;
      }
    }

    let purgedAttachments = 0;
    for (const [key, att] of this.attachments.entries()) {
      if (att.accountId === accountId) {
        this.attachments.delete(key);
        this.attachmentBytes.delete(key);
        purgedAttachments++;
      }
    }

    return { destroyedHandles, purgedMessages, purgedAttachments };
  }

  /**
   * Sweep expired and revoked temporary attachment handles from memory.
   */
  sweepExpiredHandles(): number {
    let swept = 0;
    for (const [token, handle] of this.handles.entries()) {
      if (handle.revokedAt !== null || this.isExpired(handle)) {
        this.handles.delete(token);
        swept++;
      }
    }
    return swept;
  }

  /**
   * Rollback helper: revoke all mail provider registrations, local references,
   * cursors, and temporary handles. Saved Drive objects and receipts are untouched.
   */
  revokeMailIntegration(): { revokedAccounts: number; destroyedHandles: number } {
    let revokedAccounts = 0;
    let destroyedHandles = 0;

    for (const account of this.accounts.values()) {
      if (account.status === 'active') {
        account.status = 'revoked';
        account.epoch += 1;
        this.highestEpochs.set(
          account.id,
          Math.max(this.highestEpochs.get(account.id) ?? 0, account.epoch),
        );
        account.revokedAt = this.clock().toISOString();
        revokedAccounts++;
      }
    }

    for (const handle of this.handles.values()) {
      if (handle.revokedAt === null) {
        this.revokeHandleInternal(handle.token, 'integration_revoked');
        destroyedHandles++;
      }
    }

    this.mailboxes.clear();
    this.folders.clear();
    this.cursors.clear();
    this.threads.clear();
    this.messages.clear();
    this.attachments.clear();
    this.attachmentBytes.clear();

    return { revokedAccounts, destroyedHandles };
  }

  async getHandle(handleToken: string, actor: MailProviderActor): Promise<AttachmentHandle | null> {
    assertValidActor(actor);
    const handle = this.handles.get(handleToken);
    if (!handle) {
      return null;
    }
    if (handle.workspaceId !== actor.workspaceId || handle.principalId !== actor.principalId) {
      throw new MailProviderError(
        'unauthorized',
        'Actor is not authorized to inspect this attachment handle',
      );
    }
    const canRead = await this.authorization.canReadMail(actor, handle.accountId);
    if (!canRead) {
      throw new MailProviderError(
        'unauthorized',
        `Actor is not authorized to read mail account "${handle.accountId}"`,
      );
    }
    return { ...handle };
  }

  private validateTtl(ttlSeconds: number): number {
    if (
      typeof ttlSeconds !== 'number' ||
      !Number.isFinite(ttlSeconds) ||
      !Number.isInteger(ttlSeconds) ||
      ttlSeconds < 1 ||
      ttlSeconds > this.maxHandleTtlSeconds
    ) {
      throw new MailProviderError(
        'invalid_ttl',
        `Handle TTL must be a finite integer between 1 and ${this.maxHandleTtlSeconds} seconds`,
      );
    }
    return ttlSeconds;
  }

  private requireActiveAccount(accountId: string): MailAccount {
    const account = this.accounts.get(accountId);
    if (!account) {
      throw new MailProviderError('account_not_found', `Mail account "${accountId}" not found`);
    }
    if (account.status !== 'active') {
      throw new MailProviderError(
        'account_revoked',
        `Mail account "${accountId}" has been disconnected`,
      );
    }
    return account;
  }

  private requireActiveAccountEpoch(accountId: string, expectedEpoch: number): MailAccount {
    const account = this.requireActiveAccount(accountId);
    if (account.epoch !== expectedEpoch) {
      throw new MailProviderError(
        'account_revoked',
        `Mail account "${accountId}" epoch changed`,
      );
    }
    return account;
  }

  private requireValidHandle(handleToken: string, actor: MailProviderActor): AttachmentHandle {
    const handle = this.handles.get(handleToken);
    if (!handle) {
      throw new MailProviderError('handle_invalid', 'Attachment handle does not exist');
    }
    if (handle.workspaceId !== actor.workspaceId || handle.principalId !== actor.principalId) {
      throw new MailProviderError(
        'unauthorized',
        'Attachment handle is bound to a different actor or workspace',
      );
    }
    if (handle.revokedAt !== null) {
      throw new MailProviderError(
        'handle_revoked',
        `Attachment handle was revoked (${handle.revokedReason ?? 'unknown'})`,
      );
    }
    if (this.isExpired(handle)) {
      this.revokeHandleInternal(handle.token, 'expired');
      throw new MailProviderError('handle_expired', 'Attachment handle has expired');
    }
    this.requireActiveAccountEpoch(handle.accountId, handle.accountEpoch);
    const message = this.messages.get(handle.messageKey);
    if (!message || message.deletedInProvider) {
      throw new MailProviderError('message_deleted', 'Source message has been deleted');
    }
    return handle;
  }

  private isExpired(handle: AttachmentHandle): boolean {
    return this.clock().getTime() >= Date.parse(handle.expiresAt);
  }

  private revokeHandleInternal(token: string, reason: string): void {
    const handle = this.handles.get(token);
    if (handle && handle.revokedAt === null) {
      handle.revokedAt = this.clock().toISOString();
      handle.revokedReason = reason;
    }
  }

  private cloneMessage(message: MailMessage): MailMessage {
    return {
      ...message,
      to: [...message.to],
      cc: [...message.cc],
      attachmentKeys: [...message.attachmentKeys],
      htmlPreview: {
        ...message.htmlPreview,
        blockedRemoteImages: [...message.htmlPreview.blockedRemoteImages],
        excluded: [...message.htmlPreview.excluded],
        viewerHandoff: { ...message.htmlPreview.viewerHandoff },
      },
    };
  }
}

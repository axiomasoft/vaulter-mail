import { randomBytes, randomUUID } from 'node:crypto';
import {
  assertNonEmptyId,
  buildOfficeHandoff,
  buildPdfViewerHandoff,
  computeSha256Hex,
  DEFAULT_MAX_ATTACHMENT_BYTES,
  DEFAULT_MAX_HTML_BYTES,
  makeAttachmentKey,
  makeFolderKey,
  makeMailboxKey,
  makeMessageKey,
  makeThreadKey,
  probeAttachmentFormat,
  sanitizeMailHtml,
  type AttachmentFormatProbe,
  type OfficeHandoffPayload,
  type PdfViewerHandoff,
  type SanitizedMailHtml,
} from './messages.ts';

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
  /** Opaque host vault reference; plaintext secrets are never stored in vaulter-mail. */
  secretRef: string;
  permissions: readonly MailPermission[];
  retentionPolicy: MailRetentionPolicy;
  status: 'active' | 'revoked';
  epoch: number;
  revokedAt: string | null;
}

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

export class SaveReceiptStore {
  private readonly byId = new Map<string, SaveReceipt>();
  private readonly byOperationId = new Map<string, SaveReceipt>();

  put(receipt: SaveReceipt): SaveReceipt {
    const copy: SaveReceipt = { ...receipt };
    this.byId.set(copy.receiptId, copy);
    this.byOperationId.set(copy.operationId, copy);
    return copy;
  }

  getById(receiptId: string): SaveReceipt | null {
    const found = this.byId.get(receiptId);
    return found ? { ...found } : null;
  }

  getByOperationId(operationId: string): SaveReceipt | null {
    const found = this.byOperationId.get(operationId);
    return found ? { ...found } : null;
  }

  list(): SaveReceipt[] {
    return Array.from(this.byId.values(), (entry) => ({ ...entry }));
  }
}

export class InMemoryDriveSavePort implements DriveSavePort {
  private readonly objects = new Map<string, DriveObjectRecord>();
  private readonly byOperationId = new Map<string, DriveObjectRecord>();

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
    const existing = this.byOperationId.get(input.operationId);
    if (existing) {
      return { driveObjectId: existing.driveObjectId, committedAt: existing.committedAt };
    }
    const driveObjectId = `drv_${randomUUID()}`;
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
    this.byOperationId.set(input.operationId, record);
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
  defaultHandleTtlSeconds?: number;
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

/**
 * Read-only mail provider for Vaulter Office (EX03).
 *
 * Guarantees:
 * - No mail sending capability exists in this module.
 * - Message keys include both `accountId` and `providerMessageId`.
 * - Each mailbox owns an independent provider cursor.
 * - Repeated page sync is idempotent and never duplicates messages or attachments.
 * - HTML previews block remote images and active content (HT01 restricted mode).
 * - PDF handoffs verify magic bytes and disable active content (PF01 read-only mode).
 * - Explicit "Save to Drive" verifies source, scans bytes, checks destination auth
 *   before and after scan, commits an independent Drive object, and stores a separate receipt.
 * - Deleting a message or disconnecting a mail account destroys handles and aborts
 *   in-flight transfers, but NEVER deletes previously confirmed Drive objects or receipts.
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
  private readonly defaultHandleTtlSeconds: number;
  private readonly allowSafeInlineDataImages: boolean;
  private readonly clock: () => Date;

  private readonly accounts = new Map<string, MailAccount>();
  private readonly mailboxes = new Map<string, Mailbox>();
  private readonly folders = new Map<string, Folder>();
  private readonly cursors = new Map<string, MailCursor>();
  private readonly threads = new Map<string, Thread>();
  private readonly messages = new Map<string, MailMessage>();
  private readonly attachments = new Map<string, AttachmentMetadata>();
  private readonly attachmentBytes = new Map<string, Uint8Array>();
  private readonly handles = new Map<string, AttachmentHandle>();

  constructor(options: ReadOnlyMailProviderOptions) {
    this.authorization = options.authorization;
    this.scanner = options.scanner;
    this.driveSave = options.driveSave;
    this.receipts = options.receiptStore ?? new SaveReceiptStore();
    this.maxAttachmentBytes = options.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
    this.maxHtmlBytes = options.maxHtmlBytes ?? DEFAULT_MAX_HTML_BYTES;
    this.defaultHandleTtlSeconds = options.defaultHandleTtlSeconds ?? 300;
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
        'Mail sending is disabled in EX03 read-only mode; requires a separate card with recipient confirmation and unknown-outcome handling.',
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
  }): MailAccount {
    const id = assertNonEmptyId(input.id, 'account.id');
    const providerId = assertNonEmptyId(input.providerId, 'account.providerId');
    const secretRef = assertNonEmptyId(input.secretRef, 'account.secretRef');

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
        handleTtlSeconds: input.handleTtlSeconds ?? this.defaultHandleTtlSeconds,
      },
      status: 'active',
      epoch: 1,
      revokedAt: null,
    };
    this.accounts.set(id, account);
    return { ...account };
  }

  getAccount(accountId: string): MailAccount | null {
    const account = this.accounts.get(accountId);
    return account ? { ...account } : null;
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

  getMailboxCursor(accountId: string, mailboxId: string): MailCursor | null {
    const cursor = this.cursors.get(makeMailboxKey(accountId, mailboxId));
    return cursor ? { ...cursor } : null;
  }

  /**
   * Idempotently ingest a page from the mail provider using the mailbox's separate cursor.
   * Re-syncing the same page never duplicates messages, threads, or attachments.
   */
  async syncPage(page: MailSyncPage, actor: MailProviderActor): Promise<MailSyncSummary> {
    const account = this.requireActiveAccount(page.accountId);
    const canRead = await this.authorization.canReadMail(actor, account.id);
    if (!canRead) {
      throw new MailProviderError('unauthorized', `Actor is not authorized to read mail account "${account.id}"`);
    }

    const mailboxKey = makeMailboxKey(account.id, page.mailboxId);
    if (!this.mailboxes.has(mailboxKey)) {
      throw new MailProviderError('mailbox_not_found', `Mailbox "${page.mailboxId}" not found for account "${account.id}"`);
    }

    const existingCursor = this.cursors.get(mailboxKey) ?? null;
    if (
      page.expectedCursor !== null &&
      existingCursor !== null &&
      existingCursor.providerCursor !== page.expectedCursor
    ) {
      throw new MailProviderError(
        'cursor_mismatch',
        `Expected cursor "${page.expectedCursor}" does not match current mailbox cursor "${existingCursor.providerCursor}"`,
      );
    }
    if (page.expectedCursor !== null && existingCursor === null) {
      throw new MailProviderError(
        'cursor_mismatch',
        `Expected cursor "${page.expectedCursor}" but mailbox has no persisted cursor`,
      );
    }

    for (const incomingFolder of page.folders ?? []) {
      const folderKey = makeFolderKey(account.id, page.mailboxId, incomingFolder.providerFolderId);
      this.folders.set(folderKey, {
        key: folderKey,
        accountId: account.id,
        mailboxId: page.mailboxId,
        providerFolderId: incomingFolder.providerFolderId,
        name: incomingFolder.name,
        role: incomingFolder.role,
      });
    }

    let addedMessages = 0;
    let updatedMessages = 0;
    let deduplicatedMessages = 0;
    let addedAttachments = 0;
    let deduplicatedAttachments = 0;

    for (const incoming of page.messages) {
      // Re-check account remained active throughout sync.
      this.requireActiveAccountEpoch(account.id, account.epoch);

      const messageKey = makeMessageKey(account.id, incoming.providerMessageId);
      const folderKey = makeFolderKey(account.id, page.mailboxId, incoming.providerFolderId);
      const threadKey = makeThreadKey(account.id, incoming.providerThreadId);

      const existingMsg = this.messages.get(messageKey);
      const htmlPreview = sanitizeMailHtml(incoming.htmlBody ?? '', {
        maxBytes: this.maxHtmlBytes,
        allowSafeInlineDataImages: this.allowSafeInlineDataImages,
      });
      const textBody = incoming.textBody ?? htmlPreview.plainText;

      const attachmentKeys: string[] = [];
      for (const att of incoming.attachments ?? []) {
        const attachmentKey = makeAttachmentKey(
          account.id,
          incoming.providerMessageId,
          att.providerAttachmentId,
        );
        attachmentKeys.push(attachmentKey);

        if (this.attachments.has(attachmentKey)) {
          deduplicatedAttachments++;
        } else {
          const sha256 = att.sha256 ?? computeSha256Hex(att.bytes);
          this.attachments.set(attachmentKey, {
            key: attachmentKey,
            id: attachmentKey,
            accountId: account.id,
            mailboxId: page.mailboxId,
            messageKey,
            providerMessageId: incoming.providerMessageId,
            providerAttachmentId: att.providerAttachmentId,
            filename: att.filename,
            declaredMimeType: att.declaredMimeType.split(';')[0].trim().toLowerCase(),
            sizeBytes: att.sizeBytes,
            sha256,
          });
          this.attachmentBytes.set(attachmentKey, new Uint8Array(att.bytes));
          addedAttachments++;
        }
      }

      if (!existingMsg) {
        this.messages.set(messageKey, {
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
        });
        addedMessages++;
      } else {
        const sameContent =
          existingMsg.folderKey === folderKey &&
          existingMsg.subject === incoming.subject &&
          existingMsg.textBody === textBody &&
          existingMsg.attachmentKeys.length === attachmentKeys.length &&
          existingMsg.attachmentKeys.every((key, idx) => key === attachmentKeys[idx]);

        if (sameContent) {
          deduplicatedMessages++;
        } else {
          this.messages.set(messageKey, {
            ...existingMsg,
            folderKey,
            threadKey,
            threadId: incoming.providerThreadId,
            subject: incoming.subject,
            textBody,
            htmlPreview,
            attachmentKeys,
          });
          updatedMessages++;
        }
      }

      const existingThread = this.threads.get(threadKey);
      if (!existingThread) {
        this.threads.set(threadKey, {
          key: threadKey,
          accountId: account.id,
          mailboxId: page.mailboxId,
          providerThreadId: incoming.providerThreadId,
          subject: incoming.subject,
          messageKeys: [messageKey],
          updatedAt: incoming.sentAt,
        });
      } else if (!existingThread.messageKeys.includes(messageKey)) {
        existingThread.messageKeys.push(messageKey);
        if (incoming.sentAt > existingThread.updatedAt) {
          existingThread.updatedAt = incoming.sentAt;
        }
      }
    }

    const cursor: MailCursor = {
      accountId: account.id,
      mailboxId: page.mailboxId,
      providerCursor: page.nextCursor,
      pageToken: page.pageToken ?? null,
      epoch: account.epoch,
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
    const message = this.messages.get(messageKey);
    if (!message) {
      throw new MailProviderError('message_not_found', `Message "${messageKey}" not found`);
    }
    this.requireActiveAccount(message.accountId);
    const canRead = await this.authorization.canReadMail(actor, message.accountId);
    if (!canRead) {
      throw new MailProviderError('unauthorized', `Actor is not authorized to read message "${messageKey}"`);
    }
    return this.cloneMessage(message);
  }

  listMessages(accountId: string, mailboxId?: string): MailMessage[] {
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

  listFolders(accountId: string, mailboxId?: string): Folder[] {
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

  listThreads(accountId: string, mailboxId?: string): Thread[] {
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

  listAttachmentsForMessage(messageKey: string): AttachmentMetadata[] {
    const message = this.messages.get(messageKey);
    if (!message) {
      return [];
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
   * Issue a temporary opaque handle for an attachment.
   * Handle is strictly scoped to the account's current epoch.
   */
  async createAttachmentHandle(
    messageKey: string,
    providerAttachmentId: string,
    actor: MailProviderActor,
    ttlSeconds?: number,
  ): Promise<AttachmentHandle> {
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
      throw new MailProviderError('unauthorized', `Actor is not authorized to access attachments of "${account.id}"`);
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

    const effectiveTtl = ttlSeconds ?? account.retentionPolicy.handleTtlSeconds;
    const now = this.clock();
    const expiresAt = new Date(now.getTime() + effectiveTtl * 1000);
    const token = `mhatt_${randomBytes(18).toString('base64url')}`;

    const handle: AttachmentHandle = {
      token,
      accountId: account.id,
      accountEpoch: account.epoch,
      mailboxId: message.mailboxId,
      messageKey: message.key,
      attachmentKey,
      providerAttachmentId,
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
   * Resolve a handle to inspect its format and build a restricted PF01 handoff for verified PDFs.
   */
  async openAttachmentForViewer(
    handleToken: string,
    actor: MailProviderActor,
  ): Promise<OpenedAttachmentResult> {
    const handle = this.requireValidHandle(handleToken);
    const canRead = await this.authorization.canReadMail(actor, handle.accountId);
    if (!canRead) {
      throw new MailProviderError('unauthorized', `Actor is not authorized to read attachment handle`);
    }
    const attachment = this.attachments.get(handle.attachmentKey);
    const bytes = this.attachmentBytes.get(handle.attachmentKey);
    if (!attachment || !bytes) {
      throw new MailProviderError('attachment_not_found', `Attachment bytes are unavailable`);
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
      const handle = this.requireValidHandle(options.handleToken);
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
   * 1. Idempotency check by operationId.
   * 2. Validate active account, handle, TTL, epoch, and message state.
   * 3. Verify source (size cap, declared size, SHA-256, MIME/signature probe).
   * 4. Check destination authorization BEFORE scan.
   * 5. Scan attachment bytes.
   * 6. Re-verify account epoch, handle validity, message state, and destination auth AFTER scan.
   * 7. Commit independent Drive object and record separate SaveReceipt.
   */
  async saveAttachmentToDrive(input: SaveAttachmentInput): Promise<SaveReceipt> {
    assertNonEmptyId(input.operationId, 'operationId');
    assertNonEmptyId(input.destinationFolderId, 'destinationFolderId');

    const existingReceipt = this.receipts.getByOperationId(input.operationId);
    if (existingReceipt) {
      return existingReceipt;
    }

    const handle = this.requireValidHandle(input.handleToken);
    const accountEpoch = handle.accountEpoch;
    const attachment = this.attachments.get(handle.attachmentKey);
    const bytes = this.attachmentBytes.get(handle.attachmentKey);
    if (!attachment || !bytes) {
      throw new MailProviderError('attachment_not_found', 'Attachment payload not found');
    }

    const recordAbort = (
      code: MailErrorCode,
      message: string,
      partial: {
        sha256?: string | null;
        mimeType?: string;
        verifiedAt?: string | null;
        scannedAt?: string | null;
        status?: SaveReceiptStatus;
      } = {},
    ): SaveReceipt => {
      return this.receipts.put({
        receiptId: `rcpt_${randomUUID()}`,
        operationId: input.operationId,
        status: partial.status ?? 'aborted',
        workspaceId: input.actor.workspaceId,
        destinationFolderId: input.destinationFolderId,
        driveObjectId: null,
        filename: input.targetFilename ?? attachment.filename,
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

    // Up-front size ceiling (mirroring UploadSessionManager::assertWithinMaxBytes).
    if (bytes.byteLength > this.maxAttachmentBytes || attachment.sizeBytes > this.maxAttachmentBytes) {
      return recordAbort(
        'oversize_attachment',
        `Attachment exceeds maximum allowed size of ${this.maxAttachmentBytes} bytes`,
      );
    }

    // Source verification: exact byte length, SHA-256, and magic-byte probe.
    if (bytes.byteLength !== attachment.sizeBytes) {
      return recordAbort(
        'source_verification_failed',
        `Attachment byte length (${bytes.byteLength}) does not match declared size (${attachment.sizeBytes})`,
      );
    }

    const sha256 = computeSha256Hex(bytes);
    if (attachment.sha256 !== null && attachment.sha256 !== sha256) {
      return recordAbort(
        'source_verification_failed',
        'Attachment SHA-256 digest does not match declared metadata',
        { sha256 },
      );
    }

    const probe = probeAttachmentFormat(attachment.filename, attachment.declaredMimeType, bytes);
    if (probe.dangerousExecutable) {
      return recordAbort(
        'source_verification_failed',
        probe.reason ?? 'Executable attachment is not allowed to be saved to Drive',
        { sha256, mimeType: probe.sniffedMimeType },
      );
    }
    if (probe.mimeMismatch) {
      return recordAbort(
        'source_verification_failed',
        probe.reason ?? 'Attachment MIME type does not match its content signature',
        { sha256, mimeType: probe.sniffedMimeType },
      );
    }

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
        { sha256, mimeType: probe.sniffedMimeType, verifiedAt },
      );
    }

    // Scan step (async boundary where account disconnect or permission revoke may occur).
    let scanResult: ScanResult;
    try {
      scanResult = await this.scanner.scan(new Uint8Array(bytes), {
        operationId: input.operationId,
        filename: input.targetFilename ?? attachment.filename,
        mimeType: probe.sniffedMimeType,
        sha256,
      });
    } catch (error) {
      return recordAbort(
        'scan_rejected',
        error instanceof Error ? error.message : 'Attachment scan failed',
        { sha256, mimeType: probe.sniffedMimeType, verifiedAt, status: 'failed' },
      );
    }

    if (scanResult.status !== 'clean') {
      return recordAbort(
        'scan_rejected',
        scanResult.reason ?? `Attachment scan returned "${scanResult.status}"`,
        { sha256, mimeType: probe.sniffedMimeType, verifiedAt },
      );
    }

    const scannedAt = this.clock().toISOString();

    // Re-check account epoch, handle status, message state AFTER async scan.
    const currentAccount = this.accounts.get(handle.accountId);
    if (!currentAccount || currentAccount.status !== 'active' || currentAccount.epoch !== accountEpoch) {
      this.revokeHandleInternal(handle.token, 'account_disconnected');
      return recordAbort(
        'account_revoked',
        'Mail account was disconnected during transfer; handle destroyed and Drive object was not created',
        { sha256, mimeType: probe.sniffedMimeType, verifiedAt, scannedAt },
      );
    }

    const freshHandle = this.handles.get(handle.token);
    if (!freshHandle || freshHandle.revokedAt !== null || this.isExpired(freshHandle)) {
      return recordAbort(
        'handle_revoked',
        'Attachment handle was revoked or expired during transfer',
        { sha256, mimeType: probe.sniffedMimeType, verifiedAt, scannedAt },
      );
    }

    const message = this.messages.get(handle.messageKey);
    if (!message || message.deletedInProvider) {
      return recordAbort(
        'message_deleted',
        'Source message was deleted during transfer',
        { sha256, mimeType: probe.sniffedMimeType, verifiedAt, scannedAt },
      );
    }

    // Fresh destination authorization re-check right before commit.
    const authorizedBeforeCommit = await this.authorization.canSaveToDrive(
      input.actor,
      input.destinationFolderId,
    );
    if (!authorizedBeforeCommit) {
      return recordAbort(
        'destination_revoked',
        `Destination "${input.destinationFolderId}" permission was revoked before commit`,
        { sha256, mimeType: probe.sniffedMimeType, verifiedAt, scannedAt },
      );
    }

    // Commit independent Drive object.
    let commitResult: { driveObjectId: string; committedAt: string };
    try {
      commitResult = await this.driveSave.commit({
        operationId: input.operationId,
        workspaceId: input.actor.workspaceId,
        destinationFolderId: input.destinationFolderId,
        name: input.targetFilename ?? attachment.filename,
        mimeType: attachment.declaredMimeType,
        sizeBytes: bytes.byteLength,
        sha256,
        bytes: new Uint8Array(bytes),
      });
    } catch (error) {
      return recordAbort(
        'commit_failed',
        error instanceof Error ? error.message : 'Drive commit failed',
        { sha256, mimeType: attachment.declaredMimeType, verifiedAt, scannedAt, status: 'failed' },
      );
    }

    return this.receipts.put({
      receiptId: `rcpt_${randomUUID()}`,
      operationId: input.operationId,
      status: 'committed',
      workspaceId: input.actor.workspaceId,
      destinationFolderId: input.destinationFolderId,
      driveObjectId: commitResult.driveObjectId,
      filename: input.targetFilename ?? attachment.filename,
      mimeType: attachment.declaredMimeType,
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
   * Verify the status of a previously saved Drive copy even after message deletion
   * or mail account disconnect.
   */
  async verifySavedCopyStatus(receiptId: string): Promise<SavedCopyStatus | null> {
    const receipt = this.receipts.getById(receiptId);
    if (!receipt) {
      return null;
    }

    let driveObject: Omit<DriveObjectRecord, 'bytes'> | null = null;
    if (receipt.driveObjectId) {
      const found = await this.driveSave.getObject(receipt.driveObjectId);
      if (found) {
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
   * Invalidates unconsumed temporary handles for that message,
   * but NEVER deletes explicitly saved Drive objects or their receipts.
   */
  deleteMessage(messageKey: string): boolean {
    const message = this.messages.get(messageKey);
    if (!message) {
      return false;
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
   * Increments epoch, destroys ALL temporary attachment handles for the account,
   * and leaves all previously confirmed Drive objects and SaveReceipts intact.
   */
  disconnectAccount(accountId: string): { destroyedHandles: number } {
    const account = this.accounts.get(accountId);
    if (!account) {
      throw new MailProviderError('account_not_found', `Mail account "${accountId}" not found`);
    }
    account.status = 'revoked';
    account.epoch += 1;
    account.revokedAt = this.clock().toISOString();

    let destroyedHandles = 0;
    for (const handle of this.handles.values()) {
      if (handle.accountId === accountId && handle.revokedAt === null) {
        this.revokeHandleInternal(handle.token, 'account_disconnected');
        destroyedHandles++;
      }
    }
    return { destroyedHandles };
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

  getHandle(handleToken: string): AttachmentHandle | null {
    const handle = this.handles.get(handleToken);
    return handle ? { ...handle } : null;
  }

  private requireActiveAccount(accountId: string): MailAccount {
    const account = this.accounts.get(accountId);
    if (!account) {
      throw new MailProviderError('account_not_found', `Mail account "${accountId}" not found`);
    }
    if (account.status !== 'active') {
      throw new MailProviderError('account_revoked', `Mail account "${accountId}" has been disconnected`);
    }
    return account;
  }

  private requireActiveAccountEpoch(accountId: string, expectedEpoch: number): MailAccount {
    const account = this.requireActiveAccount(accountId);
    if (account.epoch !== expectedEpoch) {
      throw new MailProviderError('account_revoked', `Mail account "${accountId}" epoch changed`);
    }
    return account;
  }

  private requireValidHandle(handleToken: string): AttachmentHandle {
    const handle = this.handles.get(handleToken);
    if (!handle) {
      throw new MailProviderError('handle_invalid', 'Attachment handle does not exist');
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

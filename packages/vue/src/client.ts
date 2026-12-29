export interface ProblemDetails {
  type: string;
  title: string;
  status: number;
  code: string;
  detail: string;
  retryable: 'never' | 'immediate' | 'with_backoff';
  request_id: string;
  meta?: Record<string, unknown>;
}

export class MailApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly problem: ProblemDetails;

  constructor(problem: ProblemDetails) {
    super(problem.detail || problem.title || problem.code);
    this.name = 'MailApiError';
    this.status = problem.status;
    this.code = problem.code;
    this.problem = problem;
  }
}

export interface ApiMailAccount {
  id: string;
  workspace_id: string;
  provider_key: string;
  address: string;
  display_name: string;
  status: 'active' | 'revoked';
  epoch: number;
  revoked_at: string | null;
  mailboxes?: Array<{ id: string; external_id: string; email: string }>;
}

export interface ApiMailFolder {
  id: string;
  mailbox_id: string;
  external_id: string;
  name: string;
  role: 'inbox' | 'sent' | 'drafts' | 'archive' | 'trash' | 'custom';
  unread_count: number;
}

export interface ApiMailThread {
  id: string;
  mailbox_id: string;
  external_id: string;
  subject: string;
  participant_summary: string;
  last_message_at: string;
  message_count: number;
  unread_count: number;
}

export interface ApiMailAttachment {
  id: string;
  message_id: string;
  external_id: string;
  filename: string;
  declared_mime: string;
  sniffed_mime: string;
  size_bytes: number;
  sha256: string;
  content_id: string | null;
  is_inline: boolean;
}

export interface ApiMailMessage {
  id: string;
  account_id: string;
  mailbox_id: string;
  folder_id: string;
  thread_id: string;
  external_id: string;
  rfc_message_id: string | null;
  in_reply_to: string | null;
  subject: string;
  from: string;
  to: string[];
  cc: string[];
  sent_at: string;
  text_body: string;
  sanitized_html: string;
  html_preview: Record<string, unknown>;
  is_read: boolean;
  deleted_in_provider: boolean;
  attachments: ApiMailAttachment[];
}

export interface ApiAttachmentHandle {
  id: string;
  account_id: string;
  attachment_id: string;
  account_epoch: number;
  expires_at: string;
  revoked_at: string | null;
}

export interface ApiSaveReceipt {
  id: string;
  operation_id: string;
  workspace_id: string;
  account_id: string;
  attachment_id: string;
  drive_id: string;
  target_folder_id: string | null;
  target_node_id: string | null;
  target_filename: string;
  content_sha256: string | null;
  verified_mime: string;
  status: 'committed' | 'aborted' | 'failed';
  created_at: string;
}

export interface ApiMailDraft {
  id: string;
  workspace_id: string;
  account_id: string;
  in_reply_to_message_id: string | null;
  mode: 'compose' | 'reply' | 'forward';
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text_body: string;
  drive_attachment_node_ids: string[];
  status: 'draft' | 'queued' | 'sent' | 'discarded';
  version: number;
  etag: string;
}

export interface ApiSendOutboxResult {
  id: string;
  draft_id: string;
  idempotency_key: string;
  state: 'pending' | 'unknown_outcome' | 'sent' | 'failed';
  provider_message_id: string | null;
  error_code: string | null;
  error_detail: string | null;
}

export interface MailClientOptions {
  baseUrl?: string;
  workspaceId?: string;
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
}

export interface MailClient {
  listAccounts(): Promise<ApiMailAccount[]>;
  registerAccount(input: {
    provider_key: string;
    address: string;
    display_name: string;
    secret_ref: string;
    workspace_id?: string;
    mailbox?: { external_id: string; email?: string };
  }): Promise<ApiMailAccount>;
  disconnectAccount(accountId: string): Promise<{
    account_id: string;
    status: 'revoked';
    epoch: number;
    destroyed_handles: number;
  }>;
  listFolders(accountId: string): Promise<ApiMailFolder[]>;
  listThreads(accountId: string): Promise<ApiMailThread[]>;
  listMessages(
    accountId: string,
    query?: {
      q?: string;
      folder_id?: string;
      thread_id?: string;
      unread?: boolean;
      page?: number;
      per_page?: number;
    },
  ): Promise<{
    data: ApiMailMessage[];
    meta: { page: number; per_page: number; total: number; has_more: boolean };
  }>;
  getMessage(accountId: string, messageId: string): Promise<ApiMailMessage>;
  syncAccount(accountId: string, payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  createAttachmentHandle(
    accountId: string,
    attachmentId: string,
    ttlSeconds?: number,
  ): Promise<ApiAttachmentHandle>;
  saveAttachmentToDrive(input: {
    operation_id: string;
    handle_id: string;
    drive_id: string;
    target_folder_id?: string | null;
    target_filename?: string;
  }): Promise<ApiSaveReceipt>;
  getReceipt(operationId: string): Promise<{
    receipt: ApiSaveReceipt;
    drive_object_exists: boolean;
  }>;
  listDrafts(): Promise<ApiMailDraft[]>;
  createDraft(input: {
    account_id: string;
    mode?: 'compose' | 'reply' | 'forward';
    in_reply_to_message_id?: string | null;
    to: string[];
    cc?: string[];
    bcc?: string[];
    subject: string;
    text_body: string;
    drive_attachment_node_ids?: string[];
  }): Promise<ApiMailDraft>;
  updateDraft(
    draftId: string,
    etag: string,
    input: Partial<{
      to: string[];
      cc: string[];
      bcc: string[];
      subject: string;
      text_body: string;
      drive_attachment_node_ids: string[];
    }>,
  ): Promise<ApiMailDraft>;
  deleteDraft(draftId: string): Promise<{ id: string; status: 'discarded' }>;
  sendDraft(
    draftId: string,
    input: {
      idempotency_key: string;
      confirmed_recipients: string[];
    },
  ): Promise<ApiSendOutboxResult>;
}

export function createMailClient(options: MailClientOptions = {}): MailClient {
  const baseUrl = (options.baseUrl ?? '/api/vaulter-mail/v1').replace(/\/+$/, '');
  const fetchImpl = options.fetch ?? globalThis.fetch;

  async function request<T>(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ): Promise<T> {
    const headers: Record<string, string> = {
      Accept: 'application/json, application/problem+json',
      ...(options.workspaceId ? { 'X-Workspace-Id': options.workspaceId } : {}),
      ...(options.headers ?? {}),
      ...(extraHeaders ?? {}),
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const response = await fetchImpl(`${baseUrl}${path}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const parsed = (await response.json()) as Record<string, unknown>;
    if (!response.ok) {
      const problem: ProblemDetails = {
        type: String(parsed.type ?? 'about:blank'),
        title: String(parsed.title ?? response.statusText),
        status: Number(parsed.status ?? response.status),
        code: String(parsed.code ?? `http_${response.status}`),
        detail: String(parsed.detail ?? 'Request failed'),
        retryable:
          parsed.retryable === 'immediate' || parsed.retryable === 'with_backoff'
            ? parsed.retryable
            : 'never',
        request_id: String(parsed.request_id ?? ''),
        meta:
          typeof parsed.meta === 'object' && parsed.meta !== null
            ? (parsed.meta as Record<string, unknown>)
            : undefined,
      };
      throw new MailApiError(problem);
    }

    return parsed as T;
  }

  return {
    async listAccounts() {
      const res = await request<{ data: ApiMailAccount[] }>('GET', '/accounts');
      return res.data;
    },
    async registerAccount(input) {
      const res = await request<{ data: ApiMailAccount }>('POST', '/accounts', input);
      return res.data;
    },
    async disconnectAccount(accountId) {
      const res = await request<{
        data: { account_id: string; status: 'revoked'; epoch: number; destroyed_handles: number };
      }>('DELETE', `/accounts/${encodeURIComponent(accountId)}`);
      return res.data;
    },
    async listFolders(accountId) {
      const res = await request<{ data: ApiMailFolder[] }>(
        'GET',
        `/accounts/${encodeURIComponent(accountId)}/folders`,
      );
      return res.data;
    },
    async listThreads(accountId) {
      const res = await request<{ data: ApiMailThread[] }>(
        'GET',
        `/accounts/${encodeURIComponent(accountId)}/threads`,
      );
      return res.data;
    },
    async listMessages(accountId, query) {
      const params = new URLSearchParams();
      if (query?.q) params.set('q', query.q);
      if (query?.folder_id) params.set('folder_id', query.folder_id);
      if (query?.thread_id) params.set('thread_id', query.thread_id);
      if (query?.unread !== undefined) params.set('unread', query.unread ? 'true' : 'false');
      if (query?.page !== undefined) params.set('page', String(query.page));
      if (query?.per_page !== undefined) params.set('per_page', String(query.per_page));
      const qs = params.toString();
      return request('GET', `/accounts/${encodeURIComponent(accountId)}/messages${qs ? `?${qs}` : ''}`);
    },
    async getMessage(accountId, messageId) {
      const res = await request<{ data: ApiMailMessage }>(
        'GET',
        `/accounts/${encodeURIComponent(accountId)}/messages/${encodeURIComponent(messageId)}`,
      );
      return res.data;
    },
    async syncAccount(accountId, payload) {
      const res = await request<{ data: Record<string, unknown> }>(
        'POST',
        `/accounts/${encodeURIComponent(accountId)}/sync`,
        payload,
      );
      return res.data;
    },
    async createAttachmentHandle(accountId, attachmentId, ttlSeconds) {
      const res = await request<{ data: ApiAttachmentHandle }>(
        'POST',
        `/accounts/${encodeURIComponent(accountId)}/attachments/${encodeURIComponent(attachmentId)}/handles`,
        ttlSeconds !== undefined ? { ttl_seconds: ttlSeconds } : {},
      );
      return res.data;
    },
    async saveAttachmentToDrive(input) {
      const res = await request<{ data: ApiSaveReceipt }>(
        'POST',
        '/attachments/save-to-drive',
        input,
        { 'Idempotency-Key': input.operation_id },
      );
      return res.data;
    },
    async getReceipt(operationId) {
      const res = await request<{ data: { receipt: ApiSaveReceipt; drive_object_exists: boolean } }>(
        'GET',
        `/receipts/${encodeURIComponent(operationId)}`,
      );
      return res.data;
    },
    async listDrafts() {
      const res = await request<{ data: ApiMailDraft[] }>('GET', '/drafts');
      return res.data;
    },
    async createDraft(input) {
      const res = await request<{ data: ApiMailDraft }>('POST', '/drafts', input);
      return res.data;
    },
    async updateDraft(draftId, etag, input) {
      const res = await request<{ data: ApiMailDraft }>(
        'PATCH',
        `/drafts/${encodeURIComponent(draftId)}`,
        input,
        { 'If-Match': etag },
      );
      return res.data;
    },
    async deleteDraft(draftId) {
      const res = await request<{ data: { id: string; status: 'discarded' } }>(
        'DELETE',
        `/drafts/${encodeURIComponent(draftId)}`,
      );
      return res.data;
    },
    async sendDraft(draftId, input) {
      const res = await request<{ data: ApiSendOutboxResult }>(
        'POST',
        `/drafts/${encodeURIComponent(draftId)}/send`,
        { confirmed_recipients: input.confirmed_recipients },
        { 'Idempotency-Key': input.idempotency_key },
      );
      return res.data;
    },
  };
}

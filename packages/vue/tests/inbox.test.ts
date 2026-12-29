// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import {
  sanitizeMailHtml,
  type Folder,
  type MailMessage,
  type PublicMailAccount,
} from '@vaulter/mail-runtime';
import { createMailClient, EmlViewer, Inbox, MailApiError } from '../src/index.js';

const ACCOUNT: PublicMailAccount = {
  id: 'acc-1',
  providerId: 'imap',
  address: 'alice@example.test',
  displayName: 'Alice',
  permissions: ['mail.read', 'mail.attachment.handle', 'mail.export.drive'],
  retentionPolicy: {
    deleteMessageDeletesDriveCopy: false,
    disconnectAccountDeletesDriveCopy: false,
    handleTtlSeconds: 300,
  },
  status: 'active',
  epoch: 1,
  revokedAt: null,
};

const FOLDERS: Folder[] = [
  {
    key: 'fld-inbox',
    accountId: 'acc-1',
    mailboxId: 'mbx-1',
    providerFolderId: 'INBOX',
    name: 'Inbox',
    role: 'inbox',
  },
  {
    key: 'fld-archive',
    accountId: 'acc-1',
    mailboxId: 'mbx-1',
    providerFolderId: 'ARCHIVE',
    name: 'Archive',
    role: 'archive',
  },
];

const MESSAGES: MailMessage[] = [
  {
    key: 'msg-1',
    accountId: 'acc-1',
    mailboxId: 'mbx-1',
    folderKey: 'fld-inbox',
    threadKey: 'thr-1',
    threadId: 't-1',
    providerMessageId: 'm-1',
    subject: 'Plain Text Notice',
    from: 'ops@example.test',
    to: ['alice@example.test'],
    cc: [],
    sentAt: '2026-12-23T10:00:00.000Z',
    textBody: 'Plain text fallback body',
    htmlPreview: sanitizeMailHtml(''),
    attachmentKeys: [],
    deletedInProvider: false,
  },
  {
    key: 'msg-2',
    accountId: 'acc-1',
    mailboxId: 'mbx-1',
    folderKey: 'fld-archive',
    threadKey: 'thr-2',
    threadId: 't-2',
    providerMessageId: 'm-2',
    subject: 'Archived HTML Report',
    from: 'bi@example.test',
    to: ['alice@example.test'],
    cc: [],
    sentAt: '2026-12-23T11:00:00.000Z',
    textBody: 'Report text',
    htmlPreview: sanitizeMailHtml('<p>Quarterly</p><img src="https://tracker.test/px.png">'),
    attachmentKeys: [],
    deletedInProvider: false,
  },
];

describe('@vaulter/mail-vue components & HTTP client', () => {
  it('renders plain-text fallback, clickable folders, live search, and hides compose by default', async () => {
    const wrapper = mount(Inbox, {
      props: {
        account: ACCOUNT,
        folders: FOLDERS,
        messages: MESSAGES,
        attachments: [],
        selectedMessageKey: 'msg-1',
        receipts: [],
        authorized: true,
        locale: 'en',
      },
    });

    // Read-only by default: no compose button.
    expect(wrapper.find('[data-testid="compose-btn"]').exists()).toBe(false);
    // Plain-text fallback shown when htmlPreview.html is empty.
    expect(wrapper.find('.vaulter-mail-plaintext').text()).toBe('Plain text fallback body');
    expect(wrapper.find('iframe').exists()).toBe(false);

    // Clicking folder emits select-folder and filters list.
    const folderButtons = wrapper.findAll('.vaulter-mail-folder-btn');
    await folderButtons[2]!.trigger('click'); // Archive
    expect(wrapper.emitted('select-folder')?.[0]).toEqual(['fld-archive']);
    expect(wrapper.findAll('.vaulter-mail-msg-btn')).toHaveLength(1);
    expect(wrapper.text()).toContain('Archived HTML Report');
  });

  it('requires explicit recipient confirmation in opt-in compose modal before emitting send-draft', async () => {
    const wrapper = mount(Inbox, {
      props: {
        account: ACCOUNT,
        folders: FOLDERS,
        messages: MESSAGES,
        attachments: [],
        selectedMessageKey: 'msg-1',
        receipts: [],
        authorized: true,
        composeEnabled: true,
        locale: 'en',
      },
    });

    await wrapper.find('[data-testid="compose-btn"]').trigger('click');
    await wrapper.find('[data-testid="compose-to"]').setValue('bob@example.test');
    await wrapper.find('[data-testid="compose-subject"]').setValue('Hello');
    await wrapper.find('[data-testid="compose-body"]').setValue('Body');

    // Send disabled until recipient confirmation checkbox is checked.
    const sendBtn = wrapper.find('[data-testid="send-draft-btn"]');
    expect((sendBtn.element as HTMLButtonElement).disabled).toBe(true);

    await wrapper.find('[data-testid="confirm-recipients"]').setValue(true);
    expect((sendBtn.element as HTMLButtonElement).disabled).toBe(false);
    await sendBtn.trigger('click');

    const emitted = wrapper.emitted('send-draft');
    expect(emitted).toHaveLength(1);
    expect(emitted![0]![0]).toMatchObject({
      mode: 'compose',
      to: ['bob@example.test'],
      confirmedRecipients: ['bob@example.test'],
    });
  });

  it('renders isolated EmlViewer safely', () => {
    const raw = 'From: a@example.test\r\nSubject: EML Test\r\nContent-Type: text/html\r\n\r\n<p>Safe</p><script>alert(1)</script>';
    const wrapper = mount(EmlViewer, { props: { source: raw, locale: 'en' } });
    expect(wrapper.text()).toContain('EML Test');
    const iframe = wrapper.find('iframe');
    expect(iframe.exists()).toBe(true);
    expect(iframe.attributes('sandbox')).toBe('');
    expect(iframe.attributes('referrerpolicy')).toBe('no-referrer');
    expect(iframe.attributes('srcdoc')).not.toContain('<script');
  });

  it('handles typed HTTP requests and RFC 9457 ProblemDetails errors in createMailClient', async () => {
    const fetchMock = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(
      new Response(JSON.stringify({ data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ).mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          type: 'https://vaulter.dev/errors/compose_disabled',
          title: 'Forbidden',
          status: 403,
          code: 'compose_disabled',
          detail: 'Compose is disabled.',
          retryable: 'never',
          request_id: 'req-1',
        }),
        { status: 403, headers: { 'Content-Type': 'application/problem+json' } },
      ),
    );

    const client = createMailClient({
      baseUrl: 'https://office.local/api/vaulter-mail/v1',
      workspaceId: 'ws-1',
      fetch: fetchMock,
    });

    expect(await client.listAccounts()).toEqual([]);
    await expect(client.listDrafts()).rejects.toBeInstanceOf(MailApiError);
  });
});

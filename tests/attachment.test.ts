import { describe, expect, it } from 'vitest';
import {
  computeSha256Hex,
  encodeBase64,
  HTML_SOURCE_VIEWER_KEY,
  InMemoryDriveSavePort,
  MailProviderError,
  makeAttachmentKey,
  makeMessageKey,
  PDF_VIEWER_KEY,
  probeAttachmentFormat,
  ReadOnlyMailProvider,
  sanitizeMailHtml,
  sanitizeTargetFilename,
  utf8Encode,
  type AuthorizationPort,
  type MailProviderActor,
  type ScannerPort,
} from '../packages/runtime/src/index.js';

const VALID_PDF_BYTES = utf8Encode('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n');
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const ELF_BYTES = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
const MACHO_BYTES = new Uint8Array([0xcf, 0xfa, 0xed, 0xfe, 0x07, 0x00, 0x00, 0x01]);
const ZIP_BYTES = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
const LNK_BYTES = new Uint8Array([0x4c, 0x00, 0x00, 0x00, 0x01, 0x14, 0x02, 0x00]);

const ACTOR: MailProviderActor = { principalId: 'user-1', workspaceId: 'ws-1' };
const OTHER_USER: MailProviderActor = { principalId: 'user-2', workspaceId: 'ws-1' };
const OTHER_WORKSPACE: MailProviderActor = { principalId: 'user-1', workspaceId: 'ws-2' };

function createHarness(overrides?: {
  auth?: Partial<AuthorizationPort>;
  scanner?: ScannerPort;
  maxAttachmentBytes?: number;
  maxPageSize?: number;
  maxHandleTtlSeconds?: number;
  now?: () => Date;
}) {
  const driveSave = new InMemoryDriveSavePort();
  const auth: AuthorizationPort = {
    canReadMail: overrides?.auth?.canReadMail ?? (() => true),
    canSaveToDrive: overrides?.auth?.canSaveToDrive ?? (() => true),
  };
  const scanner: ScannerPort = overrides?.scanner ?? {
    scan: () => ({ status: 'clean' }),
  };
  const provider = new ReadOnlyMailProvider({
    authorization: auth,
    scanner,
    driveSave,
    maxAttachmentBytes: overrides?.maxAttachmentBytes,
    maxPageSize: overrides?.maxPageSize,
    maxHandleTtlSeconds: overrides?.maxHandleTtlSeconds,
    clock: overrides?.now,
  });
  return { provider, driveSave };
}

function setupAccountAndMailbox(
  provider: ReadOnlyMailProvider,
  accountId: string,
  mailboxId = 'inbox-main',
  address = `${accountId}@example.test`,
) {
  const account = provider.registerAccount({
    id: accountId,
    providerId: 'imap-ro',
    address,
    displayName: accountId,
    secretRef: `vault://mail/${accountId}/readonly-token`,
  });
  provider.registerMailbox({
    id: mailboxId,
    accountId,
    providerMailboxId: `provider-${mailboxId}`,
    name: 'Inbox',
  });
  return account;
}

describe('ReadOnlyMailProvider & HTML5 sanitizer hardening', () => {
  it('stays strictly read-only, rejects send commands, verifies FIPS SHA-256, and never exposes secretRef', async () => {
    expect(computeSha256Hex(utf8Encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    const { provider } = createHarness();
    expect(provider.mode).toBe('read-only');
    expect(provider.sendEnabled).toBe(false);
    expect('sendMessage' in provider).toBe(false);

    const registered = setupAccountAndMailbox(provider, 'acc-secret');
    expect('secretRef' in registered).toBe(false);
    const fetched = await provider.getAccount('acc-secret', ACTOR);
    expect(fetched).not.toBeNull();
    expect('secretRef' in (fetched as Record<string, unknown>)).toBe(false);

    for (const cmd of ['send', 'mail.send', 'message.send', 'compose', 'inbox.send']) {
      expect(() => provider.assertCommandAllowed(cmd)).toThrowError(MailProviderError);
    }
  });

  it('isolates accounts with identical providerMessageId and enforces auth on all read methods', async () => {
    const { provider } = createHarness({
      auth: {
        canReadMail: (actor, accountId) =>
          actor.principalId === 'user-1' || accountId === 'acc-b',
      },
    });
    setupAccountAndMailbox(provider, 'acc-a', 'mbx-1', 'a@example.test');
    setupAccountAndMailbox(provider, 'acc-b', 'mbx-1', 'b@example.test');

    expect(makeMessageKey('a:b', 'c')).not.toBe(makeMessageKey('a', 'b:c'));
    expect(makeAttachmentKey('a', 'm:1', 'att')).not.toBe(makeAttachmentKey('a:m', '1', 'att'));

    await provider.syncPage(
      {
        accountId: 'acc-a',
        mailboxId: 'mbx-1',
        expectedCursor: null,
        nextCursor: 'cur-a-1',
        folders: [{ providerFolderId: 'INBOX', name: 'Inbox', role: 'inbox' }],
        messages: [
          {
            providerMessageId: 'msg-42',
            providerThreadId: 'thr-1',
            providerFolderId: 'INBOX',
            subject: 'Contract A',
            from: 'alpha@partner.test',
            to: ['a@example.test'],
            sentAt: '2026-12-23T10:00:00.000Z',
            textBody: 'Body A',
            attachments: [
              {
                providerAttachmentId: 'att-1',
                filename: 'contract-a.pdf',
                declaredMimeType: 'application/pdf',
                sizeBytes: VALID_PDF_BYTES.byteLength,
                bytes: VALID_PDF_BYTES,
              },
            ],
          },
        ],
      },
      ACTOR,
    );

    await provider.syncPage(
      {
        accountId: 'acc-b',
        mailboxId: 'mbx-1',
        expectedCursor: null,
        nextCursor: 'cur-b-1',
        folders: [{ providerFolderId: 'INBOX', name: 'Inbox', role: 'inbox' }],
        messages: [
          {
            providerMessageId: 'msg-42',
            providerThreadId: 'thr-1',
            providerFolderId: 'INBOX',
            subject: 'Contract B',
            from: 'beta@partner.test',
            to: ['b@example.test'],
            sentAt: '2026-12-23T10:05:00.000Z',
            textBody: 'Body B',
            attachments: [
              {
                providerAttachmentId: 'att-1',
                filename: 'logo-b.png',
                declaredMimeType: 'image/png',
                sizeBytes: PNG_BYTES.byteLength,
                bytes: PNG_BYTES,
              },
            ],
          },
        ],
      },
      ACTOR,
    );

    const keyA = makeMessageKey('acc-a', 'msg-42');
    const keyB = makeMessageKey('acc-b', 'msg-42');

    // Unauthorized principal blocked on EVERY read/list/delete/disconnect method.
    await expect(provider.listMessages('acc-a', OTHER_USER)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(provider.listFolders('acc-a', OTHER_USER)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(provider.listThreads('acc-a', OTHER_USER)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(provider.listAttachmentsForMessage(keyA, OTHER_USER)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(provider.getAccount('acc-a', OTHER_USER)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(provider.getMailboxCursor('acc-a', 'mbx-1', OTHER_USER)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(provider.deleteMessage(keyA, OTHER_USER)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(provider.disconnectAccount('acc-a', OTHER_USER)).rejects.toMatchObject({ code: 'unauthorized' });

    const msgA = await provider.getMessage(keyA, ACTOR);
    const msgB = await provider.getMessage(keyB, ACTOR);
    expect(msgA.subject).toBe('Contract A');
    expect(msgB.subject).toBe('Contract B');
    expect((await provider.getMailboxCursor('acc-a', 'mbx-1', ACTOR))?.providerCursor).toBe('cur-a-1');

    const handleA = await provider.createAttachmentHandle(keyA, 'att-1', ACTOR);
    // Cross-actor handle theft blocked on getHandle, openAttachmentForViewer, buildOfficeHandoff, saveAttachmentToDrive.
    await expect(provider.getHandle(handleA.token, OTHER_USER)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(provider.openAttachmentForViewer(handleA.token, OTHER_USER)).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(
      provider.saveAttachmentToDrive({
        operationId: 'op-theft',
        handleToken: handleA.token,
        actor: OTHER_USER,
        destinationFolderId: 'folder-1',
      }),
    ).rejects.toMatchObject({ code: 'unauthorized' });
    await expect(
      provider.buildOfficeHandoffForMessage(keyB, ACTOR, { handleToken: handleA.token }),
    ).rejects.toMatchObject({ code: 'handle_invalid' });
  });

  it('enforces atomic syncPage, maxPageSize, maxAttachmentBytes, strict expectedCursor CAS, and full sameContent diffing', async () => {
    const { provider } = createHarness({ maxPageSize: 2, maxAttachmentBytes: 24 });
    setupAccountAndMailbox(provider, 'acc-sync');

    // Exceeds maxPageSize -> zero state mutated.
    await expect(
      provider.syncPage(
        {
          accountId: 'acc-sync',
          mailboxId: 'inbox-main',
          expectedCursor: null,
          nextCursor: 'c-big',
          messages: [1, 2, 3].map((n) => ({
            providerMessageId: `m-${n}`,
            providerThreadId: 't-1',
            providerFolderId: 'INBOX',
            subject: `Msg ${n}`,
            from: 'a@example.test',
            to: ['acc-sync@example.test'],
            sentAt: '2026-12-23T11:00:00.000Z',
          })),
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'limit_exceeded' });
    expect(await provider.getMailboxCursor('acc-sync', 'inbox-main', ACTOR)).toBeNull();

    // Oversize attachment on 2nd message aborts whole page atomically (1st message not written!).
    await expect(
      provider.syncPage(
        {
          accountId: 'acc-sync',
          mailboxId: 'inbox-main',
          expectedCursor: null,
          nextCursor: 'c-atomic',
          folders: [{ providerFolderId: 'INBOX', name: 'Inbox', role: 'inbox' }],
          messages: [
            {
              providerMessageId: 'm-ok',
              providerThreadId: 't-1',
              providerFolderId: 'INBOX',
              subject: 'Good',
              from: 'a@example.test',
              to: ['acc-sync@example.test'],
              sentAt: '2026-12-23T11:00:00.000Z',
            },
            {
              providerMessageId: 'm-bad',
              providerThreadId: 't-1',
              providerFolderId: 'INBOX',
              subject: 'Oversize',
              from: 'a@example.test',
              to: ['acc-sync@example.test'],
              sentAt: '2026-12-23T11:01:00.000Z',
              attachments: [
                {
                  providerAttachmentId: 'big-pdf',
                  filename: 'big.pdf',
                  declaredMimeType: 'application/pdf',
                  sizeBytes: VALID_PDF_BYTES.byteLength,
                  bytes: VALID_PDF_BYTES,
                },
              ],
            },
          ],
        },
        ACTOR,
      ),
    ).rejects.toMatchObject({ code: 'oversize_attachment' });
    expect(await provider.listMessages('acc-sync', ACTOR)).toHaveLength(0);
    expect(await provider.listFolders('acc-sync', ACTOR)).toHaveLength(0);

    // Valid sync succeeds.
    const page1 = {
      accountId: 'acc-sync',
      mailboxId: 'inbox-main',
      expectedCursor: null as string | null,
      nextCursor: 'cursor-1',
      folders: [{ providerFolderId: 'INBOX', name: 'Inbox', role: 'inbox' as const }],
      messages: [
        {
          providerMessageId: 'm-1',
          providerThreadId: 't-1',
          providerFolderId: 'INBOX',
          subject: 'Invoice',
          from: 'billing@example.test',
          to: ['acc-sync@example.test'],
          sentAt: '2026-12-23T11:00:00.000Z',
          htmlBody: '<p>Version 1</p>',
          attachments: [
            {
              providerAttachmentId: 'png-1',
              filename: 'logo.png',
              declaredMimeType: 'image/png',
              sizeBytes: PNG_BYTES.byteLength,
              bytes: PNG_BYTES,
            },
          ],
        },
      ],
    };
    const first = await provider.syncPage(page1, ACTOR);
    expect(first.addedMessages).toBe(1);

    // Rejects expectedCursor: null once a cursor already exists!
    await expect(provider.syncPage({ ...page1, expectedCursor: null }, ACTOR)).rejects.toMatchObject({
      code: 'cursor_mismatch',
    });

    // Exact replay with current cursor deduplicates.
    const second = await provider.syncPage({ ...page1, expectedCursor: 'cursor-1', nextCursor: 'cursor-2' }, ACTOR);
    expect(second.deduplicatedMessages).toBe(1);
    expect(second.updatedMessages).toBe(0);

    // Changing only HTML body or sender triggers an update (sameContent covers htmlPreview & metadata).
    const third = await provider.syncPage(
      {
        ...page1,
        expectedCursor: 'cursor-2',
        nextCursor: 'cursor-3',
        messages: [{ ...page1.messages[0]!, htmlBody: '<p><strong>Version 2</strong></p>' }],
      },
      ACTOR,
    );
    expect(third.updatedMessages).toBe(1);
    expect(third.deduplicatedMessages).toBe(0);
  });

  it('sanitizes HTML5 edge cases: > in quotes, <img/src>, prototype pollution, templates, entities, and raster data:images', () => {
    const hostileHtml = `
      <!doctype html>
      <html>
        <head>
          <title>SECRET HEAD TITLE</title>
          <style>body { background: url(https://css-tracker.test/bg.png); }</style>
          <link rel="stylesheet" href="https://css-tracker.test/ext.css">
          <meta http-equiv="refresh" content="0;url=https://evil.test">
          <base href="https://evil.test/">
        </head>
        <body background="https://body-tracker.test/px.gif">
          <!--[if mso]><p>Outlook hidden</p><![endif]-->
          <p title="a > b" onclick="alert(1)" style="background:url(https://inline.test/bg.png)">Hello &amp; Welcome</p>
          <img/src="https://slash-tracker.test/pixel.gif" alt="px">
          <img src="//cdn.test/banner.png" srcset="https://cdn.test/2x.png 2x" alt="banner">
          <template><script>alert(1)</script><p>Hidden template text</p></template>
          <noscript><img src="https://noscript-tracker.test/px.png"></noscript>
          <svg><image href="https://svg-tracker.test/px.png"></image><script>alert(2)</script></svg>
          <toString>Safe inner text</toString>
          <constructor>Also safe</constructor>
          <a href="javascript:alert(3)">Link Text</a>
          <video poster="https://video-tracker.test/poster.jpg"><source src="https://video-tracker.test/v.mp4"></video>
          <!-- unclosed comment
        </body>
      </html>
    `;

    const sanitized = sanitizeMailHtml(hostileHtml);

    expect(sanitized.viewerHandoff.viewerKey).toBe(HTML_SOURCE_VIEWER_KEY);
    expect(sanitized.viewerHandoff.sandbox).toBe('');
    expect(sanitized.viewerHandoff.referrerPolicy).toBe('no-referrer');
    expect(sanitized.viewerHandoff.csp).toContain("img-src 'none'");

    // Zero remote URLs, scripts, head title, or template text leak through.
    expect(sanitized.html).not.toContain('css-tracker.test');
    expect(sanitized.html).not.toContain('body-tracker.test');
    expect(sanitized.html).not.toContain('slash-tracker.test');
    expect(sanitized.html).not.toContain('svg-tracker.test');
    expect(sanitized.html).not.toContain('video-tracker.test');
    expect(sanitized.html).not.toContain('SECRET HEAD TITLE');
    expect(sanitized.html).not.toContain('Hidden template text');
    expect(sanitized.html).not.toContain('<script');
    expect(sanitized.html).not.toContain('onclick');
    expect(sanitized.html).not.toContain('javascript:');

    // Single entity decode/re-escape: never double-escapes `&amp;` into `&amp;amp;`.
    expect(sanitized.html).toContain('Hello &amp; Welcome');
    expect(sanitized.html).not.toContain('&amp;amp;');
    expect(sanitized.plainText).toContain('Hello & Welcome');
    expect(sanitized.plainText).toContain('Link Text');

    // Prototype pollution tags must produce string reasons, never Function.prototype!
    for (const item of sanitized.excluded) {
      expect(typeof item.reason).toBe('string');
    }

    // Trackers across <style>, <link>, <body>, <img/src>, <video>, <svg> were recorded.
    const blockedUrls = sanitized.blockedRemoteImages.map((b) => b.url).join(' ');
    expect(blockedUrls).toContain('css-tracker.test');
    expect(blockedUrls).toContain('body-tracker.test');
    expect(blockedUrls).toContain('slash-tracker.test');
    expect(blockedUrls).toContain('video-tracker.test');

    // Safe inline raster data image validation: allows real PNG, rejects fake PNG and SVG data URI.
    const validPngDataUri = `data:image/png;base64,${encodeBase64(PNG_BYTES)}`;
    const svgDataUri = `data:image/svg+xml;base64,${encodeBase64(utf8Encode('<svg onload="alert(1)"/>'))}`;
    const fakePngDataUri = `data:image/png;base64,${encodeBase64(utf8Encode('<svg onload="alert(1)"/>'))}`;

    const withInline = sanitizeMailHtml(
      `<img src="${validPngDataUri}" alt="ok"><img src="${svgDataUri}" alt="svg"><img src="${fakePngDataUri}" alt="fake">`,
      { allowSafeInlineDataImages: true },
    );
    expect(withInline.html).toContain(validPngDataUri);
    expect(withInline.html).not.toContain('image/svg+xml');
    expect(withInline.blockedRemoteImages).toHaveLength(2);
    expect(withInline.viewerHandoff.csp).toContain('img-src data:');

    // When allowSafeInlineDataImages=true but ONLY rejected images exist, CSP stays img-src 'none'.
    const rejectedOnly = sanitizeMailHtml(`<img src="${svgDataUri}">`, {
      allowSafeInlineDataImages: true,
    });
    expect(rejectedOnly.viewerHandoff.csp).toContain("img-src 'none'");
  });

  it('blocks HTML, SVG, Mach-O, .hta, .jar, .lnk, and macro Office attachments and enforces verified MIME + safe targetFilename', async () => {
    expect(probeAttachmentFormat('page.html', 'text/html', utf8Encode('<html></html>')).dangerousExecutable).toBe(true);
    expect(probeAttachmentFormat('icon.svg', 'image/svg+xml', utf8Encode('<svg></svg>')).dangerousExecutable).toBe(true);
    expect(probeAttachmentFormat('payload.hta', 'application/octet-stream', utf8Encode('hello')).dangerousExecutable).toBe(true);
    expect(probeAttachmentFormat('app.jar', 'application/zip', ZIP_BYTES).dangerousExecutable).toBe(true);
    expect(probeAttachmentFormat('shortcut.lnk', 'application/octet-stream', LNK_BYTES).dangerousExecutable).toBe(true);
    expect(probeAttachmentFormat('macro.docm', 'application/zip', ZIP_BYTES).dangerousExecutable).toBe(true);
    expect(probeAttachmentFormat('macro.xlsm', 'application/zip', ZIP_BYTES).dangerousExecutable).toBe(true);
    expect(probeAttachmentFormat('macro.pptm', 'application/zip', ZIP_BYTES).dangerousExecutable).toBe(true);
    expect(probeAttachmentFormat('macho.bin', 'application/octet-stream', MACHO_BYTES).dangerousExecutable).toBe(true);

    expect(sanitizeTargetFilename('../evil.pdf').valid).toBe(false);
    expect(sanitizeTargetFilename('sub/evil.pdf').valid).toBe(false);
    expect(sanitizeTargetFilename('report.exe').valid).toBe(false);
    expect(sanitizeTargetFilename('report.docm').valid).toBe(false);
    expect(sanitizeTargetFilename('report.pdf').valid).toBe(true);

    const { provider, driveSave } = createHarness();
    setupAccountAndMailbox(provider, 'acc-probe');
    await provider.syncPage(
      {
        accountId: 'acc-probe',
        mailboxId: 'inbox-main',
        expectedCursor: null,
        nextCursor: 'c1',
        messages: [
          {
            providerMessageId: 'm1',
            providerThreadId: 't1',
            providerFolderId: 'INBOX',
            subject: 'Files',
            from: 'sender@example.test',
            to: ['acc-probe@example.test'],
            sentAt: '2026-12-23T12:00:00.000Z',
            attachments: [
              {
                providerAttachmentId: 'png-as-octet',
                filename: 'diagram.png',
                declaredMimeType: 'application/octet-stream',
                sizeBytes: PNG_BYTES.byteLength,
                bytes: PNG_BYTES,
              },
              {
                providerAttachmentId: 'pdf-1',
                filename: 'doc.pdf',
                declaredMimeType: 'application/pdf',
                sizeBytes: VALID_PDF_BYTES.byteLength,
                bytes: VALID_PDF_BYTES,
              },
            ],
          },
        ],
      },
      ACTOR,
    );

    const msgKey = makeMessageKey('acc-probe', 'm1');

    // Renaming a safe PDF to a traversal path or dangerous extension is blocked.
    const pdfHandle = await provider.createAttachmentHandle(msgKey, 'pdf-1', ACTOR);
    const badNameRcpt = await provider.saveAttachmentToDrive({
      operationId: 'op-traversal',
      handleToken: pdfHandle.token,
      actor: ACTOR,
      destinationFolderId: 'folder-1',
      targetFilename: '../../etc/passwd',
    });
    expect(badNameRcpt.status).toBe('aborted');
    expect(badNameRcpt.errorCode).toBe('invalid_filename');

    const badExtRcpt = await provider.saveAttachmentToDrive({
      operationId: 'op-dangerous-rename',
      handleToken: pdfHandle.token,
      actor: ACTOR,
      destinationFolderId: 'folder-1',
      targetFilename: 'invoice.html',
    });
    expect(badExtRcpt.status).toBe('aborted');
    expect(badExtRcpt.errorCode).toBe('invalid_filename');

    // Verified canonical MIME (`image/png`) is committed to Drive, NOT untrusted `application/octet-stream`.
    const pngHandle = await provider.createAttachmentHandle(msgKey, 'png-as-octet', ACTOR);
    const pngRcpt = await provider.saveAttachmentToDrive({
      operationId: 'op-verified-mime',
      handleToken: pngHandle.token,
      actor: ACTOR,
      destinationFolderId: 'folder-1',
    });
    expect(pngRcpt.status).toBe('committed');
    expect(pngRcpt.mimeType).toBe('image/png');
    const savedObj = driveSave.getObject(pngRcpt.driveObjectId!);
    expect(savedObj?.mimeType).toBe('image/png');
  });

  it('enforces workspace-scoped idempotency, payload digest mismatch, and concurrent TOCTOU mutex', async () => {
    let scanCalls = 0;
    const { provider, driveSave } = createHarness({
      scanner: {
        scan: async () => {
          scanCalls++;
          await new Promise((resolve) => setTimeout(resolve, 25));
          return { status: 'clean' };
        },
      },
    });
    setupAccountAndMailbox(provider, 'acc-idem');
    await provider.syncPage(
      {
        accountId: 'acc-idem',
        mailboxId: 'inbox-main',
        expectedCursor: null,
        nextCursor: 'c1',
        messages: [
          {
            providerMessageId: 'm1',
            providerThreadId: 't1',
            providerFolderId: 'INBOX',
            subject: 'Report',
            from: 'r@example.test',
            to: ['acc-idem@example.test'],
            sentAt: '2026-12-23T12:00:00.000Z',
            attachments: [
              {
                providerAttachmentId: 'pdf-1',
                filename: 'report.pdf',
                declaredMimeType: 'application/pdf',
                sizeBytes: VALID_PDF_BYTES.byteLength,
                bytes: VALID_PDF_BYTES,
              },
            ],
          },
        ],
      },
      ACTOR,
    );

    const msgKey = makeMessageKey('acc-idem', 'm1');
    const handle = await provider.createAttachmentHandle(msgKey, 'pdf-1', ACTOR);

    // Two concurrent identical requests coalesce via per-(workspaceId, operationId) mutex!
    const [r1, r2] = await Promise.all([
      provider.saveAttachmentToDrive({
        operationId: 'op-race',
        handleToken: handle.token,
        actor: ACTOR,
        destinationFolderId: 'folder-a',
      }),
      provider.saveAttachmentToDrive({
        operationId: 'op-race',
        handleToken: handle.token,
        actor: ACTOR,
        destinationFolderId: 'folder-a',
      }),
    ]);
    expect(r1.receiptId).toBe(r2.receiptId);
    expect(scanCalls).toBe(1);
    expect(driveSave.count()).toBe(1);

    // Reusing same operationId with DIFFERENT destinationFolderId throws idempotency_payload_mismatch!
    await expect(
      provider.saveAttachmentToDrive({
        operationId: 'op-race',
        handleToken: handle.token,
        actor: ACTOR,
        destinationFolderId: 'folder-b',
      }),
    ).rejects.toMatchObject({ code: 'idempotency_payload_mismatch' });

    // Other workspace cannot see ws-1's receipt and can safely use the same operationId independently.
    expect(await provider.verifySavedCopyStatus(r1.receiptId, OTHER_WORKSPACE)).toBeNull();
    await expect(provider.verifySavedCopyStatus(r1.receiptId, OTHER_USER)).rejects.toMatchObject({
      code: 'unauthorized',
    });

    const otherWsHandle = await provider.createAttachmentHandle(msgKey, 'pdf-1', OTHER_WORKSPACE);
    const otherWsRcpt = await provider.saveAttachmentToDrive({
      operationId: 'op-race',
      handleToken: otherWsHandle.token,
      actor: OTHER_WORKSPACE,
      destinationFolderId: 'folder-ws2',
    });
    expect(otherWsRcpt.status).toBe('committed');
    expect(otherWsRcpt.receiptId).not.toBe(r1.receiptId);
    expect(driveSave.count()).toBe(2);
  });

  it('enforces strictly monotonic epoch across disconnect/re-register, validates TTL, purges local mail on disconnect, and keeps Drive copies & receipts', async () => {
    let currentTime = new Date('2026-12-23T12:00:00.000Z');
    const { provider, driveSave } = createHarness({
      maxHandleTtlSeconds: 600,
      now: () => currentTime,
    });
    const acc1 = setupAccountAndMailbox(provider, 'acc-life');
    expect(acc1.epoch).toBe(1);

    await provider.syncPage(
      {
        accountId: 'acc-life',
        mailboxId: 'inbox-main',
        expectedCursor: null,
        nextCursor: 'c1',
        messages: [
          {
            providerMessageId: 'm1',
            providerThreadId: 't1',
            providerFolderId: 'INBOX',
            subject: 'Lifecycle',
            from: 'life@example.test',
            to: ['acc-life@example.test'],
            sentAt: '2026-12-23T12:00:00.000Z',
            attachments: [
              {
                providerAttachmentId: 'pdf-1',
                filename: 'keep.pdf',
                declaredMimeType: 'application/pdf',
                sizeBytes: VALID_PDF_BYTES.byteLength,
                bytes: VALID_PDF_BYTES,
              },
            ],
          },
        ],
      },
      ACTOR,
    );

    const msgKey = makeMessageKey('acc-life', 'm1');

    // Invalid TTLs rejected.
    for (const badTtl of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 9999]) {
      await expect(
        provider.createAttachmentHandle(msgKey, 'pdf-1', ACTOR, badTtl),
      ).rejects.toMatchObject({ code: 'invalid_ttl' });
    }

    const handle = await provider.createAttachmentHandle(msgKey, 'pdf-1', ACTOR, 60);
    const opened = await provider.openAttachmentForViewer(handle.token, ACTOR);
    expect(opened.pdfViewerHandoff?.viewerKey).toBe(PDF_VIEWER_KEY);

    const committed = await provider.saveAttachmentToDrive({
      operationId: 'op-keep',
      handleToken: handle.token,
      actor: ACTOR,
      destinationFolderId: 'folder-safe',
    });
    expect(committed.status).toBe('committed');

    // Disconnect revokes account, bumps epoch to 2, purges messages/attachments, keeps Drive copy & receipt.
    const disconnected = await provider.disconnectAccount('acc-life', ACTOR);
    expect(disconnected.destroyedHandles).toBe(1);
    expect(disconnected.purgedMessages).toBe(1);
    expect(disconnected.purgedAttachments).toBe(1);

    const status = await provider.verifySavedCopyStatus(committed.receiptId, ACTOR);
    expect(status?.driveObjectExists).toBe(true);
    expect(status?.mailAccountActive).toBe(false);
    expect(driveSave.count()).toBe(1);

    // Re-registering the same account ID increments epoch monotonically to 3 (NEVER resets to 1!).
    const reregistered = setupAccountAndMailbox(provider, 'acc-life');
    expect(reregistered.epoch).toBe(3);

    // Sweep removes revoked/expired handles cleanly.
    currentTime = new Date('2026-12-23T12:05:00.000Z');
    expect(provider.sweepExpiredHandles()).toBeGreaterThanOrEqual(1);
    expect(await provider.getHandle(handle.token, ACTOR)).toBeNull();
  });

  it('rejects ELF binaries and destination/mail authorization revocations mid-scan', async () => {
    let allowMail = true;
    let allowDest = true;
    let hook: (() => void) | null = null;
    const { provider, driveSave } = createHarness({
      auth: {
        canReadMail: () => allowMail,
        canSaveToDrive: () => allowDest,
      },
      scanner: {
        scan: async () => {
          hook?.();
          return { status: 'clean' };
        },
      },
    });
    setupAccountAndMailbox(provider, 'acc-sec');
    await provider.syncPage(
      {
        accountId: 'acc-sec',
        mailboxId: 'inbox-main',
        expectedCursor: null,
        nextCursor: 'c1',
        messages: [
          {
            providerMessageId: 'm1',
            providerThreadId: 't1',
            providerFolderId: 'INBOX',
            subject: 'Security',
            from: 'sec@example.test',
            to: ['acc-sec@example.test'],
            sentAt: '2026-12-23T12:00:00.000Z',
            attachments: [
              {
                providerAttachmentId: 'pdf-1',
                filename: 'policy.pdf',
                declaredMimeType: 'application/pdf',
                sizeBytes: VALID_PDF_BYTES.byteLength,
                bytes: VALID_PDF_BYTES,
              },
              {
                providerAttachmentId: 'elf-1',
                filename: 'bin.dat',
                declaredMimeType: 'application/octet-stream',
                sizeBytes: ELF_BYTES.byteLength,
                bytes: ELF_BYTES,
              },
            ],
          },
        ],
      },
      ACTOR,
    );

    const msgKey = makeMessageKey('acc-sec', 'm1');
    const elfHandle = await provider.createAttachmentHandle(msgKey, 'elf-1', ACTOR);
    const elfRcpt = await provider.saveAttachmentToDrive({
      operationId: 'op-elf',
      handleToken: elfHandle.token,
      actor: ACTOR,
      destinationFolderId: 'folder-1',
    });
    expect(elfRcpt.status).toBe('aborted');
    expect(elfRcpt.errorCode).toBe('source_verification_failed');

    const pdfHandle = await provider.createAttachmentHandle(msgKey, 'pdf-1', ACTOR);
    hook = () => {
      allowMail = false;
    };
    const mailRevokedRcpt = await provider.saveAttachmentToDrive({
      operationId: 'op-mail-revoked-midscan',
      handleToken: pdfHandle.token,
      actor: ACTOR,
      destinationFolderId: 'folder-1',
    });
    expect(mailRevokedRcpt.status).toBe('aborted');
    expect(mailRevokedRcpt.errorCode).toBe('unauthorized');

    allowMail = true;
    hook = () => {
      allowDest = false;
    };
    const destRevokedRcpt = await provider.saveAttachmentToDrive({
      operationId: 'op-dest-revoked-midscan',
      handleToken: pdfHandle.token,
      actor: ACTOR,
      destinationFolderId: 'folder-1',
    });
    expect(destRevokedRcpt.status).toBe('aborted');
    expect(destRevokedRcpt.errorCode).toBe('destination_revoked');
    expect(driveSave.count()).toBe(0);
  });
});

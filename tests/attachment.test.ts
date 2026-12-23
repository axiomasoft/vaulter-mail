import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computeSha256Hex,
  HTML_SOURCE_VIEWER_KEY,
  InMemoryDriveSavePort,
  MailProviderError,
  makeAttachmentKey,
  makeMessageKey,
  PDF_VIEWER_KEY,
  probeAttachmentFormat,
  ReadOnlyMailProvider,
  sanitizeMailHtml,
  type AuthorizationPort,
  type MailProviderActor,
  type ScannerPort,
} from '../packages/runtime/src/index.ts';

const VALID_PDF_BYTES = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n', 'utf8');
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);
const ELF_BYTES = Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
const ACTOR: MailProviderActor = { principalId: 'user-1', workspaceId: 'ws-1' };

function createHarness(overrides?: {
  auth?: Partial<AuthorizationPort>;
  scanner?: ScannerPort;
  maxAttachmentBytes?: number;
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
  provider.registerAccount({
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
    name: 'Входящие',
  });
}

test('provider is strictly read-only and rejects any send command', () => {
  const { provider } = createHarness();
  assert.equal(provider.mode, 'read-only');
  assert.equal(provider.sendEnabled, false);
  assert.equal('sendMessage' in provider, false);
  assert.equal('send' in provider, false);

  for (const cmd of ['send', 'mail.send', 'message.send', 'compose', 'inbox.send']) {
    assert.throws(
      () => provider.assertCommandAllowed(cmd),
      (err: unknown) => err instanceof MailProviderError && err.code === 'send_not_supported',
    );
  }
});

test('two mail accounts with the same providerMessageId stay strictly isolated', async () => {
  const { provider } = createHarness();
  setupAccountAndMailbox(provider, 'acc-a', 'mbx-1', 'a@example.test');
  setupAccountAndMailbox(provider, 'acc-b', 'mbx-1', 'b@example.test');

  // Delimiter collision guard.
  assert.notEqual(makeMessageKey('a:b', 'c'), makeMessageKey('a', 'b:c'));
  assert.notEqual(makeAttachmentKey('a', 'm:1', 'att'), makeAttachmentKey('a:m', '1', 'att'));

  const sharedMsgId = 'msg-42';
  const sharedAttId = 'att-1';

  await provider.syncPage(
    {
      accountId: 'acc-a',
      mailboxId: 'mbx-1',
      expectedCursor: null,
      nextCursor: 'cur-a-1',
      folders: [{ providerFolderId: 'INBOX', name: 'Входящие', role: 'inbox' }],
      messages: [
        {
          providerMessageId: sharedMsgId,
          providerThreadId: 'thr-1',
          providerFolderId: 'INBOX',
          subject: 'Договор A',
          from: 'alpha@partner.test',
          to: ['a@example.test'],
          sentAt: '2026-12-23T10:00:00.000Z',
          textBody: 'Текст A',
          attachments: [
            {
              providerAttachmentId: sharedAttId,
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
      folders: [{ providerFolderId: 'INBOX', name: 'Входящие', role: 'inbox' }],
      messages: [
        {
          providerMessageId: sharedMsgId,
          providerThreadId: 'thr-1',
          providerFolderId: 'INBOX',
          subject: 'Договор B',
          from: 'beta@partner.test',
          to: ['b@example.test'],
          sentAt: '2026-12-23T10:05:00.000Z',
          textBody: 'Текст B',
          attachments: [
            {
              providerAttachmentId: sharedAttId,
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

  const keyA = makeMessageKey('acc-a', sharedMsgId);
  const keyB = makeMessageKey('acc-b', sharedMsgId);
  assert.notEqual(keyA, keyB);

  const msgA = await provider.getMessage(keyA, ACTOR);
  const msgB = await provider.getMessage(keyB, ACTOR);
  assert.equal(msgA.subject, 'Договор A');
  assert.equal(msgB.subject, 'Договор B');

  assert.equal(provider.getMailboxCursor('acc-a', 'mbx-1')?.providerCursor, 'cur-a-1');
  assert.equal(provider.getMailboxCursor('acc-b', 'mbx-1')?.providerCursor, 'cur-b-1');

  const attsA = provider.listAttachmentsForMessage(keyA);
  const attsB = provider.listAttachmentsForMessage(keyB);
  assert.equal(attsA.length, 1);
  assert.equal(attsB.length, 1);
  assert.equal(attsA[0].filename, 'contract-a.pdf');
  assert.equal(attsB[0].filename, 'logo-b.png');

  // Handle from account A must not satisfy a handoff request for account B's message.
  const handleA = await provider.createAttachmentHandle(keyA, sharedAttId, ACTOR);
  await assert.rejects(
    () => provider.buildOfficeHandoffForMessage(keyB, ACTOR, { handleToken: handleA.token }),
    (err: unknown) => err instanceof MailProviderError && err.code === 'handle_invalid',
  );
});

test('repeated page sync does not duplicate messages, threads, or attachments and rejects stale cursor', async () => {
  const { provider } = createHarness();
  setupAccountAndMailbox(provider, 'acc-1');

  const page = {
    accountId: 'acc-1',
    mailboxId: 'inbox-main',
    expectedCursor: null as string | null,
    nextCursor: 'cursor-page-1',
    pageToken: 'tok-1',
    folders: [{ providerFolderId: 'INBOX', name: 'Входящие', role: 'inbox' as const }],
    messages: [
      {
        providerMessageId: 'm-100',
        providerThreadId: 't-100',
        providerFolderId: 'INBOX',
        subject: 'Счёт №100',
        from: 'billing@example.test',
        to: ['acc-1@example.test'],
        sentAt: '2026-12-23T11:00:00.000Z',
        htmlBody: '<p>Оплата по счёту</p>',
        attachments: [
          {
            providerAttachmentId: 'a-100',
            filename: 'invoice-100.pdf',
            declaredMimeType: 'application/pdf',
            sizeBytes: VALID_PDF_BYTES.byteLength,
            bytes: VALID_PDF_BYTES,
          },
        ],
      },
    ],
  };

  const first = await provider.syncPage(page, ACTOR);
  assert.equal(first.addedMessages, 1);
  assert.equal(first.addedAttachments, 1);
  assert.equal(first.cursor.generation, 1);

  // Replay exact same page again (expectedCursor: null or current cursor).
  const second = await provider.syncPage({ ...page, expectedCursor: 'cursor-page-1' }, ACTOR);
  assert.equal(second.addedMessages, 0);
  assert.equal(second.deduplicatedMessages, 1);
  assert.equal(second.addedAttachments, 0);
  assert.equal(second.deduplicatedAttachments, 1);
  assert.equal(second.cursor.generation, 2);

  assert.equal(provider.listMessages('acc-1').length, 1);
  assert.equal(provider.listThreads('acc-1').length, 1);
  assert.equal(provider.listThreads('acc-1')[0].messageKeys.length, 1);
  assert.equal(provider.listAttachmentsForMessage(makeMessageKey('acc-1', 'm-100')).length, 1);

  // Mismatched cursor is rejected.
  await assert.rejects(
    () => provider.syncPage({ ...page, expectedCursor: 'wrong-cursor' }, ACTOR),
    (err: unknown) => err instanceof MailProviderError && err.code === 'cursor_mismatch',
  );
});

test('HTML preview blocks remote images, scripts, styles, forms, and hands off to HT01', () => {
  const dirtyHtml = `
    <div>
      <p onclick="alert(1)" style="background:url(https://evil.test/bg.png)">Привет</p>
      <img src="https://tracker.example/pixel.gif" alt="pixel">
      <img src="//cdn.example/banner.png" srcset="https://cdn.example/2x.png 2x" alt="banner">
      <img src="cid:inline-1" alt="cid">
      <img src="data:image/png;base64,iVBORw0KGgo=" alt="inline-data">
      <script>fetch('https://evil.test/steal')</script>
      <style>body { background: url(https://evil.test/css.png); }</style>
      <iframe src="https://evil.test/frame"></iframe>
      <form action="https://evil.test/phish"><input name="pw"></form>
      <a href="javascript:alert(2)">Ссылка</a>
      <link rel="stylesheet" href="https://evil.test/a.css">
      <meta http-equiv="refresh" content="0;url=https://evil.test">
      <base href="https://evil.test/">
    </div>
  `;

  const sanitized = sanitizeMailHtml(dirtyHtml);

  assert.equal(sanitized.viewerHandoff.viewerKey, HTML_SOURCE_VIEWER_KEY);
  assert.equal(sanitized.viewerHandoff.mode, 'restricted-static');
  assert.equal(sanitized.viewerHandoff.sandbox, '');
  assert.equal(sanitized.viewerHandoff.referrerPolicy, 'no-referrer');
  assert.equal(sanitized.viewerHandoff.blockRemoteImages, true);
  assert.equal(sanitized.viewerHandoff.allowScripts, false);
  assert.equal(sanitized.viewerHandoff.allowForms, false);
  assert.equal(sanitized.viewerHandoff.allowNetwork, false);
  assert.match(sanitized.viewerHandoff.csp, /default-src 'none'/);
  assert.match(sanitized.viewerHandoff.csp, /img-src 'none'/);

  // Remote URLs and active markup must not appear in rendered HTML or srcDoc.
  assert.ok(!sanitized.html.includes('tracker.example'));
  assert.ok(!sanitized.html.includes('cdn.example'));
  assert.ok(!sanitized.html.includes('evil.test'));
  assert.ok(!sanitized.html.includes('<script'));
  assert.ok(!sanitized.html.includes('<iframe'));
  assert.ok(!sanitized.html.includes('onclick'));
  assert.ok(!sanitized.html.includes('javascript:'));
  assert.ok(!sanitized.html.includes('data:image/png'));
  assert.ok(sanitized.plainText.includes('Привет'));
  assert.ok(sanitized.plainText.includes('Ссылка'));

  // All remote images recorded in blockedRemoteImages.
  assert.ok(sanitized.blockedRemoteImages.length >= 5);
  assert.ok(sanitized.excluded.some((item) => item.kind === 'tag:script'));
  assert.ok(sanitized.excluded.some((item) => item.kind === 'attr:onclick'));
});

test('PDF attachment handoff verifies magic bytes and disables active content (PF01)', async () => {
  const { provider } = createHarness();
  setupAccountAndMailbox(provider, 'acc-pdf');

  await provider.syncPage(
    {
      accountId: 'acc-pdf',
      mailboxId: 'inbox-main',
      expectedCursor: null,
      nextCursor: 'c1',
      messages: [
        {
          providerMessageId: 'm-pdf',
          providerThreadId: 't-pdf',
          providerFolderId: 'INBOX',
          subject: 'PDF тест',
          from: 'sender@example.test',
          to: ['acc-pdf@example.test'],
          sentAt: '2026-12-23T12:00:00.000Z',
          attachments: [
            {
              providerAttachmentId: 'real-pdf',
              filename: 'doc.pdf',
              declaredMimeType: 'application/pdf',
              sizeBytes: VALID_PDF_BYTES.byteLength,
              bytes: VALID_PDF_BYTES,
            },
            {
              providerAttachmentId: 'fake-pdf',
              filename: 'spoof.pdf',
              declaredMimeType: 'application/pdf',
              sizeBytes: ELF_BYTES.byteLength,
              bytes: ELF_BYTES,
            },
          ],
        },
      ],
    },
    ACTOR,
  );

  const msgKey = makeMessageKey('acc-pdf', 'm-pdf');
  const realHandle = await provider.createAttachmentHandle(msgKey, 'real-pdf', ACTOR);
  const openedReal = await provider.openAttachmentForViewer(realHandle.token, ACTOR);

  assert.equal(openedReal.probe.canOpenInPdfViewer, true);
  assert.equal(openedReal.pdfViewerHandoff?.viewerKey, PDF_VIEWER_KEY);
  assert.equal(openedReal.pdfViewerHandoff?.mode, 'read-only');
  assert.equal(openedReal.pdfViewerHandoff?.handle, realHandle.token);
  assert.equal(openedReal.pdfViewerHandoff?.activeContent, false);
  assert.equal(openedReal.pdfViewerHandoff?.scripts, false);
  assert.equal(openedReal.pdfViewerHandoff?.embeddedFiles, false);
  assert.equal(openedReal.pdfViewerHandoff?.autoActions, false);

  const fakeHandle = await provider.createAttachmentHandle(msgKey, 'fake-pdf', ACTOR);
  const openedFake = await provider.openAttachmentForViewer(fakeHandle.token, ACTOR);
  assert.equal(openedFake.probe.mimeMismatch, true);
  assert.equal(openedFake.probe.dangerousExecutable, true);
  assert.equal(openedFake.pdfViewerHandoff, null);

  // Office handoff payload contains only selected text, opaque handle, and safe messageRef.
  const officePayload = await provider.buildOfficeHandoffForMessage(msgKey, ACTOR, {
    selectedText: 'Выдержка из письма',
    handleToken: realHandle.token,
  });
  assert.equal(officePayload.selectedText, 'Выдержка из письма');
  assert.equal(officePayload.attachmentHandle?.handle, realHandle.token);
  assert.equal(officePayload.messageRef.messageKey, msgKey);
  assert.ok(!JSON.stringify(officePayload).includes('vault://'));

  // Standalone probe helper check for HTML disguised as PDF.
  const disguisedHtml = probeAttachmentFormat(
    'evil.pdf',
    'application/pdf',
    Buffer.from('<!doctype html><script>alert(1)</script>'),
  );
  assert.equal(disguisedHtml.mimeMismatch, true);
  assert.equal(disguisedHtml.canOpenInPdfViewer, false);
});

test('explicit Save to Drive verifies source, scans, checks destination auth, stores separate receipt, and is idempotent', async () => {
  const { provider, driveSave } = createHarness();
  setupAccountAndMailbox(provider, 'acc-save');

  await provider.syncPage(
    {
      accountId: 'acc-save',
      mailboxId: 'inbox-main',
      expectedCursor: null,
      nextCursor: 'c1',
      messages: [
        {
          providerMessageId: 'm-1',
          providerThreadId: 't-1',
          providerFolderId: 'INBOX',
          subject: 'Отчёт',
          from: 'report@example.test',
          to: ['acc-save@example.test'],
          sentAt: '2026-12-23T12:00:00.000Z',
          attachments: [
            {
              providerAttachmentId: 'pdf-1',
              filename: 'report.pdf',
              declaredMimeType: 'application/pdf',
              sizeBytes: VALID_PDF_BYTES.byteLength,
              sha256: computeSha256Hex(VALID_PDF_BYTES),
              bytes: VALID_PDF_BYTES,
            },
            {
              providerAttachmentId: 'bad-sha',
              filename: 'tampered.pdf',
              declaredMimeType: 'application/pdf',
              sizeBytes: VALID_PDF_BYTES.byteLength,
              sha256: '0'.repeat(64),
              bytes: VALID_PDF_BYTES,
            },
            {
              providerAttachmentId: 'exe-1',
              filename: 'dropper.bin',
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

  const msgKey = makeMessageKey('acc-save', 'm-1');
  const handle = await provider.createAttachmentHandle(msgKey, 'pdf-1', ACTOR);

  const rcpt1 = await provider.saveAttachmentToDrive({
    operationId: 'op-save-1',
    handleToken: handle.token,
    actor: ACTOR,
    destinationFolderId: 'folder-drive-42',
  });
  assert.equal(rcpt1.status, 'committed');
  assert.ok(rcpt1.driveObjectId);
  assert.equal(driveSave.count(), 1);

  // Repeat with same operationId returns exact same receipt without duplicating Drive object.
  const rcptRepeat = await provider.saveAttachmentToDrive({
    operationId: 'op-save-1',
    handleToken: handle.token,
    actor: ACTOR,
    destinationFolderId: 'folder-drive-42',
  });
  assert.equal(rcptRepeat.receiptId, rcpt1.receiptId);
  assert.equal(rcptRepeat.driveObjectId, rcpt1.driveObjectId);
  assert.equal(driveSave.count(), 1);

  // Bad SHA-256 fails source verification and writes zero Drive objects.
  const badShaHandle = await provider.createAttachmentHandle(msgKey, 'bad-sha', ACTOR);
  const badShaRcpt = await provider.saveAttachmentToDrive({
    operationId: 'op-bad-sha',
    handleToken: badShaHandle.token,
    actor: ACTOR,
    destinationFolderId: 'folder-drive-42',
  });
  assert.equal(badShaRcpt.status, 'aborted');
  assert.equal(badShaRcpt.errorCode, 'source_verification_failed');
  assert.equal(driveSave.count(), 1);

  // Executable fails source verification and writes zero Drive objects.
  const exeHandle = await provider.createAttachmentHandle(msgKey, 'exe-1', ACTOR);
  const exeRcpt = await provider.saveAttachmentToDrive({
    operationId: 'op-exe',
    handleToken: exeHandle.token,
    actor: ACTOR,
    destinationFolderId: 'folder-drive-42',
  });
  assert.equal(exeRcpt.status, 'aborted');
  assert.equal(exeRcpt.errorCode, 'source_verification_failed');
  assert.equal(driveSave.count(), 1);

  // Delete mail message: unconsumed handle revoked, saved Drive copy & receipt survive intact.
  assert.equal(provider.deleteMessage(msgKey), true);
  await assert.rejects(
    () => provider.buildOfficeHandoffForMessage(msgKey, ACTOR, { handleToken: handle.token }),
    (err: unknown) => err instanceof MailProviderError && err.code === 'handle_revoked',
  );
  const statusAfterDelete = await provider.verifySavedCopyStatus(rcpt1.receiptId);
  assert.equal(statusAfterDelete?.driveObjectExists, true);
  assert.equal(statusAfterDelete?.mailMessageDeleted, true);
  assert.equal(statusAfterDelete?.receipt.status, 'committed');
});

test('destination revocation before or during scan and infected scan abort without creating Drive object', async () => {
  let allowDestination = true;
  let onScan: (() => void) | null = null;
  let scanStatus: 'clean' | 'infected' = 'clean';

  const { provider, driveSave } = createHarness({
    auth: {
      canSaveToDrive: () => allowDestination,
    },
    scanner: {
      scan: async () => {
        if (onScan) {
          onScan();
        }
        return { status: scanStatus, reason: scanStatus === 'infected' ? 'eicar-detected' : undefined };
      },
    },
  });

  setupAccountAndMailbox(provider, 'acc-rev');
  await provider.syncPage(
    {
      accountId: 'acc-rev',
      mailboxId: 'inbox-main',
      expectedCursor: null,
      nextCursor: 'c1',
      messages: [
        {
          providerMessageId: 'm-rev',
          providerThreadId: 't-rev',
          providerFolderId: 'INBOX',
          subject: 'Проверка прав',
          from: 'sec@example.test',
          to: ['acc-rev@example.test'],
          sentAt: '2026-12-23T12:10:00.000Z',
          attachments: [
            {
              providerAttachmentId: 'pdf-rev',
              filename: 'policy.pdf',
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

  const msgKey = makeMessageKey('acc-rev', 'm-rev');
  const handle = await provider.createAttachmentHandle(msgKey, 'pdf-rev', ACTOR);

  // 1. Destination revoked BEFORE transfer.
  allowDestination = false;
  const deniedBefore = await provider.saveAttachmentToDrive({
    operationId: 'op-dest-denied-before',
    handleToken: handle.token,
    actor: ACTOR,
    destinationFolderId: 'folder-secret',
  });
  assert.equal(deniedBefore.status, 'aborted');
  assert.equal(deniedBefore.errorCode, 'destination_revoked');
  assert.equal(driveSave.count(), 0);

  // 2. Destination revoked MID-TRANSFER (during scan).
  allowDestination = true;
  onScan = () => {
    allowDestination = false;
  };
  const deniedDuring = await provider.saveAttachmentToDrive({
    operationId: 'op-dest-denied-during',
    handleToken: handle.token,
    actor: ACTOR,
    destinationFolderId: 'folder-secret',
  });
  assert.equal(deniedDuring.status, 'aborted');
  assert.equal(deniedDuring.errorCode, 'destination_revoked');
  assert.equal(driveSave.count(), 0);

  // 3. Infected scan rejects save.
  allowDestination = true;
  onScan = null;
  scanStatus = 'infected';
  const infected = await provider.saveAttachmentToDrive({
    operationId: 'op-infected',
    handleToken: handle.token,
    actor: ACTOR,
    destinationFolderId: 'folder-secret',
  });
  assert.equal(infected.status, 'aborted');
  assert.equal(infected.errorCode, 'scan_rejected');
  assert.equal(driveSave.count(), 0);
});

test('disconnecting mail account mid-transfer destroys handle, aborts in-flight save, and keeps previously confirmed Drive copy', async () => {
  let disconnectDuringScan = false;
  let providerRef: ReadOnlyMailProvider | null = null;

  const { provider, driveSave } = createHarness({
    scanner: {
      scan: async () => {
        if (disconnectDuringScan && providerRef) {
          providerRef.disconnectAccount('acc-disc');
        }
        return { status: 'clean' };
      },
    },
  });
  providerRef = provider;

  setupAccountAndMailbox(provider, 'acc-disc');
  setupAccountAndMailbox(provider, 'acc-other');

  await provider.syncPage(
    {
      accountId: 'acc-disc',
      mailboxId: 'inbox-main',
      expectedCursor: null,
      nextCursor: 'c1',
      messages: [
        {
          providerMessageId: 'm-disc',
          providerThreadId: 't-disc',
          providerFolderId: 'INBOX',
          subject: 'Документы',
          from: 'docs@example.test',
          to: ['acc-disc@example.test'],
          sentAt: '2026-12-23T12:20:00.000Z',
          attachments: [
            {
              providerAttachmentId: 'pdf-ok',
              filename: 'already-saved.pdf',
              declaredMimeType: 'application/pdf',
              sizeBytes: VALID_PDF_BYTES.byteLength,
              bytes: VALID_PDF_BYTES,
            },
            {
              providerAttachmentId: 'pdf-inflight',
              filename: 'inflight.pdf',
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

  const msgKey = makeMessageKey('acc-disc', 'm-disc');

  // First copy commits cleanly BEFORE disconnect.
  const handleOk = await provider.createAttachmentHandle(msgKey, 'pdf-ok', ACTOR);
  const committedRcpt = await provider.saveAttachmentToDrive({
    operationId: 'op-committed-before-disconnect',
    handleToken: handleOk.token,
    actor: ACTOR,
    destinationFolderId: 'folder-safe',
  });
  assert.equal(committedRcpt.status, 'committed');
  assert.equal(driveSave.count(), 1);

  // Second copy starts; account disconnects DURING scan.
  const handleInflight = await provider.createAttachmentHandle(msgKey, 'pdf-inflight', ACTOR);
  disconnectDuringScan = true;
  const abortedRcpt = await provider.saveAttachmentToDrive({
    operationId: 'op-inflight-during-disconnect',
    handleToken: handleInflight.token,
    actor: ACTOR,
    destinationFolderId: 'folder-safe',
  });

  assert.equal(abortedRcpt.status, 'aborted');
  assert.equal(abortedRcpt.errorCode, 'account_revoked');
  assert.equal(abortedRcpt.driveObjectId, null);
  assert.equal(driveSave.count(), 1);

  // Both handles for disconnected account are destroyed/revoked.
  assert.ok(provider.getHandle(handleOk.token)?.revokedAt !== null);
  assert.ok(provider.getHandle(handleInflight.token)?.revokedAt !== null);

  // Previously confirmed Drive copy and receipt remain intact and readable.
  const status = await provider.verifySavedCopyStatus(committedRcpt.receiptId);
  assert.equal(status?.driveObjectExists, true);
  assert.equal(status?.receipt.status, 'committed');
  assert.equal(status?.mailAccountActive, false);

  // Disconnected account rejects new handles and syncs.
  await assert.rejects(
    () => provider.createAttachmentHandle(msgKey, 'pdf-ok', ACTOR),
    (err: unknown) => err instanceof MailProviderError && err.code === 'account_revoked',
  );

  // Other account stays active.
  assert.equal(provider.getAccount('acc-other')?.status, 'active');

  // Full rollback revokes mail integration without touching saved Drive copy or receipt.
  provider.revokeMailIntegration();
  const statusAfterRollback = await provider.verifySavedCopyStatus(committedRcpt.receiptId);
  assert.equal(statusAfterRollback?.driveObjectExists, true);
  assert.equal(statusAfterRollback?.receipt.status, 'committed');
  assert.equal(driveSave.count(), 1);
});

test('expired handle and oversize attachment are rejected without Drive side effects', async () => {
  let currentTime = new Date('2026-12-23T12:00:00.000Z');
  const { provider, driveSave } = createHarness({
    maxAttachmentBytes: 16,
    now: () => currentTime,
  });
  setupAccountAndMailbox(provider, 'acc-lim');

  await provider.syncPage(
    {
      accountId: 'acc-lim',
      mailboxId: 'inbox-main',
      expectedCursor: null,
      nextCursor: 'c1',
      messages: [
        {
          providerMessageId: 'm-lim',
          providerThreadId: 't-lim',
          providerFolderId: 'INBOX',
          subject: 'Лимиты',
          from: 'lim@example.test',
          to: ['acc-lim@example.test'],
          sentAt: '2026-12-23T12:00:00.000Z',
          attachments: [
            {
              providerAttachmentId: 'big-pdf',
              filename: 'big.pdf',
              declaredMimeType: 'application/pdf',
              sizeBytes: VALID_PDF_BYTES.byteLength,
              bytes: VALID_PDF_BYTES,
            },
            {
              providerAttachmentId: 'small-png',
              filename: 'small.png',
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

  const msgKey = makeMessageKey('acc-lim', 'm-lim');

  // Oversize rejected up front.
  const bigHandle = await provider.createAttachmentHandle(msgKey, 'big-pdf', ACTOR);
  const bigRcpt = await provider.saveAttachmentToDrive({
    operationId: 'op-big',
    handleToken: bigHandle.token,
    actor: ACTOR,
    destinationFolderId: 'folder-lim',
  });
  assert.equal(bigRcpt.status, 'aborted');
  assert.equal(bigRcpt.errorCode, 'oversize_attachment');
  assert.equal(driveSave.count(), 0);

  // Expired handle rejected.
  const shortHandle = await provider.createAttachmentHandle(msgKey, 'small-png', ACTOR, 30);
  currentTime = new Date('2026-12-23T12:01:00.000Z');
  await assert.rejects(
    () =>
      provider.saveAttachmentToDrive({
        operationId: 'op-expired',
        handleToken: shortHandle.token,
        actor: ACTOR,
        destinationFolderId: 'folder-lim',
      }),
    (err: unknown) => err instanceof MailProviderError && err.code === 'handle_expired',
  );
  assert.equal(driveSave.count(), 0);
});

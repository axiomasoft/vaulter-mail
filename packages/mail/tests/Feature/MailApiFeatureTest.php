<?php

declare(strict_types=1);

use Illuminate\Support\Facades\Artisan;
use Vaulter\Drive\Contracts\DriveHandle;
use Vaulter\Drive\Testing\Drive\DriveTestHelpers;
use Vaulter\Mail\Contracts\MailAuthorizationPort;
use Vaulter\Mail\Contracts\MailScannerPort;
use Vaulter\Mail\Data\MailActor;
use Vaulter\Mail\Data\ScanVerdict;
use Vaulter\Mail\Integrations\DefaultMailAuthorization;
use Vaulter\Testing\Fixtures\TestUser;

function makeDriveAndUsers(): array
{
    $drive = DriveTestHelpers::drive();
    $owner = DriveTestHelpers::actor($drive, 101);
    $other = new TestUser;
    $other->forceFill(['id' => 202]);
    $other->exists = true;

    return [$drive, $owner, $other];
}

it('manages mail accounts without leaking secret_ref, syncs pages with FTS search, saves attachments into real Vaulter Drive, and survives disconnect', function (): void {
    /** @var DriveHandle $drive */
    [$drive, $owner, $other] = makeDriveAndUsers();
    $root = $drive->asSystem('test')->root();

    // 1. Register mail account (never exposes secret_ref in response).
    $createRes = $this->actingAs($owner)
        ->withHeader('X-Workspace-Id', 'ws-alpha')
        ->postJson('/api/vaulter-mail/v1/accounts', [
            'provider_key' => 'imap',
            'address' => 'alice@example.test',
            'display_name' => 'Alice',
            'secret_ref' => 'vault://secrets/mail/alice-token',
            'mailbox' => ['external_id' => 'INBOX-MAIN', 'email' => 'alice@example.test'],
        ]);

    $createRes->assertStatus(201)
        ->assertHeader('Cache-Control', 'no-store, private')
        ->assertHeader('X-Vaulter-Api-Version', '1');
    expect($createRes->json('data.secret_ref'))->toBeNull()
        ->and($createRes->getContent())->not->toContain('vault://secrets');

    $accountId = (string) $createRes->json('data.id');

    // 2. Sync page with PDF + PNG (declared as octet-stream) + EICAR payload.
    $pdfBytes = "%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n";
    $pngBytes = "\x89PNG\r\n\x1a\n\x00\x00\x00\x0d";
    $eicarBytes = 'X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

    $syncPayload = [
        'mailbox_external_id' => 'INBOX-MAIN',
        'expected_cursor' => null,
        'next_cursor' => 'cur-1',
        'folders' => [
            ['external_id' => 'INBOX', 'name' => 'Inbox', 'role' => 'inbox', 'unread_count' => 1],
        ],
        'messages' => [
            [
                'external_id' => 'ext-msg-1',
                'thread_external_id' => 'ext-thr-1',
                'folder_external_id' => 'INBOX',
                'subject' => 'Quarterly Audit Contract',
                'from' => 'auditor@partner.test',
                'to' => ['alice@example.test'],
                'sent_at' => '2026-12-23T10:00:00+00:00',
                'html_body' => '<p>Review &amp; approve</p><img src="https://tracker.test/px.gif"><script>alert(1)</script>',
                'is_read' => false,
                'attachments' => [
                    [
                        'external_id' => 'att-pdf',
                        'filename' => 'audit-contract.pdf',
                        'declared_mime' => 'application/pdf',
                        'content_base64' => base64_encode($pdfBytes),
                    ],
                    [
                        'external_id' => 'att-png',
                        'filename' => 'logo.png',
                        'declared_mime' => 'application/octet-stream',
                        'content_base64' => base64_encode($pngBytes),
                    ],
                    [
                        'external_id' => 'att-eicar',
                        'filename' => 'eicar.txt',
                        'declared_mime' => 'text/plain',
                        'content_base64' => base64_encode($eicarBytes),
                    ],
                ],
            ],
        ],
    ];

    $syncRes = $this->actingAs($owner)
        ->withHeader('X-Workspace-Id', 'ws-alpha')
        ->postJson("/api/vaulter-mail/v1/accounts/{$accountId}/sync", $syncPayload);

    $syncRes->assertStatus(200)
        ->assertJsonPath('data.added_messages', 1)
        ->assertJsonPath('data.added_attachments', 3)
        ->assertJsonPath('data.cursor_token', 'cur-1');

    // Stale expected_cursor=null is rejected with 409 RFC 9457 problem+json.
    $staleSync = $this->actingAs($owner)
        ->withHeader('X-Workspace-Id', 'ws-alpha')
        ->postJson("/api/vaulter-mail/v1/accounts/{$accountId}/sync", $syncPayload);

    $staleSync->assertStatus(409)
        ->assertHeader('Content-Type', 'application/problem+json')
        ->assertJsonPath('code', 'cursor_mismatch');

    // 3. List folders, threads, and search messages via query `q`.
    $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->getJson("/api/vaulter-mail/v1/accounts/{$accountId}/folders")
        ->assertStatus(200)
        ->assertJsonCount(1, 'data');

    $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->getJson("/api/vaulter-mail/v1/accounts/{$accountId}/threads")
        ->assertStatus(200)
        ->assertJsonCount(1, 'data');

    $msgList = $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->getJson("/api/vaulter-mail/v1/accounts/{$accountId}/messages?q=Quarterly&unread=true");
    $msgList->assertStatus(200)
        ->assertJsonPath('meta.total', 1);

    $messageId = (string) $msgList->json('data.0.id');
    $msgShow = $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->getJson("/api/vaulter-mail/v1/accounts/{$accountId}/messages/{$messageId}");
    $msgShow->assertStatus(200);
    expect((string) $msgShow->json('data.sanitized_html'))->not->toContain('<script')
        ->and((string) $msgShow->json('data.sanitized_html'))->not->toContain('tracker.test');

    // Unauthorized other user cannot read account messages.
    $this->actingAs($other)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->getJson("/api/vaulter-mail/v1/accounts/{$accountId}/messages")
        ->assertStatus(403)
        ->assertHeader('Content-Type', 'application/problem+json');

    /** @var list<array<string, mixed>> $attachments */
    $attachments = $msgShow->json('data.attachments');
    $pdfAttId = (string) collect($attachments)->firstWhere('external_id', 'att-pdf')['id'];
    $pngAttId = (string) collect($attachments)->firstWhere('external_id', 'att-png')['id'];
    $eicarAttId = (string) collect($attachments)->firstWhere('external_id', 'att-eicar')['id'];

    // 4. Mint actor-bound handle (invalid TTL rejected).
    $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->postJson("/api/vaulter-mail/v1/accounts/{$accountId}/attachments/{$pdfAttId}/handles", ['ttl_seconds' => 999999])
        ->assertStatus(422)
        ->assertJsonPath('code', 'invalid_ttl');

    $pdfHandleRes = $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->postJson("/api/vaulter-mail/v1/accounts/{$accountId}/attachments/{$pdfAttId}/handles", ['ttl_seconds' => 300]);
    $pdfHandleRes->assertStatus(201);
    $pdfHandleId = (string) $pdfHandleRes->json('data.id');

    // Other actor cannot steal and save using owner's handle.
    $this->actingAs($other)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->postJson('/api/vaulter-mail/v1/attachments/save-to-drive', [
            'operation_id' => 'op-stolen',
            'handle_id' => $pdfHandleId,
            'drive_id' => (string) $drive->snapshot()->id,
            'target_folder_id' => $root->id,
        ])
        ->assertStatus(403);

    // 5. Save PDF to REAL Vaulter Drive!
    $saveRes = $this->actingAs($owner)
        ->withHeader('X-Workspace-Id', 'ws-alpha')
        ->withHeader('Idempotency-Key', 'op-save-pdf-1')
        ->postJson('/api/vaulter-mail/v1/attachments/save-to-drive', [
            'handle_id' => $pdfHandleId,
            'drive_id' => (string) $drive->snapshot()->id,
            'target_folder_id' => $root->id,
            'target_filename' => 'saved-audit.pdf',
        ]);
    $saveRes->assertStatus(201)
        ->assertJsonPath('data.status', 'committed')
        ->assertJsonPath('data.verified_mime', 'application/pdf')
        ->assertJsonPath('data.target_filename', 'saved-audit.pdf');
    $savedNodeId = (string) $saveRes->json('data.target_node_id');
    expect($savedNodeId)->not->toBeEmpty();

    // Idempotent replay with identical payload returns exact same receipt.
    $replayRes = $this->actingAs($owner)
        ->withHeader('X-Workspace-Id', 'ws-alpha')
        ->withHeader('Idempotency-Key', 'op-save-pdf-1')
        ->postJson('/api/vaulter-mail/v1/attachments/save-to-drive', [
            'handle_id' => $pdfHandleId,
            'drive_id' => (string) $drive->snapshot()->id,
            'target_folder_id' => $root->id,
            'target_filename' => 'saved-audit.pdf',
        ]);
    $replayRes->assertStatus(201)
        ->assertJsonPath('data.id', $saveRes->json('data.id'));

    // Reusing same operation_id with different target_filename returns 409 idempotency_payload_mismatch!
    $mismatchRes = $this->actingAs($owner)
        ->withHeader('X-Workspace-Id', 'ws-alpha')
        ->withHeader('Idempotency-Key', 'op-save-pdf-1')
        ->postJson('/api/vaulter-mail/v1/attachments/save-to-drive', [
            'handle_id' => $pdfHandleId,
            'drive_id' => (string) $drive->snapshot()->id,
            'target_folder_id' => $root->id,
            'target_filename' => 'different-name.pdf',
        ]);
    $mismatchRes->assertStatus(409)
        ->assertJsonPath('code', 'idempotency_payload_mismatch');

    // Dangerous target filename & EICAR attachment are aborted cleanly without creating Drive files.
    $badNameRes = $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->postJson('/api/vaulter-mail/v1/attachments/save-to-drive', [
            'operation_id' => 'op-bad-name',
            'handle_id' => $pdfHandleId,
            'drive_id' => (string) $drive->snapshot()->id,
            'target_folder_id' => $root->id,
            'target_filename' => '../evil.exe',
        ]);
    $badNameRes->assertStatus(200)
        ->assertJsonPath('data.status', 'aborted')
        ->assertJsonPath('data.error_code', 'invalid_filename');

    $eicarHandleId = (string) $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->postJson("/api/vaulter-mail/v1/accounts/{$accountId}/attachments/{$eicarAttId}/handles")
        ->json('data.id');
    $eicarRes = $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->postJson('/api/vaulter-mail/v1/attachments/save-to-drive', [
            'operation_id' => 'op-eicar',
            'handle_id' => $eicarHandleId,
            'drive_id' => (string) $drive->snapshot()->id,
            'target_folder_id' => $root->id,
        ]);
    $eicarRes->assertStatus(200)
        ->assertJsonPath('data.status', 'aborted')
        ->assertJsonPath('data.error_code', 'scan_rejected');

    // PNG declared as application/octet-stream saves with verified MIME image/png!
    $pngHandleId = (string) $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->postJson("/api/vaulter-mail/v1/accounts/{$accountId}/attachments/{$pngAttId}/handles")
        ->json('data.id');
    $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->postJson('/api/vaulter-mail/v1/attachments/save-to-drive', [
            'operation_id' => 'op-png-mime',
            'handle_id' => $pngHandleId,
            'drive_id' => (string) $drive->snapshot()->id,
            'target_folder_id' => $root->id,
        ])
        ->assertStatus(201)
        ->assertJsonPath('data.verified_mime', 'image/png');

    // 6. Disconnect account: bumps epoch to 2, revokes handles, scrubs mail content, preserves Drive file & receipt!
    $discRes = $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->deleteJson("/api/vaulter-mail/v1/accounts/{$accountId}");
    $discRes->assertStatus(200)
        ->assertJsonPath('data.status', 'revoked')
        ->assertJsonPath('data.epoch', 2);

    // Receipt & independent Drive file STILL exist after disconnect!
    $receiptRes = $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-alpha')
        ->getJson('/api/vaulter-mail/v1/receipts/op-save-pdf-1');
    $receiptRes->assertStatus(200)
        ->assertJsonPath('data.receipt.status', 'committed')
        ->assertJsonPath('data.drive_object_exists', true);

    // Other workspace cannot access receipt.
    $this->actingAs($owner)->withHeader('X-Workspace-Id', 'ws-other')
        ->getJson('/api/vaulter-mail/v1/receipts/op-save-pdf-1')
        ->assertStatus(404);

    // Console command sweeps revoked handles cleanly.
    expect(Artisan::call('vaulter:mail:sweep-handles'))->toBe(0);
});

it('enforces post-scan ACL re-check and 413 payload_too_large body limit', function (): void {
    [$drive, $owner] = makeDriveAndUsers();
    $root = $drive->asSystem('test')->root();

    // Enforce 413 payload_too_large on oversized request body.
    config()->set('vaulter-mail.max_request_bytes', 1024);
    $this->actingAs($owner)
        ->postJson('/api/vaulter-mail/v1/accounts', [
            'provider_key' => 'imap',
            'address' => 'a@example.test',
            'display_name' => str_repeat('x', 2000),
            'secret_ref' => 'vault://ref',
        ])
        ->assertStatus(413)
        ->assertHeader('Content-Type', 'application/problem+json')
        ->assertJsonPath('code', 'payload_too_large');

    config()->set('vaulter-mail.max_request_bytes', 2 * 1024 * 1024);
    app()->forgetScopedInstances();
    $accountId = (string) $this->actingAs($owner)
        ->postJson('/api/vaulter-mail/v1/accounts', [
            'provider_key' => 'imap',
            'address' => 'a@example.test',
            'display_name' => 'A',
            'secret_ref' => 'vault://ref',
        ])->json('data.id');

    $pdfBytes = "%PDF-1.7\n%%EOF\n";
    $this->actingAs($owner)->postJson("/api/vaulter-mail/v1/accounts/{$accountId}/sync", [
        'expected_cursor' => null,
        'next_cursor' => 'c1',
        'messages' => [[
            'external_id' => 'm1',
            'thread_external_id' => 't1',
            'folder_external_id' => 'INBOX',
            'subject' => 'Post-scan ACL test',
            'from' => 'x@example.test',
            'to' => ['a@example.test'],
            'attachments' => [[
                'external_id' => 'a1',
                'filename' => 'doc.pdf',
                'declared_mime' => 'application/pdf',
                'content_base64' => base64_encode($pdfBytes),
            ]],
        ]],
    ])->assertStatus(200);

    $attId = (string) $this->actingAs($owner)
        ->getJson("/api/vaulter-mail/v1/accounts/{$accountId}/messages")
        ->json('data.0.attachments.0.id');
    $handleId = (string) $this->actingAs($owner)
        ->postJson("/api/vaulter-mail/v1/accounts/{$accountId}/attachments/{$attId}/handles")
        ->json('data.id');

    // Simulate destination Drive permission revoked mid-scan!
    $state = (object) ['allowDrive' => true];
    $defaultAuth = app(DefaultMailAuthorization::class);

    app()->bind(MailAuthorizationPort::class, static fn (): MailAuthorizationPort => new class($defaultAuth, $state) implements MailAuthorizationPort
    {
        public function __construct(
            private readonly DefaultMailAuthorization $inner,
            private readonly object $state,
        ) {}

        public function canReadMail(MailActor $actor, string $accountId): bool
        {
            return $this->inner->canReadMail($actor, $accountId);
        }

        public function canSaveToDrive(MailActor $actor, string $driveId, ?string $targetFolderId): bool
        {
            return ($this->state->allowDrive ?? false) === true && $this->inner->canSaveToDrive($actor, $driveId, $targetFolderId);
        }
    });

    app()->bind(MailScannerPort::class, static fn (): MailScannerPort => new class($state) implements MailScannerPort
    {
        public function __construct(private readonly object $state) {}

        public function scan(string $bytes, string $filename, string $mimeType, string $sha256, string $operationId): ScanVerdict
        {
            $this->state->allowDrive = false;

            return ScanVerdict::clean();
        }
    });
    app()->forgetScopedInstances();

    $this->actingAs($owner)
        ->postJson('/api/vaulter-mail/v1/attachments/save-to-drive', [
            'operation_id' => 'op-revoked-midscan',
            'handle_id' => $handleId,
            'drive_id' => (string) $drive->snapshot()->id,
            'target_folder_id' => $root->id,
        ])
        ->assertStatus(200)
        ->assertJsonPath('data.status', 'aborted')
        ->assertJsonPath('data.error_code', 'destination_revoked')
        ->assertJsonPath('data.target_node_id', null);
});

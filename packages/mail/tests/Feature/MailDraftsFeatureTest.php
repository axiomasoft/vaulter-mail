<?php

declare(strict_types=1);

use Vaulter\Mail\Contracts\MailTransportPort;
use Vaulter\Mail\Data\TransportSendResult;
use Vaulter\Testing\Fixtures\TestUser;

it('disables compose and draft endpoints by default unless vaulter-mail.compose_enabled is true', function (): void {
    $user = new TestUser;
    $user->forceFill(['id' => 301]);
    $user->exists = true;

    $this->actingAs($user)
        ->getJson('/api/vaulter-mail/v1/drafts')
        ->assertStatus(403)
        ->assertHeader('Content-Type', 'application/problem+json')
        ->assertJsonPath('code', 'compose_disabled');
});

it('supports opt-in drafts with If-Match concurrency, explicit recipient confirmation, idempotent send, and unknown_outcome safety', function (): void {
    config()->set('vaulter-mail.compose_enabled', true);

    $user = new TestUser;
    $user->forceFill(['id' => 302]);
    $user->exists = true;

    $accountId = (string) $this->actingAs($user)
        ->postJson('/api/vaulter-mail/v1/accounts', [
            'provider_key' => 'smtp',
            'address' => 'sender@example.test',
            'display_name' => 'Sender',
            'secret_ref' => 'vault://smtp/sender',
        ])
        ->json('data.id');

    $transportState = (object) ['calls' => 0, 'mode' => 'sent'];
    app()->bind(MailTransportPort::class, static fn (): MailTransportPort => new class($transportState) implements MailTransportPort
    {
        public function __construct(private readonly object $state) {}

        public function fetchSyncPage(string $providerKey, string $secretRef, string $mailboxExternalId, ?string $cursorToken, int $maxPageSize): array
        {
            return [];
        }

        public function send(string $providerKey, string $secretRef, string $fromAddress, array $to, array $cc, array $bcc, string $subject, string $textBody, array $attachments, string $idempotencyKey): TransportSendResult
        {
            $this->state->calls++;
            if ($this->state->mode === 'throw') {
                throw new RuntimeException('SMTP connection dropped after DATA');
            }

            return TransportSendResult::sent('smtp-msg-'.$this->state->calls);
        }
    });

    // Create draft.
    $draftRes = $this->actingAs($user)
        ->postJson('/api/vaulter-mail/v1/drafts', [
            'account_id' => $accountId,
            'mode' => 'compose',
            'to' => ['bob@example.test'],
            'cc' => ['carol@example.test'],
            'subject' => 'Initial Subject',
            'text_body' => 'Hello',
        ]);
    $draftRes->assertStatus(201);
    $draftId = (string) $draftRes->json('data.id');
    $etag1 = (string) $draftRes->json('data.etag');

    // Update requires If-Match (428 when missing, 412 when stale, 200 when matching).
    $this->actingAs($user)
        ->patchJson("/api/vaulter-mail/v1/drafts/{$draftId}", ['subject' => 'Updated'])
        ->assertStatus(428)
        ->assertJsonPath('code', 'precondition_required');

    $this->actingAs($user)
        ->withHeader('If-Match', '"draft.wrong.99"')
        ->patchJson("/api/vaulter-mail/v1/drafts/{$draftId}", ['subject' => 'Updated'])
        ->assertStatus(412)
        ->assertJsonPath('code', 'precondition_failed');

    $this->actingAs($user)
        ->withHeader('If-Match', $etag1)
        ->patchJson("/api/vaulter-mail/v1/drafts/{$draftId}", ['subject' => 'Updated Subject'])
        ->assertStatus(200)
        ->assertJsonPath('data.version', 2)
        ->assertJsonPath('data.subject', 'Updated Subject');

    // Send requires explicit confirmed_recipients matching exact to+cc+bcc.
    $this->actingAs($user)
        ->withHeader('Idempotency-Key', 'send-key-1')
        ->postJson("/api/vaulter-mail/v1/drafts/{$draftId}/send", [
            'confirmed_recipients' => ['bob@example.test'], // missing carol@example.test!
        ])
        ->assertStatus(422)
        ->assertJsonPath('code', 'recipients_not_confirmed');

    // Confirmed send succeeds cleanly.
    $sentRes = $this->actingAs($user)
        ->withHeader('Idempotency-Key', 'send-key-1')
        ->postJson("/api/vaulter-mail/v1/drafts/{$draftId}/send", [
            'confirmed_recipients' => ['carol@example.test', 'bob@example.test'],
        ]);
    $sentRes->assertStatus(200)
        ->assertJsonPath('data.state', 'sent')
        ->assertJsonPath('data.provider_message_id', 'smtp-msg-1');
    expect($transportState->calls)->toBe(1);

    // Replay with same Idempotency-Key never sends twice.
    $this->actingAs($user)
        ->withHeader('Idempotency-Key', 'send-key-1')
        ->postJson("/api/vaulter-mail/v1/drafts/{$draftId}/send", [
            'confirmed_recipients' => ['bob@example.test', 'carol@example.test'],
        ])
        ->assertStatus(200)
        ->assertJsonPath('data.provider_message_id', 'smtp-msg-1');
    expect($transportState->calls)->toBe(1);

    // Ambiguous transport error records unknown_outcome and replay does NOT blindly resend!
    $draft2Id = (string) $this->actingAs($user)
        ->postJson('/api/vaulter-mail/v1/drafts', [
            'account_id' => $accountId,
            'to' => ['dave@example.test'],
            'subject' => 'Timeout test',
            'text_body' => 'Body',
        ])
        ->json('data.id');

    $transportState->mode = 'throw';
    $this->actingAs($user)
        ->withHeader('Idempotency-Key', 'send-key-ambiguous')
        ->postJson("/api/vaulter-mail/v1/drafts/{$draft2Id}/send", [
            'confirmed_recipients' => ['dave@example.test'],
        ])
        ->assertStatus(200)
        ->assertJsonPath('data.state', 'unknown_outcome');
    expect($transportState->calls)->toBe(2);

    // Replaying same key returns unknown_outcome WITHOUT calling transport again!
    $this->actingAs($user)
        ->withHeader('Idempotency-Key', 'send-key-ambiguous')
        ->postJson("/api/vaulter-mail/v1/drafts/{$draft2Id}/send", [
            'confirmed_recipients' => ['dave@example.test'],
        ])
        ->assertStatus(200)
        ->assertJsonPath('data.state', 'unknown_outcome');
    expect($transportState->calls)->toBe(2);
});

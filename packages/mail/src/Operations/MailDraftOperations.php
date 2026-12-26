<?php

declare(strict_types=1);

namespace Vaulter\Mail\Operations;

use Carbon\CarbonImmutable;
use Illuminate\Database\Connection;
use Illuminate\Support\Str;
use Packman\Attributes\Api;
use RuntimeException;
use stdClass;
use Throwable;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Mail\Configuration\MailOptions;
use Vaulter\Mail\Contracts\MailAuthorizationPort;
use Vaulter\Mail\Contracts\MailTransportPort;
use Vaulter\Mail\Data\MailActor;
use Vaulter\Mail\Data\TransportSendResult;
use Vaulter\Mail\Exceptions\MailProblemException;
use Vaulter\Schema\SchemaHelpers;

/**
 * Opt-in compose / reply / forward drafts and recipient-confirmed idempotent send outbox.
 * Strictly disabled unless `config('vaulter-mail.compose_enabled') === true`.
 */
#[Api(since: '1.0')]
final readonly class MailDraftOperations
{
    public function __construct(
        private VaulterDatabase $db,
        private SchemaHelpers $schema,
        private MailOptions $options,
        private MailAuthorizationPort $authorization,
        private MailTransportPort $transport,
    ) {}

    /** @return list<array<string, mixed>> */
    public function listDrafts(MailActor $actor): array
    {
        $this->assertComposeEnabled();

        $rows = $this->db->connection()
            ->table($this->schema->table('mail_drafts'))
            ->where('tenant_id', $actor->tenantId)
            ->where('workspace_id', $actor->workspaceId)
            ->where('principal_type', $actor->principalType)
            ->where('principal_id', $actor->principalId)
            ->where('status', '!=', 'discarded')
            ->orderByDesc('updated_at')
            ->get();

        $out = [];
        foreach ($rows as $row) {
            $out[] = $this->formatDraft($row);
        }

        return $out;
    }

    /**
     * @param  array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function createDraft(MailActor $actor, array $input): array
    {
        $this->assertComposeEnabled();

        $accountId = is_string($input['account_id'] ?? null) && trim($input['account_id']) !== ''
            ? trim($input['account_id'])
            : throw new MailProblemException('invalid_payload', 422, 'Field "account_id" is required.');

        $this->requireActiveAuthorizedAccount($actor, $accountId);

        $mode = is_string($input['mode'] ?? null) && in_array($input['mode'], ['compose', 'reply', 'forward'], true)
            ? $input['mode']
            : 'compose';
        $replyMessageId = is_string($input['in_reply_to_message_id'] ?? null) && $input['in_reply_to_message_id'] !== ''
            ? $input['in_reply_to_message_id']
            : null;
        $to = $this->emailList($input['to'] ?? []);
        $cc = $this->emailList($input['cc'] ?? []);
        $bcc = $this->emailList($input['bcc'] ?? []);
        $subject = is_string($input['subject'] ?? null) ? mb_substr($input['subject'], 0, 998) : '';
        $textBody = is_string($input['text_body'] ?? null) ? $input['text_body'] : '';
        $driveNodes = $this->stringList($input['drive_attachment_node_ids'] ?? []);

        return $this->db->transaction(function (Connection $conn) use ($actor, $accountId, $mode, $replyMessageId, $to, $cc, $bcc, $subject, $textBody, $driveNodes): array {
            $id = (string) Str::uuid7();
            $now = CarbonImmutable::now()->toIso8601String();
            $table = $this->schema->table('mail_drafts');

            $conn->table($table)->insert([
                'id' => $id,
                'tenant_id' => $actor->tenantId,
                'workspace_id' => $actor->workspaceId,
                'account_id' => $accountId,
                'principal_type' => $actor->principalType,
                'principal_id' => $actor->principalId,
                'in_reply_to_message_id' => $replyMessageId,
                'mode' => $mode,
                'to_json' => json_encode($to, JSON_THROW_ON_ERROR),
                'cc_json' => json_encode($cc, JSON_THROW_ON_ERROR),
                'bcc_json' => json_encode($bcc, JSON_THROW_ON_ERROR),
                'subject' => $subject,
                'text_body' => $textBody,
                'drive_attachment_node_ids_json' => json_encode($driveNodes, JSON_THROW_ON_ERROR),
                'status' => 'draft',
                'version' => 1,
                'created_at' => $now,
                'updated_at' => $now,
            ]);

            $row = $conn->table($table)->where('id', $id)->first();
            if (!$row instanceof stdClass) {
                throw new RuntimeException('Failed to read persisted mail draft.');
            }

            return $this->formatDraft($row);
        });
    }

    /**
     * @param  array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function updateDraft(MailActor $actor, string $draftId, ?string $ifMatch, array $input): array
    {
        $this->assertComposeEnabled();

        if ($ifMatch === null || trim($ifMatch) === '') {
            throw new MailProblemException('precondition_required', 428, 'If-Match header is required to update a draft.');
        }

        return $this->db->transaction(function (Connection $conn) use ($actor, $draftId, $ifMatch, $input): array {
            $table = $this->schema->table('mail_drafts');
            $row = $conn->table($table)
                ->where('id', $draftId)
                ->where('tenant_id', $actor->tenantId)
                ->where('workspace_id', $actor->workspaceId)
                ->where('principal_type', $actor->principalType)
                ->where('principal_id', $actor->principalId)
                ->first();

            if (!$row instanceof stdClass || $this->str($row, 'status') !== 'draft') {
                throw new MailProblemException('draft_not_found', 404, 'Editable mail draft not found.');
            }

            $expectedTag = $this->etagFor($draftId, $this->int($row, 'version'));
            if (trim($ifMatch) !== $expectedTag && trim($ifMatch, " \t\"") !== trim($expectedTag, '"')) {
                throw new MailProblemException('precondition_failed', 412, 'Draft version ETag mismatch.');
            }

            $updates = [
                'version' => $this->int($row, 'version') + 1,
                'updated_at' => CarbonImmutable::now()->toIso8601String(),
            ];

            if (array_key_exists('to', $input)) {
                $updates['to_json'] = json_encode($this->emailList($input['to']), JSON_THROW_ON_ERROR);
            }
            if (array_key_exists('cc', $input)) {
                $updates['cc_json'] = json_encode($this->emailList($input['cc']), JSON_THROW_ON_ERROR);
            }
            if (array_key_exists('bcc', $input)) {
                $updates['bcc_json'] = json_encode($this->emailList($input['bcc']), JSON_THROW_ON_ERROR);
            }
            if (is_string($input['subject'] ?? null)) {
                $updates['subject'] = mb_substr($input['subject'], 0, 998);
            }
            if (is_string($input['text_body'] ?? null)) {
                $updates['text_body'] = $input['text_body'];
            }
            if (array_key_exists('drive_attachment_node_ids', $input)) {
                $updates['drive_attachment_node_ids_json'] = json_encode($this->stringList($input['drive_attachment_node_ids']), JSON_THROW_ON_ERROR);
            }

            $conn->table($table)->where('id', $draftId)->update($updates);
            $updated = $conn->table($table)->where('id', $draftId)->first();
            if (!$updated instanceof stdClass) {
                throw new RuntimeException('Failed to read updated draft.');
            }

            return $this->formatDraft($updated);
        });
    }

    /** @return array<string, mixed> */
    public function deleteDraft(MailActor $actor, string $draftId): array
    {
        $this->assertComposeEnabled();

        return $this->db->transaction(function (Connection $conn) use ($actor, $draftId): array {
            $table = $this->schema->table('mail_drafts');
            $affected = $conn->table($table)
                ->where('id', $draftId)
                ->where('tenant_id', $actor->tenantId)
                ->where('workspace_id', $actor->workspaceId)
                ->where('principal_type', $actor->principalType)
                ->where('principal_id', $actor->principalId)
                ->where('status', 'draft')
                ->update([
                    'status' => 'discarded',
                    'updated_at' => CarbonImmutable::now()->toIso8601String(),
                ]);

            if ($affected === 0) {
                throw new MailProblemException('draft_not_found', 404, 'Draft not found.');
            }

            return ['id' => $draftId, 'status' => 'discarded'];
        });
    }

    /**
     * Send an opt-in draft with explicit recipient confirmation and idempotent outbox state tracking
     * (`pending` -> `sent` | `failed` | `unknown_outcome`). Never blindly retries `unknown_outcome`.
     *
     * @param  list<string>         $confirmedRecipients
     * @return array<string, mixed>
     */
    public function sendDraft(MailActor $actor, string $draftId, string $idempotencyKey, array $confirmedRecipients): array
    {
        $this->assertComposeEnabled();

        $trimmedKey = trim($idempotencyKey);
        if ($trimmedKey === '' || strlen($trimmedKey) > 255) {
            throw new MailProblemException('idempotency_key_required', 422, 'A valid Idempotency-Key header is required to send a draft.');
        }

        $normalizedConfirmed = $this->canonicalRecipients($confirmedRecipients);
        $fingerprint = hash('sha256', json_encode([
            'draft_id' => $draftId,
            'confirmed_recipients' => $normalizedConfirmed,
        ], JSON_THROW_ON_ERROR));

        $outboxTable = $this->schema->table('mail_send_outbox');
        $existingOutbox = $this->db->connection()
            ->table($outboxTable)
            ->where('tenant_id', $actor->tenantId)
            ->where('workspace_id', $actor->workspaceId)
            ->where('idempotency_key', $trimmedKey)
            ->first();

        if ($existingOutbox instanceof stdClass) {
            if (
                $this->str($existingOutbox, 'principal_type') !== $actor->principalType
                || $this->str($existingOutbox, 'principal_id') !== $actor->principalId
            ) {
                throw new MailProblemException('unauthorized', 403, 'Idempotency key belongs to another principal.');
            }
            if ($this->str($existingOutbox, 'fingerprint') !== $fingerprint) {
                throw new MailProblemException('idempotency_payload_mismatch', 409, 'Idempotency key reused with different draft or recipients.');
            }

            return $this->formatOutbox($existingOutbox);
        }

        $draft = $this->db->connection()
            ->table($this->schema->table('mail_drafts'))
            ->where('id', $draftId)
            ->where('tenant_id', $actor->tenantId)
            ->where('workspace_id', $actor->workspaceId)
            ->where('principal_type', $actor->principalType)
            ->where('principal_id', $actor->principalId)
            ->first();

        if (!$draft instanceof stdClass || $this->str($draft, 'status') !== 'draft') {
            throw new MailProblemException('draft_not_found', 404, 'Sendable mail draft not found.');
        }

        $accountId = $this->str($draft, 'account_id');
        $account = $this->requireActiveAuthorizedAccount($actor, $accountId);

        $to = $this->stringList($this->decodeJsonList($this->str($draft, 'to_json')));
        $cc = $this->stringList($this->decodeJsonList($this->str($draft, 'cc_json')));
        $bcc = $this->stringList($this->decodeJsonList($this->str($draft, 'bcc_json')));
        $expectedRecipients = $this->canonicalRecipients(array_merge($to, $cc, $bcc));

        if ($expectedRecipients === [] || $normalizedConfirmed !== $expectedRecipients) {
            throw new MailProblemException(
                'recipients_not_confirmed',
                422,
                'Explicit confirmed_recipients must exactly match all draft recipients (to, cc, bcc).',
            );
        }

        // Stage outbox row in 'pending' state BEFORE calling external transport.
        $outboxId = $this->db->transaction(function (Connection $conn) use (
            $actor,
            $draftId,
            $accountId,
            $trimmedKey,
            $fingerprint,
            $normalizedConfirmed,
            $outboxTable,
        ): string {
            $id = (string) Str::uuid7();
            $now = CarbonImmutable::now()->toIso8601String();

            $conn->table($outboxTable)->insert([
                'id' => $id,
                'tenant_id' => $actor->tenantId,
                'workspace_id' => $actor->workspaceId,
                'draft_id' => $draftId,
                'account_id' => $accountId,
                'principal_type' => $actor->principalType,
                'principal_id' => $actor->principalId,
                'idempotency_key' => $trimmedKey,
                'fingerprint' => $fingerprint,
                'confirmed_recipients_json' => json_encode($normalizedConfirmed, JSON_THROW_ON_ERROR),
                'state' => 'pending',
                'provider_message_id' => null,
                'error_code' => null,
                'error_detail' => null,
                'attempted_at' => $now,
                'completed_at' => null,
                'created_at' => $now,
                'updated_at' => $now,
            ]);

            $conn->table($this->schema->table('mail_drafts'))
                ->where('id', $draftId)
                ->update(['status' => 'queued', 'updated_at' => $now]);

            return $id;
        });

        try {
            $result = $this->transport->send(
                providerKey: $this->str($account, 'provider_key'),
                secretRef: $this->str($account, 'secret_ref'),
                fromAddress: $this->str($account, 'address'),
                to: $to,
                cc: $cc,
                bcc: $bcc,
                subject: $this->str($draft, 'subject'),
                textBody: $this->str($draft, 'text_body'),
                attachments: [],
                idempotencyKey: $trimmedKey,
            );
        } catch (Throwable $error) {
            // Transport exception leaves delivery state ambiguous -> unknown_outcome (never blindly retry).
            $result = TransportSendResult::unknownOutcome($error->getMessage());
        }

        return $this->db->transaction(function (Connection $conn) use ($outboxTable, $outboxId, $draftId, $result): array {
            $now = CarbonImmutable::now()->toIso8601String();
            $conn->table($outboxTable)->where('id', $outboxId)->update([
                'state' => $result->state,
                'provider_message_id' => $result->providerMessageId,
                'error_code' => $result->errorCode,
                'error_detail' => $result->errorDetail,
                'completed_at' => $result->state === 'unknown_outcome' ? null : $now,
                'updated_at' => $now,
            ]);

            $draftStatus = match ($result->state) {
                'sent' => 'sent',
                'failed' => 'draft',
                default => 'queued',
            };
            $conn->table($this->schema->table('mail_drafts'))
                ->where('id', $draftId)
                ->update(['status' => $draftStatus, 'updated_at' => $now]);

            $row = $conn->table($outboxTable)->where('id', $outboxId)->first();
            if (!$row instanceof stdClass) {
                throw new RuntimeException('Failed to load send outbox row.');
            }

            return $this->formatOutbox($row);
        });
    }

    private function assertComposeEnabled(): void
    {
        if (!$this->options->composeEnabled) {
            throw new MailProblemException(
                'compose_disabled',
                403,
                'Mail compose and send are disabled. Set vaulter-mail.compose_enabled=true to enable opt-in drafts.',
            );
        }
    }

    private function requireActiveAuthorizedAccount(MailActor $actor, string $accountId): stdClass
    {
        $account = $this->db->connection()
            ->table($this->schema->table('mail_accounts'))
            ->where('id', $accountId)
            ->where('tenant_id', $actor->tenantId)
            ->where('workspace_id', $actor->workspaceId)
            ->first();

        if (!$account instanceof stdClass) {
            throw new MailProblemException('account_not_found', 404, 'Mail account not found.');
        }
        if (!$this->authorization->canReadMail($actor, $accountId)) {
            throw new MailProblemException('unauthorized', 403, 'Actor is not authorized to use this mail account.');
        }
        if ($this->str($account, 'status') !== 'active') {
            throw new MailProblemException('account_revoked', 409, 'Mail account has been disconnected.');
        }

        return $account;
    }

    /** @return array<string, mixed> */
    private function formatDraft(stdClass $row): array
    {
        $id = $this->str($row, 'id');
        $version = $this->int($row, 'version');

        return [
            'id' => $id,
            'workspace_id' => $this->str($row, 'workspace_id'),
            'account_id' => $this->str($row, 'account_id'),
            'in_reply_to_message_id' => is_string($row->in_reply_to_message_id ?? null) ? $row->in_reply_to_message_id : null,
            'mode' => $this->str($row, 'mode'),
            'to' => $this->stringList($this->decodeJsonList($this->str($row, 'to_json'))),
            'cc' => $this->stringList($this->decodeJsonList($this->str($row, 'cc_json'))),
            'bcc' => $this->stringList($this->decodeJsonList($this->str($row, 'bcc_json'))),
            'subject' => $this->str($row, 'subject'),
            'text_body' => $this->str($row, 'text_body'),
            'drive_attachment_node_ids' => $this->stringList($this->decodeJsonList($this->str($row, 'drive_attachment_node_ids_json'))),
            'status' => $this->str($row, 'status'),
            'version' => $version,
            'etag' => $this->etagFor($id, $version),
        ];
    }

    /** @return array<string, mixed> */
    private function formatOutbox(stdClass $row): array
    {
        return [
            'id' => $this->str($row, 'id'),
            'draft_id' => $this->str($row, 'draft_id'),
            'idempotency_key' => $this->str($row, 'idempotency_key'),
            'state' => $this->str($row, 'state'),
            'provider_message_id' => is_string($row->provider_message_id ?? null) ? $row->provider_message_id : null,
            'error_code' => is_string($row->error_code ?? null) ? $row->error_code : null,
            'error_detail' => is_string($row->error_detail ?? null) ? $row->error_detail : null,
        ];
    }

    private function etagFor(string $draftId, int $version): string
    {
        return '"draft.'.$draftId.'.'.$version.'"';
    }

    /**
     * @param  list<string> $recipients
     * @return list<string>
     */
    private function canonicalRecipients(array $recipients): array
    {
        $normalized = [];
        foreach ($recipients as $recipient) {
            $clean = strtolower(trim($recipient));
            if ($clean !== '') {
                $normalized[$clean] = $clean;
            }
        }
        ksort($normalized);

        return array_values($normalized);
    }

    /** @return list<string> */
    private function emailList(mixed $value): array
    {
        $list = $this->stringList($value);
        foreach ($list as $addr) {
            if (!str_contains($addr, '@') || strlen($addr) > 320) {
                throw new MailProblemException('invalid_payload', 422, sprintf('Invalid recipient address "%s".', $addr));
            }
        }

        return $list;
    }

    /** @return list<string> */
    private function stringList(mixed $value): array
    {
        if (!is_array($value)) {
            return [];
        }
        $out = [];
        foreach ($value as $item) {
            if (is_string($item) && trim($item) !== '') {
                $out[] = trim($item);
            }
        }

        return $out;
    }

    /** @return list<mixed> */
    private function decodeJsonList(string $json): array
    {
        $decoded = json_decode($json, true);

        return is_array($decoded) ? array_values($decoded) : [];
    }

    private function str(stdClass $row, string $field): string
    {
        $value = $row->{$field} ?? null;

        return is_string($value) ? $value : (is_int($value) ? (string) $value : '');
    }

    private function int(stdClass $row, string $field): int
    {
        $value = $row->{$field} ?? null;

        return is_int($value) ? $value : (is_numeric($value) ? (int) $value : 0);
    }
}

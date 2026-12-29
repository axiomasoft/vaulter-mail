<?php

declare(strict_types=1);

namespace Vaulter\Mail\Operations;

use Carbon\CarbonImmutable;
use Illuminate\Database\Connection;
use Illuminate\Database\Query\Builder as QueryBuilder;
use Illuminate\Support\Str;
use Packman\Attributes\Api;
use RuntimeException;
use stdClass;
use Throwable;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Mail\Configuration\MailOptions;
use Vaulter\Mail\Contracts\DriveAttachmentSaver;
use Vaulter\Mail\Contracts\MailAuthorizationPort;
use Vaulter\Mail\Contracts\MailScannerPort;
use Vaulter\Mail\Contracts\MailTransportPort;
use Vaulter\Mail\Data\MailActor;
use Vaulter\Mail\Data\SanitizedHtmlResult;
use Vaulter\Mail\Exceptions\MailProblemException;
use Vaulter\Mail\Sanitization\AttachmentInspector;
use Vaulter\Mail\Sanitization\MailHtmlSanitizer;
use Vaulter\Media\Contracts\Cas\BlobPins;
use Vaulter\Media\Contracts\Cas\BlobStore;
use Vaulter\Media\ValueObjects\Cas\BlobScope;
use Vaulter\Schema\SchemaHelpers;

#[Api(since: '1.0')]
final readonly class MailOperations
{
    public const string BLOB_PIN_OWNER = 'mail.attachment';

    public function __construct(
        private VaulterDatabase $db,
        private SchemaHelpers $schema,
        private MailOptions $options,
        private MailAuthorizationPort $authorization,
        private MailScannerPort $scanner,
        private DriveAttachmentSaver $driveSaver,
        private MailTransportPort $transport,
        private BlobStore $blobStore,
        private BlobPins $blobPins,
        private MailHtmlSanitizer $sanitizer,
        private AttachmentInspector $inspector,
    ) {}

    /** @return list<array<string, mixed>> */
    public function listAccounts(MailActor $actor): array
    {
        $rows = $this->db->connection()
            ->table($this->schema->table('mail_accounts'))
            ->where('tenant_id', $actor->tenantId)
            ->where('workspace_id', $actor->workspaceId)
            ->where('owner_type', $actor->principalType)
            ->where('owner_id', $actor->principalId)
            ->orderBy('created_at', 'desc')
            ->get();

        $out = [];
        foreach ($rows as $row) {
            $out[] = $this->formatPublicAccount($row, $this->loadMailboxesForAccount($this->str($row, 'id')));
        }

        return $out;
    }

    /**
     * @param  array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function registerAccount(MailActor $actor, array $input): array
    {
        $providerKey = $this->requireNonEmptyString($input['provider_key'] ?? null, 'provider_key', 64);
        $address = $this->requireNonEmptyString($input['address'] ?? null, 'address', 320);
        $displayName = $this->requireNonEmptyString($input['display_name'] ?? null, 'display_name', 255);
        $secretRef = $this->requireNonEmptyString($input['secret_ref'] ?? null, 'secret_ref', 512);
        $requestedId = is_string($input['id'] ?? null) && $input['id'] !== '' ? $input['id'] : null;

        /** @var array<string, mixed>|null $mailboxInput */
        $mailboxInput = is_array($input['mailbox'] ?? null) ? $input['mailbox'] : null;

        return $this->db->transaction(function (Connection $conn) use ($actor, $providerKey, $address, $displayName, $secretRef, $requestedId, $mailboxInput): array {
            $now = CarbonImmutable::now()->toIso8601String();
            $accountsTable = $this->schema->table('mail_accounts');
            $mailboxesTable = $this->schema->table('mail_mailboxes');

            $existing = null;
            if ($requestedId !== null) {
                $existing = $conn->table($accountsTable)
                    ->where('id', $requestedId)
                    ->where('tenant_id', $actor->tenantId)
                    ->where('workspace_id', $actor->workspaceId)
                    ->where('owner_type', $actor->principalType)
                    ->where('owner_id', $actor->principalId)
                    ->first();
            }

            if ($existing instanceof stdClass) {
                $accountId = $this->str($existing, 'id');
                // Monotonic epoch on re-activation: never reset to 1.
                $nextEpoch = $this->int($existing, 'epoch') + 1;
                $conn->table($accountsTable)
                    ->where('id', $accountId)
                    ->update([
                        'provider_key' => $providerKey,
                        'address' => $address,
                        'display_name' => $displayName,
                        'secret_ref' => $secretRef,
                        'status' => 'active',
                        'epoch' => $nextEpoch,
                        'revoked_at' => null,
                        'updated_at' => $now,
                    ]);
                $conn->table($this->schema->table('mail_attachment_handles'))
                    ->where('account_id', $accountId)
                    ->whereNull('revoked_at')
                    ->update(['revoked_at' => $now]);
            } else {
                $accountId = (string) Str::uuid7();
                $conn->table($accountsTable)->insert([
                    'id' => $accountId,
                    'tenant_id' => $actor->tenantId,
                    'workspace_id' => $actor->workspaceId,
                    'owner_type' => $actor->principalType,
                    'owner_id' => $actor->principalId,
                    'provider_key' => $providerKey,
                    'address' => $address,
                    'display_name' => $displayName,
                    'secret_ref' => $secretRef,
                    'status' => 'active',
                    'epoch' => 1,
                    'revoked_at' => null,
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);
            }

            $mailboxExternalId = is_string($mailboxInput['external_id'] ?? null) && $mailboxInput['external_id'] !== ''
                ? $mailboxInput['external_id']
                : 'default';
            $mailboxEmail = is_string($mailboxInput['email'] ?? null) && $mailboxInput['email'] !== ''
                ? $mailboxInput['email']
                : $address;

            $existingMailbox = $conn->table($mailboxesTable)
                ->where('account_id', $accountId)
                ->where('external_id', $mailboxExternalId)
                ->first();

            if (!$existingMailbox instanceof stdClass) {
                $conn->table($mailboxesTable)->insert([
                    'id' => (string) Str::uuid7(),
                    'tenant_id' => $actor->tenantId,
                    'account_id' => $accountId,
                    'external_id' => $mailboxExternalId,
                    'email' => $mailboxEmail,
                    'created_at' => $now,
                    'updated_at' => $now,
                ]);
            }

            $accountRow = $conn->table($accountsTable)->where('id', $accountId)->first();
            if (!$accountRow instanceof stdClass) {
                throw new RuntimeException('Failed to read persisted mail account.');
            }

            return $this->formatPublicAccount($accountRow, $this->loadMailboxesForAccount($accountId));
        });
    }

    /** @return array<string, mixed> */
    public function disconnectAccount(MailActor $actor, string $accountId): array
    {
        $this->assertCanReadAccount($actor, $accountId);

        return $this->db->transaction(function (Connection $conn) use ($actor, $accountId): array {
            $accountsTable = $this->schema->table('mail_accounts');
            $account = $conn->table($accountsTable)
                ->where('id', $accountId)
                ->where('tenant_id', $actor->tenantId)
                ->where('workspace_id', $actor->workspaceId)
                ->first();

            if (!$account instanceof stdClass) {
                throw new MailProblemException('account_not_found', 404, 'Mail account not found.');
            }

            $now = CarbonImmutable::now()->toIso8601String();
            $nextEpoch = $this->int($account, 'epoch') + 1;

            $conn->table($accountsTable)
                ->where('id', $accountId)
                ->update([
                    'status' => 'revoked',
                    'epoch' => $nextEpoch,
                    'revoked_at' => $now,
                    'updated_at' => $now,
                ]);

            $destroyedHandles = $conn->table($this->schema->table('mail_attachment_handles'))
                ->where('account_id', $accountId)
                ->whereNull('revoked_at')
                ->update(['revoked_at' => $now]);

            // Remove sync cursors for all mailboxes of this account.
            $mailboxIds = $conn->table($this->schema->table('mail_mailboxes'))
                ->where('account_id', $accountId)
                ->pluck('id')
                ->all();

            if ($mailboxIds !== []) {
                $conn->table($this->schema->table('mail_cursors'))
                    ->whereIn('mailbox_id', $mailboxIds)
                    ->delete();
            }

            // Unpin cached mail attachment blobs and scrub message bodies while keeping tombstones
            // so v_mail_save_receipts FK integrity and saved Drive copies remain 100% intact.
            $messageIds = $conn->table($this->schema->table('mail_messages'))
                ->where('account_id', $accountId)
                ->pluck('id')
                ->all();

            if ($messageIds !== []) {
                $attRows = $conn->table($this->schema->table('mail_attachments'))
                    ->whereIn('message_id', $messageIds)
                    ->whereNotNull('blob_id')
                    ->get(['id', 'blob_id']);

                foreach ($attRows as $attRow) {
                    if ($attRow->blob_id !== null) {
                        $blobKey = is_int($attRow->blob_id) || is_string($attRow->blob_id) ? $attRow->blob_id : '';
                        if ($blobKey !== '') {
                            $this->blobPins->unpin($blobKey, self::BLOB_PIN_OWNER, $this->str($attRow, 'id'));
                        }
                    }
                }

                $conn->table($this->schema->table('mail_attachments'))
                    ->whereIn('message_id', $messageIds)
                    ->update(['blob_id' => null, 'updated_at' => $now]);

                $conn->table($this->schema->table('mail_messages'))
                    ->where('account_id', $accountId)
                    ->update([
                        'deleted_in_provider' => true,
                        'text_body' => '',
                        'sanitized_html' => '',
                        'html_preview_json' => '{}',
                        'search_text' => '',
                        'updated_at' => $now,
                    ]);
            }

            return [
                'account_id' => $accountId,
                'status' => 'revoked',
                'epoch' => $nextEpoch,
                'destroyed_handles' => $destroyedHandles,
            ];
        });
    }

    /** @return list<array<string, mixed>> */
    public function listFolders(MailActor $actor, string $accountId): array
    {
        $this->requireActiveAuthorizedAccount($actor, $accountId);
        $mailboxIds = $this->mailboxIdsForAccount($accountId);
        if ($mailboxIds === []) {
            return [];
        }

        $rows = $this->db->connection()
            ->table($this->schema->table('mail_folders'))
            ->where('tenant_id', $actor->tenantId)
            ->whereIn('mailbox_id', $mailboxIds)
            ->orderBy('name')
            ->get();

        $out = [];
        foreach ($rows as $row) {
            $out[] = [
                'id' => $this->str($row, 'id'),
                'mailbox_id' => $this->str($row, 'mailbox_id'),
                'external_id' => $this->str($row, 'external_id'),
                'name' => $this->str($row, 'name'),
                'role' => $this->str($row, 'role'),
                'unread_count' => $this->int($row, 'unread_count'),
            ];
        }

        return $out;
    }

    /** @return list<array<string, mixed>> */
    public function listThreads(MailActor $actor, string $accountId): array
    {
        $this->requireActiveAuthorizedAccount($actor, $accountId);
        $mailboxIds = $this->mailboxIdsForAccount($accountId);
        if ($mailboxIds === []) {
            return [];
        }

        $rows = $this->db->connection()
            ->table($this->schema->table('mail_threads'))
            ->where('tenant_id', $actor->tenantId)
            ->whereIn('mailbox_id', $mailboxIds)
            ->orderByDesc('last_message_at')
            ->get();

        $out = [];
        foreach ($rows as $row) {
            $out[] = [
                'id' => $this->str($row, 'id'),
                'mailbox_id' => $this->str($row, 'mailbox_id'),
                'external_id' => $this->str($row, 'external_id'),
                'subject' => $this->str($row, 'subject'),
                'participant_summary' => $this->str($row, 'participant_summary'),
                'last_message_at' => $this->str($row, 'last_message_at'),
                'message_count' => $this->int($row, 'message_count'),
                'unread_count' => $this->int($row, 'unread_count'),
            ];
        }

        return $out;
    }

    /**
     * @param  array{q?: ?string, folder_id?: ?string, thread_id?: ?string, unread?: ?bool, page?: int, per_page?: int}   $filters
     * @return array{data: list<array<string, mixed>>, meta: array{page: int, per_page: int, total: int, has_more: bool}}
     */
    public function listMessages(MailActor $actor, string $accountId, array $filters = []): array
    {
        $this->requireActiveAuthorizedAccount($actor, $accountId);

        $page = max(1, $filters['page'] ?? 1);
        $perPage = max(1, min($this->options->maxPageSize, $filters['per_page'] ?? 25));

        $query = $this->db->connection()
            ->table($this->schema->table('mail_messages'))
            ->where('tenant_id', $actor->tenantId)
            ->where('account_id', $accountId)
            ->where('deleted_in_provider', false);

        if (is_string($filters['folder_id'] ?? null) && $filters['folder_id'] !== '') {
            $query->where('folder_id', $filters['folder_id']);
        }
        if (is_string($filters['thread_id'] ?? null) && $filters['thread_id'] !== '') {
            $query->where('thread_id', $filters['thread_id']);
        }
        if (is_bool($filters['unread'] ?? null)) {
            $query->where('is_read', !$filters['unread']);
        }

        $q = is_string($filters['q'] ?? null) ? trim($filters['q']) : '';
        if ($q !== '') {
            if ($this->db->driver() === 'pgsql') {
                $escapedLike = '%'.addcslashes($q, '%_\\').'%';
                $query->where(static function (QueryBuilder $sub) use ($q, $escapedLike): void {
                    $sub->whereRaw("to_tsvector('simple', search_text) @@ plainto_tsquery('simple', ?)", [$q])
                        ->orWhere('search_text', 'ILIKE', $escapedLike);
                });
            } else {
                $escapedLike = '%'.strtolower(addcslashes($q, '%_\\')).'%';
                $query->whereRaw('LOWER(search_text) LIKE ?', [$escapedLike]);
            }
        }

        $total = $query->count();
        $rows = $query
            ->orderByDesc('sent_at')
            ->offset(($page - 1) * $perPage)
            ->limit($perPage)
            ->get();

        // Post-read ACL re-check before returning sensitive mail contents.
        $this->requireActiveAuthorizedAccount($actor, $accountId);

        $data = [];
        foreach ($rows as $row) {
            $data[] = $this->formatMessage($row, $this->loadAttachmentsForMessage($this->str($row, 'id')));
        }

        return [
            'data' => $data,
            'meta' => [
                'page' => $page,
                'per_page' => $perPage,
                'total' => $total,
                'has_more' => ($page * $perPage) < $total,
            ],
        ];
    }

    /** @return array<string, mixed> */
    public function getMessage(MailActor $actor, string $accountId, string $messageId): array
    {
        $this->requireActiveAuthorizedAccount($actor, $accountId);

        $row = $this->db->connection()
            ->table($this->schema->table('mail_messages'))
            ->where('id', $messageId)
            ->where('tenant_id', $actor->tenantId)
            ->where('account_id', $accountId)
            ->first();

        if (!$row instanceof stdClass) {
            throw new MailProblemException('message_not_found', 404, 'Message not found.');
        }

        $attachments = $this->loadAttachmentsForMessage($messageId);

        // Post-read ACL re-check (TOCTOU guard).
        $this->requireActiveAuthorizedAccount($actor, $accountId);

        return $this->formatMessage($row, $attachments);
    }

    /**
     * Atomic cursor-checked mailbox page sync enforcing maxPageSize & maxAttachmentBytes,
     * sanitizing HTML bodies, sniffing attachments, and storing attachment bytes in Vaulter Media CAS.
     *
     * @param  array<string, mixed> $payload
     * @return array<string, mixed>
     */
    public function syncPage(MailActor $actor, string $accountId, array $payload): array
    {
        $account = $this->requireActiveAuthorizedAccount($actor, $accountId);
        $startEpoch = $this->int($account, 'epoch');

        $mailboxExternalId = is_string($payload['mailbox_external_id'] ?? null) && $payload['mailbox_external_id'] !== ''
            ? $payload['mailbox_external_id']
            : 'default';

        if (($payload['pull'] ?? false) === true) {
            $expectedCursor = is_string($payload['expected_cursor'] ?? null) ? $payload['expected_cursor'] : null;
            $pulled = $this->transport->fetchSyncPage(
                providerKey: $this->str($account, 'provider_key'),
                secretRef: $this->str($account, 'secret_ref'),
                mailboxExternalId: $mailboxExternalId,
                cursorToken: $expectedCursor,
                maxPageSize: $this->options->maxPageSize,
            );
            $payload = array_merge($payload, $pulled);
        }

        $nextCursor = $this->requireNonEmptyString($payload['next_cursor'] ?? null, 'next_cursor', 512);
        $hasExpectedCursor = array_key_exists('expected_cursor', $payload);
        $expectedCursor = $hasExpectedCursor && is_string($payload['expected_cursor']) && $payload['expected_cursor'] !== ''
            ? $payload['expected_cursor']
            : null;

        /** @var list<array<string, mixed>> $incomingFolders */
        $incomingFolders = is_array($payload['folders'] ?? null) ? array_values(array_filter($payload['folders'], is_array(...))) : [];
        /** @var list<array<string, mixed>> $incomingMessages */
        $incomingMessages = is_array($payload['messages'] ?? null) ? array_values(array_filter($payload['messages'], is_array(...))) : [];

        if (count($incomingMessages) > $this->options->maxPageSize) {
            throw new MailProblemException(
                'limit_exceeded',
                422,
                sprintf('Sync page contains %d messages, exceeding max_page_size (%d).', count($incomingMessages), $this->options->maxPageSize),
            );
        }

        // Pre-validate & stage all attachment bytes and sanitize HTML BEFORE opening DB mutation transaction.
        /** @var list<array{message: array<string, mixed>, html: SanitizedHtmlResult, attachments: list<array{external_id: string, filename: string, declared_mime: string, sniffed_mime: string, size_bytes: int, sha256: string, content_id: ?string, is_inline: bool, bytes: string}>}> $preparedMessages */
        $preparedMessages = [];
        foreach ($incomingMessages as $msg) {
            $this->requireNonEmptyString($msg['external_id'] ?? null, 'messages[].external_id', 255);
            $this->requireNonEmptyString($msg['thread_external_id'] ?? null, 'messages[].thread_external_id', 255);
            $this->requireNonEmptyString($msg['folder_external_id'] ?? null, 'messages[].folder_external_id', 255);

            $rawHtml = is_string($msg['html_body'] ?? null) ? $msg['html_body'] : '';
            $sanitized = $this->sanitizer->sanitize($rawHtml);

            $preparedAtts = [];
            $rawAtts = is_array($msg['attachments'] ?? null) ? $msg['attachments'] : [];
            foreach ($rawAtts as $att) {
                if (!is_array($att)) {
                    continue;
                }
                $attExtId = $this->requireNonEmptyString($att['external_id'] ?? null, 'attachments[].external_id', 255);
                $attFilename = $this->requireNonEmptyString($att['filename'] ?? null, 'attachments[].filename', 512);
                $declaredMime = is_string($att['declared_mime'] ?? null) && $att['declared_mime'] !== ''
                    ? strtolower(trim(explode(';', $att['declared_mime'])[0]))
                    : 'application/octet-stream';

                $bytes = '';
                if (is_string($att['content_base64'] ?? null)) {
                    $decoded = base64_decode($att['content_base64'], true);
                    if (!is_string($decoded)) {
                        throw new MailProblemException('invalid_payload', 422, sprintf('Attachment "%s" has invalid base64 content.', $attFilename));
                    }
                    $bytes = $decoded;
                } elseif (is_string($att['bytes'] ?? null)) {
                    $bytes = $att['bytes'];
                }

                $declaredSize = is_int($att['size_bytes'] ?? null) ? $att['size_bytes'] : strlen($bytes);
                if ($declaredSize < 0 || $declaredSize > $this->options->maxAttachmentBytes || strlen($bytes) > $this->options->maxAttachmentBytes) {
                    throw new MailProblemException(
                        'oversize_attachment',
                        413,
                        sprintf('Attachment "%s" exceeds max_attachment_bytes (%d).', $attFilename, $this->options->maxAttachmentBytes),
                    );
                }

                $probe = $this->inspector->probe($attFilename, $declaredMime, $bytes);
                $computedSha = hash('sha256', $bytes);
                if (is_string($att['sha256'] ?? null) && $att['sha256'] !== '' && strtolower($att['sha256']) !== $computedSha) {
                    throw new MailProblemException('source_verification_failed', 422, sprintf('Attachment "%s" SHA-256 mismatch.', $attFilename));
                }

                $preparedAtts[] = [
                    'external_id' => $attExtId,
                    'filename' => $attFilename,
                    'declared_mime' => $declaredMime,
                    'sniffed_mime' => $probe->sniffedMime,
                    'size_bytes' => strlen($bytes),
                    'sha256' => $computedSha,
                    'content_id' => is_string($att['content_id'] ?? null) && $att['content_id'] !== '' ? $att['content_id'] : null,
                    'is_inline' => ($att['is_inline'] ?? false) === true,
                    'bytes' => $bytes,
                ];
            }

            $preparedMessages[] = [
                'message' => $msg,
                'html' => $sanitized,
                'attachments' => $preparedAtts,
            ];
        }

        // Commit attachment bytes into Vaulter Media CAS before the atomic mail DB transaction.
        $scope = BlobScope::forUpload($this->options->dedupScope, $actor->tenantId, $accountId);
        /** @var array<string, int|string> $stagedBlobIds */
        $stagedBlobIds = [];
        foreach ($preparedMessages as $item) {
            foreach ($item['attachments'] as $att) {
                $stream = fopen('php://temp', 'w+b');
                if ($stream === false) {
                    throw new RuntimeException('Unable to open temporary stream for attachment staging.');
                }
                try {
                    if ($att['bytes'] !== '') {
                        fwrite($stream, $att['bytes']);
                        rewind($stream);
                    }
                    $snapshot = $this->blobStore->commit($stream, $scope, $this->options->blobDisk);
                    $stagedBlobIds[$att['sha256']] = $snapshot->id;
                } finally {
                    fclose($stream);
                }
            }
        }

        return $this->db->transaction(function (Connection $conn) use (
            $actor,
            $accountId,
            $startEpoch,
            $mailboxExternalId,
            $expectedCursor,
            $nextCursor,
            $incomingFolders,
            $preparedMessages,
            $stagedBlobIds,
        ): array {
            $now = CarbonImmutable::now()->toIso8601String();
            $freshAccount = $conn->table($this->schema->table('mail_accounts'))
                ->where('id', $accountId)
                ->where('tenant_id', $actor->tenantId)
                ->first();

            if (!$freshAccount instanceof stdClass || $this->str($freshAccount, 'status') !== 'active' || $this->int($freshAccount, 'epoch') !== $startEpoch) {
                throw new MailProblemException('account_revoked', 409, 'Mail account was disconnected or changed epoch during sync.');
            }

            $mailbox = $conn->table($this->schema->table('mail_mailboxes'))
                ->where('account_id', $accountId)
                ->where('external_id', $mailboxExternalId)
                ->first();

            if (!$mailbox instanceof stdClass) {
                throw new MailProblemException('mailbox_not_found', 404, 'Mailbox not found for account.');
            }
            $mailboxId = $this->str($mailbox, 'id');

            $cursorsTable = $this->schema->table('mail_cursors');
            $existingCursor = $conn->table($cursorsTable)
                ->where('mailbox_id', $mailboxId)
                ->whereNull('folder_id')
                ->first();

            if ($existingCursor === null && $expectedCursor !== null) {
                throw new MailProblemException('cursor_mismatch', 409, 'Expected cursor does not match empty mailbox cursor.');
            }
            if ($existingCursor instanceof stdClass && ($expectedCursor === null || $this->str($existingCursor, 'cursor_token') !== $expectedCursor)) {
                throw new MailProblemException('cursor_mismatch', 409, 'Expected cursor does not match persisted mailbox cursor.');
            }

            $foldersTable = $this->schema->table('mail_folders');
            /** @var array<string, string> $folderIdMap */
            $folderIdMap = [];
            foreach ($incomingFolders as $fld) {
                $fldExtId = $this->requireNonEmptyString($fld['external_id'] ?? null, 'folders[].external_id', 255);
                $fldName = $this->requireNonEmptyString($fld['name'] ?? null, 'folders[].name', 255);
                $fldRole = is_string($fld['role'] ?? null) && in_array($fld['role'], ['inbox', 'sent', 'drafts', 'archive', 'trash', 'custom'], true)
                    ? $fld['role']
                    : 'custom';
                $unread = is_int($fld['unread_count'] ?? null) && $fld['unread_count'] >= 0 ? $fld['unread_count'] : 0;

                $existingFolder = $conn->table($foldersTable)
                    ->where('mailbox_id', $mailboxId)
                    ->where('external_id', $fldExtId)
                    ->first();

                if ($existingFolder instanceof stdClass) {
                    $fid = $this->str($existingFolder, 'id');
                    $conn->table($foldersTable)->where('id', $fid)->update([
                        'name' => $fldName,
                        'role' => $fldRole,
                        'unread_count' => $unread,
                        'updated_at' => $now,
                    ]);
                    $folderIdMap[$fldExtId] = $fid;
                } else {
                    $fid = (string) Str::uuid7();
                    $conn->table($foldersTable)->insert([
                        'id' => $fid,
                        'tenant_id' => $actor->tenantId,
                        'mailbox_id' => $mailboxId,
                        'external_id' => $fldExtId,
                        'name' => $fldName,
                        'role' => $fldRole,
                        'unread_count' => $unread,
                        'created_at' => $now,
                        'updated_at' => $now,
                    ]);
                    $folderIdMap[$fldExtId] = $fid;
                }
            }

            $addedMessages = 0;
            $updatedMessages = 0;
            $deduplicatedMessages = 0;
            $addedAttachments = 0;
            $deduplicatedAttachments = 0;

            $threadsTable = $this->schema->table('mail_threads');
            $messagesTable = $this->schema->table('mail_messages');
            $attachmentsTable = $this->schema->table('mail_attachments');

            foreach ($preparedMessages as $prepared) {
                $msg = $prepared['message'];
                $sanitized = $prepared['html'];

                $msgExtId = $this->strFromArray($msg, 'external_id');
                $threadExtId = $this->strFromArray($msg, 'thread_external_id');
                $folderExtId = $this->strFromArray($msg, 'folder_external_id');
                $subject = is_string($msg['subject'] ?? null) ? mb_substr($msg['subject'], 0, 998) : '';
                $from = is_string($msg['from'] ?? null) ? $msg['from'] : '';
                $to = $this->stringList($msg['to'] ?? []);
                $cc = $this->stringList($msg['cc'] ?? []);
                $sentAt = is_string($msg['sent_at'] ?? null) && $msg['sent_at'] !== '' ? $msg['sent_at'] : $now;
                $textBody = is_string($msg['text_body'] ?? null) && $msg['text_body'] !== '' ? $msg['text_body'] : $sanitized->plainText;
                $isRead = ($msg['is_read'] ?? false) === true;
                $rfcMessageId = is_string($msg['rfc_message_id'] ?? null) && $msg['rfc_message_id'] !== '' ? $msg['rfc_message_id'] : null;
                $inReplyTo = is_string($msg['in_reply_to'] ?? null) && $msg['in_reply_to'] !== '' ? $msg['in_reply_to'] : null;

                // Ensure folder row exists.
                if (!isset($folderIdMap[$folderExtId])) {
                    $existingFolder = $conn->table($foldersTable)
                        ->where('mailbox_id', $mailboxId)
                        ->where('external_id', $folderExtId)
                        ->first();
                    if ($existingFolder instanceof stdClass) {
                        $folderIdMap[$folderExtId] = $this->str($existingFolder, 'id');
                    } else {
                        $fid = (string) Str::uuid7();
                        $conn->table($foldersTable)->insert([
                            'id' => $fid,
                            'tenant_id' => $actor->tenantId,
                            'mailbox_id' => $mailboxId,
                            'external_id' => $folderExtId,
                            'name' => $folderExtId,
                            'role' => strtolower($folderExtId) === 'inbox' ? 'inbox' : 'custom',
                            'unread_count' => 0,
                            'created_at' => $now,
                            'updated_at' => $now,
                        ]);
                        $folderIdMap[$folderExtId] = $fid;
                    }
                }
                $folderId = $folderIdMap[$folderExtId];

                // Upsert thread.
                $existingThread = $conn->table($threadsTable)
                    ->where('mailbox_id', $mailboxId)
                    ->where('external_id', $threadExtId)
                    ->first();

                if ($existingThread instanceof stdClass) {
                    $threadId = $this->str($existingThread, 'id');
                } else {
                    $threadId = (string) Str::uuid7();
                    $conn->table($threadsTable)->insert([
                        'id' => $threadId,
                        'tenant_id' => $actor->tenantId,
                        'mailbox_id' => $mailboxId,
                        'external_id' => $threadExtId,
                        'subject' => $subject,
                        'participant_summary' => $from,
                        'last_message_at' => $sentAt,
                        'message_count' => 0,
                        'unread_count' => 0,
                        'created_at' => $now,
                        'updated_at' => $now,
                    ]);
                }

                $fromJson = json_encode(['address' => $from], JSON_THROW_ON_ERROR);
                $toJson = json_encode($to, JSON_THROW_ON_ERROR);
                $ccJson = json_encode($cc, JSON_THROW_ON_ERROR);
                $previewJson = json_encode($sanitized->toArray(), JSON_THROW_ON_ERROR);
                $searchText = trim($subject.' '.$from.' '.implode(' ', $to).' '.$textBody);

                $contentSha = hash('sha256', json_encode([
                    'folder_id' => $folderId,
                    'thread_id' => $threadId,
                    'subject' => $subject,
                    'from' => $from,
                    'to' => $to,
                    'cc' => $cc,
                    'sent_at' => $sentAt,
                    'text_body' => $textBody,
                    'sanitized_html' => $sanitized->html,
                    'is_read' => $isRead,
                ], JSON_THROW_ON_ERROR));

                $existingMsg = $conn->table($messagesTable)
                    ->where('account_id', $accountId)
                    ->where('external_id', $msgExtId)
                    ->first();

                if (!$existingMsg instanceof stdClass) {
                    $messageId = (string) Str::uuid7();
                    $conn->table($messagesTable)->insert([
                        'id' => $messageId,
                        'tenant_id' => $actor->tenantId,
                        'account_id' => $accountId,
                        'mailbox_id' => $mailboxId,
                        'folder_id' => $folderId,
                        'thread_id' => $threadId,
                        'external_id' => $msgExtId,
                        'rfc_message_id' => $rfcMessageId,
                        'in_reply_to' => $inReplyTo,
                        'subject' => $subject,
                        'from_json' => $fromJson,
                        'to_json' => $toJson,
                        'cc_json' => $ccJson,
                        'sent_at' => $sentAt,
                        'text_body' => $textBody,
                        'sanitized_html' => $sanitized->html,
                        'html_preview_json' => $previewJson,
                        'content_sha256' => $contentSha,
                        'is_read' => $isRead,
                        'deleted_in_provider' => false,
                        'search_text' => $searchText,
                        'created_at' => $now,
                        'updated_at' => $now,
                    ]);
                    $addedMessages++;
                } elseif ($this->str($existingMsg, 'content_sha256') === $contentSha && !$this->bool($existingMsg, 'deleted_in_provider')) {
                    $messageId = $this->str($existingMsg, 'id');
                    $deduplicatedMessages++;
                } else {
                    $messageId = $this->str($existingMsg, 'id');
                    $conn->table($messagesTable)->where('id', $messageId)->update([
                        'folder_id' => $folderId,
                        'thread_id' => $threadId,
                        'subject' => $subject,
                        'from_json' => $fromJson,
                        'to_json' => $toJson,
                        'cc_json' => $ccJson,
                        'sent_at' => $sentAt,
                        'text_body' => $textBody,
                        'sanitized_html' => $sanitized->html,
                        'html_preview_json' => $previewJson,
                        'content_sha256' => $contentSha,
                        'is_read' => $isRead,
                        'deleted_in_provider' => false,
                        'search_text' => $searchText,
                        'updated_at' => $now,
                    ]);
                    $updatedMessages++;
                }

                // Update thread aggregates cleanly.
                $threadCount = $conn->table($messagesTable)
                    ->where('thread_id', $threadId)
                    ->where('deleted_in_provider', false)
                    ->count();
                $threadUnread = $conn->table($messagesTable)
                    ->where('thread_id', $threadId)
                    ->where('deleted_in_provider', false)
                    ->where('is_read', false)
                    ->count();
                $conn->table($threadsTable)->where('id', $threadId)->update([
                    'message_count' => $threadCount,
                    'unread_count' => $threadUnread,
                    'last_message_at' => $sentAt,
                    'updated_at' => $now,
                ]);

                // Upsert attachments & pin blobs in Vaulter Media inside this same transaction.
                foreach ($prepared['attachments'] as $att) {
                    $existingAtt = $conn->table($attachmentsTable)
                        ->where('message_id', $messageId)
                        ->where('external_id', $att['external_id'])
                        ->first();

                    if ($existingAtt instanceof stdClass) {
                        $deduplicatedAttachments++;

                        continue;
                    }

                    $attId = (string) Str::uuid7();
                    $blobId = $stagedBlobIds[$att['sha256']] ?? null;

                    $conn->table($attachmentsTable)->insert([
                        'id' => $attId,
                        'tenant_id' => $actor->tenantId,
                        'message_id' => $messageId,
                        'external_id' => $att['external_id'],
                        'filename' => $att['filename'],
                        'declared_mime' => $att['declared_mime'],
                        'sniffed_mime' => $att['sniffed_mime'],
                        'size_bytes' => $att['size_bytes'],
                        'sha256' => $att['sha256'],
                        'content_id' => $att['content_id'],
                        'is_inline' => $att['is_inline'],
                        'blob_id' => $blobId,
                        'created_at' => $now,
                        'updated_at' => $now,
                    ]);

                    if ($blobId !== null) {
                        $this->blobPins->pin($blobId, self::BLOB_PIN_OWNER, $attId);
                    }
                    $addedAttachments++;
                }
            }

            if ($existingCursor instanceof stdClass) {
                $conn->table($cursorsTable)
                    ->where('id', $this->str($existingCursor, 'id'))
                    ->update([
                        'cursor_token' => $nextCursor,
                        'account_epoch' => $startEpoch,
                        'synced_at' => $now,
                    ]);
            } else {
                $conn->table($cursorsTable)->insert([
                    'id' => (string) Str::uuid7(),
                    'tenant_id' => $actor->tenantId,
                    'mailbox_id' => $mailboxId,
                    'folder_id' => null,
                    'cursor_token' => $nextCursor,
                    'account_epoch' => $startEpoch,
                    'synced_at' => $now,
                ]);
            }

            return [
                'account_id' => $accountId,
                'mailbox_id' => $mailboxId,
                'cursor_token' => $nextCursor,
                'account_epoch' => $startEpoch,
                'added_messages' => $addedMessages,
                'updated_messages' => $updatedMessages,
                'deduplicated_messages' => $deduplicatedMessages,
                'added_attachments' => $addedAttachments,
                'deduplicated_attachments' => $deduplicatedAttachments,
            ];
        });
    }

    /** @return array<string, mixed> */
    public function createAttachmentHandle(MailActor $actor, string $accountId, string $attachmentId, ?int $ttlSeconds = null): array
    {
        $account = $this->requireActiveAuthorizedAccount($actor, $accountId);
        $epoch = $this->int($account, 'epoch');

        $effectiveTtl = $ttlSeconds ?? $this->options->handleTtlSeconds;
        if ($effectiveTtl < 1 || $effectiveTtl > $this->options->maxHandleTtlSeconds) {
            throw new MailProblemException(
                'invalid_ttl',
                422,
                sprintf('Handle TTL must be between 1 and %d seconds.', $this->options->maxHandleTtlSeconds),
            );
        }

        $attachmentsTable = $this->schema->table('mail_attachments');
        $messagesTable = $this->schema->table('mail_messages');

        $attRow = $this->db->connection()
            ->table($attachmentsTable)
            ->join($messagesTable, $messagesTable.'.id', '=', $attachmentsTable.'.message_id')
            ->where($attachmentsTable.'.id', $attachmentId)
            ->where($attachmentsTable.'.tenant_id', $actor->tenantId)
            ->where($messagesTable.'.account_id', $accountId)
            ->first([
                $attachmentsTable.'.id',
                $messagesTable.'.deleted_in_provider',
            ]);

        if (!$attRow instanceof stdClass) {
            throw new MailProblemException('attachment_not_found', 404, 'Attachment not found.');
        }
        if ($this->bool($attRow, 'deleted_in_provider')) {
            throw new MailProblemException('message_deleted', 410, 'Source message has been deleted.');
        }

        return $this->db->transaction(function (Connection $conn) use ($actor, $accountId, $attachmentId, $epoch, $effectiveTtl): array {
            $now = CarbonImmutable::now();
            $expiresAt = $now->addSeconds($effectiveTtl);
            $handleId = (string) Str::uuid7();

            $conn->table($this->schema->table('mail_attachment_handles'))->insert([
                'id' => $handleId,
                'tenant_id' => $actor->tenantId,
                'workspace_id' => $actor->workspaceId,
                'account_id' => $accountId,
                'attachment_id' => $attachmentId,
                'principal_type' => $actor->principalType,
                'principal_id' => $actor->principalId,
                'account_epoch' => $epoch,
                'expires_at' => $expiresAt->toIso8601String(),
                'revoked_at' => null,
                'created_at' => $now->toIso8601String(),
            ]);

            return [
                'id' => $handleId,
                'account_id' => $accountId,
                'attachment_id' => $attachmentId,
                'account_epoch' => $epoch,
                'expires_at' => $expiresAt->toIso8601String(),
                'revoked_at' => null,
            ];
        });
    }

    /**
     * Hardened Attachment -> Drive save pipeline:
     * 1. Workspace-scoped idempotency + SHA-256 fingerprint verification (409 on mismatch).
     * 2. Validate actor-bound handle, TTL, account epoch, message state, canReadMail & canSaveToDrive.
     * 3. Sanitize BOTH original & target filenames; inspect magic bytes & verified MIME.
     * 4. Run MailScannerPort::scan() outside transaction.
     * 5. Post-scan re-verify account epoch, handle, message, canReadMail & canSaveToDrive.
     * 6. Commit independent Drive file via DriveAttachmentSaver using verified MIME.
     * 7. Persist independent v_mail_save_receipts row.
     *
     * @param  array<string, mixed> $input
     * @return array<string, mixed>
     */
    public function saveAttachmentToDrive(MailActor $actor, array $input): array
    {
        $operationId = $this->requireNonEmptyString($input['operation_id'] ?? null, 'operation_id', 255);
        $handleId = $this->requireNonEmptyString($input['handle_id'] ?? null, 'handle_id', 64);
        $driveId = $this->requireNonEmptyString($input['drive_id'] ?? null, 'drive_id', 64);
        $targetFolderId = is_string($input['target_folder_id'] ?? null) && $input['target_folder_id'] !== ''
            ? $input['target_folder_id']
            : null;
        $requestedFilename = is_string($input['target_filename'] ?? null) && $input['target_filename'] !== ''
            ? $input['target_filename']
            : null;

        $fingerprint = hash('sha256', json_encode([
            'handle_id' => $handleId,
            'drive_id' => $driveId,
            'target_folder_id' => $targetFolderId,
            'target_filename' => $requestedFilename,
        ], JSON_THROW_ON_ERROR));

        $receiptsTable = $this->schema->table('mail_save_receipts');
        $existingReceipt = $this->db->connection()
            ->table($receiptsTable)
            ->where('tenant_id', $actor->tenantId)
            ->where('workspace_id', $actor->workspaceId)
            ->where('operation_id', $operationId)
            ->first();

        if ($existingReceipt instanceof stdClass) {
            if (
                $this->str($existingReceipt, 'principal_type') !== $actor->principalType
                || $this->str($existingReceipt, 'principal_id') !== $actor->principalId
            ) {
                throw new MailProblemException('unauthorized', 403, 'Operation ID belongs to a different principal.');
            }
            if ($this->str($existingReceipt, 'fingerprint') !== $fingerprint) {
                throw new MailProblemException('idempotency_payload_mismatch', 409, 'Operation ID reused with different request arguments.');
            }

            return $this->formatReceipt($existingReceipt);
        }

        // Load & validate actor-bound handle.
        $handle = $this->requireValidHandle($actor, $handleId);
        $accountId = $this->str($handle, 'account_id');
        $attachmentId = $this->str($handle, 'attachment_id');
        $handleEpoch = $this->int($handle, 'account_epoch');

        if (!$this->authorization->canReadMail($actor, $accountId)) {
            throw new MailProblemException('unauthorized', 403, 'Actor is not authorized to read this mail account.');
        }

        $attachment = $this->db->connection()
            ->table($this->schema->table('mail_attachments'))
            ->where('id', $attachmentId)
            ->where('tenant_id', $actor->tenantId)
            ->first();

        if (!$attachment instanceof stdClass) {
            throw new MailProblemException('attachment_not_found', 404, 'Attachment not found.');
        }

        $originalFilename = $this->str($attachment, 'filename');
        $declaredMime = $this->str($attachment, 'declared_mime');
        $expectedSha = $this->str($attachment, 'sha256');
        $expectedSize = $this->int($attachment, 'size_bytes');

        // Validate BOTH original attachment filename and caller-specified target_filename.
        try {
            $this->inspector->sanitizeFilename($originalFilename);
            $safeFilename = $this->inspector->sanitizeFilename($requestedFilename ?? $originalFilename);
        } catch (MailProblemException $e) {
            return $this->recordTerminalReceipt(
                actor: $actor,
                operationId: $operationId,
                fingerprint: $fingerprint,
                accountId: $accountId,
                attachmentId: $attachmentId,
                driveId: $driveId,
                targetFolderId: $targetFolderId,
                targetFilename: $requestedFilename ?? $originalFilename,
                contentSha256: null,
                verifiedMime: $declaredMime,
                status: 'aborted',
                errorCode: $e->problemCode,
                errorDetail: $e->detail,
            );
        }

        // Load attachment bytes from Vaulter Media CAS.
        $blobId = $attachment->blob_id;
        if (!is_int($blobId) && !is_string($blobId)) {
            throw new MailProblemException('attachment_not_found', 404, 'Attachment payload bytes are unavailable.');
        }
        $stream = $this->blobStore->read($blobId);
        if (!is_resource($stream)) {
            throw new MailProblemException('attachment_not_found', 404, 'Attachment blob could not be read.');
        }
        try {
            $bytes = stream_get_contents($stream);
        } finally {
            fclose($stream);
        }
        if (!is_string($bytes)) {
            throw new MailProblemException('attachment_not_found', 404, 'Attachment stream failed to read.');
        }

        if (strlen($bytes) > $this->options->maxAttachmentBytes || $expectedSize > $this->options->maxAttachmentBytes) {
            return $this->recordTerminalReceipt($actor, $operationId, $fingerprint, $accountId, $attachmentId, $driveId, $targetFolderId, $safeFilename, null, $declaredMime, 'aborted', 'oversize_attachment', 'Attachment exceeds maximum allowed size.');
        }

        $computedSha = hash('sha256', $bytes);
        if (strlen($bytes) !== $expectedSize || $computedSha !== $expectedSha) {
            return $this->recordTerminalReceipt($actor, $operationId, $fingerprint, $accountId, $attachmentId, $driveId, $targetFolderId, $safeFilename, $computedSha, $declaredMime, 'aborted', 'source_verification_failed', 'Attachment integrity check (size/SHA-256) failed.');
        }

        $probe = $this->inspector->probe($originalFilename, $declaredMime, $bytes);
        $targetProbe = $this->inspector->probe($safeFilename, $probe->verifiedMime, $bytes);
        if ($probe->dangerous || $probe->mimeMismatch || $targetProbe->dangerous || $targetProbe->mimeMismatch) {
            $reason = $probe->reason ?? $targetProbe->reason ?? 'Attachment format or extension failed verification.';

            return $this->recordTerminalReceipt($actor, $operationId, $fingerprint, $accountId, $attachmentId, $driveId, $targetFolderId, $safeFilename, $computedSha, $probe->verifiedMime, 'aborted', 'source_verification_failed', $reason);
        }

        $verifiedMime = $probe->verifiedMime;

        // Pre-scan destination authorization check.
        if (!$this->authorization->canSaveToDrive($actor, $driveId, $targetFolderId)) {
            return $this->recordTerminalReceipt($actor, $operationId, $fingerprint, $accountId, $attachmentId, $driveId, $targetFolderId, $safeFilename, $computedSha, $verifiedMime, 'aborted', 'destination_revoked', 'Destination Drive folder is not authorized for write.');
        }

        // Scan attachment bytes (async/external boundary).
        try {
            $verdict = $this->scanner->scan($bytes, $safeFilename, $verifiedMime, $computedSha, $operationId);
        } catch (Throwable $error) {
            return $this->recordTerminalReceipt($actor, $operationId, $fingerprint, $accountId, $attachmentId, $driveId, $targetFolderId, $safeFilename, $computedSha, $verifiedMime, 'failed', 'scan_rejected', $error->getMessage());
        }

        if (!$verdict->isClean()) {
            return $this->recordTerminalReceipt($actor, $operationId, $fingerprint, $accountId, $attachmentId, $driveId, $targetFolderId, $safeFilename, $computedSha, $verifiedMime, 'aborted', 'scan_rejected', $verdict->reason ?? 'Attachment rejected by security scanner.');
        }

        // Post-scan re-checks: account epoch, handle validity, message state, canReadMail & canSaveToDrive!
        try {
            $freshHandle = $this->requireValidHandle($actor, $handleId);
            if ($this->int($freshHandle, 'account_epoch') !== $handleEpoch) {
                throw new MailProblemException('account_revoked', 409, 'Mail account epoch changed during transfer.');
            }
        } catch (MailProblemException $e) {
            return $this->recordTerminalReceipt($actor, $operationId, $fingerprint, $accountId, $attachmentId, $driveId, $targetFolderId, $safeFilename, $computedSha, $verifiedMime, 'aborted', $e->problemCode, $e->detail);
        }

        if (!$this->recheckReadMail($actor, $accountId)) {
            return $this->recordTerminalReceipt($actor, $operationId, $fingerprint, $accountId, $attachmentId, $driveId, $targetFolderId, $safeFilename, $computedSha, $verifiedMime, 'aborted', 'unauthorized', 'Mail read access was revoked before commit.');
        }

        if (!$this->recheckSaveToDrive($actor, $driveId, $targetFolderId)) {
            return $this->recordTerminalReceipt($actor, $operationId, $fingerprint, $accountId, $attachmentId, $driveId, $targetFolderId, $safeFilename, $computedSha, $verifiedMime, 'aborted', 'destination_revoked', 'Destination Drive write access was revoked before commit.');
        }

        // Commit independent Drive node using verified canonical MIME.
        try {
            $saved = $this->driveSaver->save(
                actor: $actor,
                driveId: $driveId,
                targetFolderId: $targetFolderId,
                filename: $safeFilename,
                verifiedMime: $verifiedMime,
                bytes: $bytes,
                operationId: $operationId,
            );
        } catch (MailProblemException $e) {
            return $this->recordTerminalReceipt($actor, $operationId, $fingerprint, $accountId, $attachmentId, $driveId, $targetFolderId, $safeFilename, $computedSha, $verifiedMime, 'aborted', $e->problemCode, $e->detail);
        } catch (Throwable $e) {
            return $this->recordTerminalReceipt($actor, $operationId, $fingerprint, $accountId, $attachmentId, $driveId, $targetFolderId, $safeFilename, $computedSha, $verifiedMime, 'failed', 'commit_failed', $e->getMessage());
        }

        return $this->recordTerminalReceipt(
            actor: $actor,
            operationId: $operationId,
            fingerprint: $fingerprint,
            accountId: $accountId,
            attachmentId: $attachmentId,
            driveId: $saved->driveId,
            targetFolderId: $saved->targetFolderId,
            targetFilename: $saved->filename,
            contentSha256: $saved->sha256,
            verifiedMime: $saved->verifiedMime,
            status: 'committed',
            errorCode: null,
            errorDetail: null,
            targetNodeId: $saved->targetNodeId,
        );
    }

    /** @return array<string, mixed> */
    public function getReceipt(MailActor $actor, string $operationId): array
    {
        $row = $this->db->connection()
            ->table($this->schema->table('mail_save_receipts'))
            ->where('tenant_id', $actor->tenantId)
            ->where('workspace_id', $actor->workspaceId)
            ->where('operation_id', $operationId)
            ->first();

        if (!$row instanceof stdClass) {
            throw new MailProblemException('receipt_not_found', 404, 'Save receipt not found.');
        }

        if (
            $this->str($row, 'principal_type') !== $actor->principalType
            || $this->str($row, 'principal_id') !== $actor->principalId
        ) {
            throw new MailProblemException('unauthorized', 403, 'Actor is not authorized to view this save receipt.');
        }

        $nodeId = is_string($row->target_node_id ?? null) && $row->target_node_id !== '' ? $row->target_node_id : null;
        $driveExists = $nodeId !== null && $this->driveSaver->exists($actor, $this->str($row, 'drive_id'), $nodeId);

        return [
            'receipt' => $this->formatReceipt($row),
            'drive_object_exists' => $driveExists,
        ];
    }

    public function sweepExpiredHandles(): int
    {
        return $this->db->transaction(function (Connection $conn): int {
            $now = CarbonImmutable::now()->toIso8601String();

            return $conn->table($this->schema->table('mail_attachment_handles'))
                ->where('expires_at', '<=', $now)
                ->orWhereNotNull('revoked_at')
                ->delete();
        });
    }

    /** @return array<string, mixed> */
    private function recordTerminalReceipt(
        MailActor $actor,
        string $operationId,
        string $fingerprint,
        string $accountId,
        string $attachmentId,
        string $driveId,
        ?string $targetFolderId,
        string $targetFilename,
        ?string $contentSha256,
        string $verifiedMime,
        string $status,
        ?string $errorCode,
        ?string $errorDetail,
        ?string $targetNodeId = null,
    ): array {
        return $this->db->transaction(function (Connection $conn) use (
            $actor,
            $operationId,
            $fingerprint,
            $accountId,
            $attachmentId,
            $driveId,
            $targetFolderId,
            $targetFilename,
            $contentSha256,
            $verifiedMime,
            $status,
            $errorCode,
            $errorDetail,
            $targetNodeId,
        ): array {
            $table = $this->schema->table('mail_save_receipts');
            $existing = $conn->table($table)
                ->where('tenant_id', $actor->tenantId)
                ->where('workspace_id', $actor->workspaceId)
                ->where('operation_id', $operationId)
                ->first();

            if ($existing instanceof stdClass) {
                if (
                    $this->str($existing, 'principal_type') !== $actor->principalType
                    || $this->str($existing, 'principal_id') !== $actor->principalId
                ) {
                    throw new MailProblemException('unauthorized', 403, 'Operation ID belongs to a different principal.');
                }
                if ($this->str($existing, 'fingerprint') !== $fingerprint) {
                    throw new MailProblemException('idempotency_payload_mismatch', 409, 'Operation ID reused with different request arguments.');
                }

                return $this->formatReceipt($existing);
            }

            $id = (string) Str::uuid7();
            $now = CarbonImmutable::now()->toIso8601String();

            $conn->table($table)->insert([
                'id' => $id,
                'tenant_id' => $actor->tenantId,
                'workspace_id' => $actor->workspaceId,
                'operation_id' => $operationId,
                'fingerprint' => $fingerprint,
                'principal_type' => $actor->principalType,
                'principal_id' => $actor->principalId,
                'account_id' => $accountId,
                'attachment_id' => $attachmentId,
                'drive_id' => $driveId,
                'target_folder_id' => $targetFolderId,
                'target_node_id' => $targetNodeId,
                'target_filename' => $targetFilename,
                'content_sha256' => $contentSha256,
                'verified_mime' => $verifiedMime,
                'status' => $status,
                'error_code' => $errorCode,
                'error_detail' => $errorDetail,
                'created_at' => $now,
            ]);

            $row = $conn->table($table)->where('id', $id)->first();
            if (!$row instanceof stdClass) {
                throw new RuntimeException('Failed to read persisted save receipt.');
            }

            return $this->formatReceipt($row);
        });
    }

    private function assertCanReadAccount(MailActor $actor, string $accountId): void
    {
        if (!$this->authorization->canReadMail($actor, $accountId)) {
            throw new MailProblemException('unauthorized', 403, 'Actor is not authorized to access this mail account.');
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
            throw new MailProblemException('unauthorized', 403, 'Actor is not authorized to access this mail account.');
        }
        if ($this->str($account, 'status') !== 'active') {
            throw new MailProblemException('account_revoked', 409, 'Mail account has been disconnected.');
        }

        return $account;
    }

    private function requireValidHandle(MailActor $actor, string $handleId): stdClass
    {
        $handle = $this->db->connection()
            ->table($this->schema->table('mail_attachment_handles'))
            ->where('id', $handleId)
            ->where('tenant_id', $actor->tenantId)
            ->where('workspace_id', $actor->workspaceId)
            ->first();

        if (!$handle instanceof stdClass) {
            throw new MailProblemException('handle_invalid', 404, 'Attachment handle not found.');
        }

        if (
            $this->str($handle, 'principal_type') !== $actor->principalType
            || $this->str($handle, 'principal_id') !== $actor->principalId
        ) {
            throw new MailProblemException('unauthorized', 403, 'Attachment handle is bound to a different principal.');
        }

        if ($handle->revoked_at !== null) {
            throw new MailProblemException('handle_revoked', 410, 'Attachment handle has been revoked.');
        }

        $expiresAt = CarbonImmutable::parse($this->str($handle, 'expires_at'));
        if ($expiresAt->lessThanOrEqualTo(CarbonImmutable::now())) {
            throw new MailProblemException('handle_expired', 410, 'Attachment handle has expired.');
        }

        $account = $this->db->connection()
            ->table($this->schema->table('mail_accounts'))
            ->where('id', $this->str($handle, 'account_id'))
            ->where('tenant_id', $actor->tenantId)
            ->first();

        if (!$account instanceof stdClass || $this->str($account, 'status') !== 'active' || $this->int($account, 'epoch') !== $this->int($handle, 'account_epoch')) {
            throw new MailProblemException('account_revoked', 409, 'Mail account was disconnected or epoch changed.');
        }

        $attJoin = $this->db->connection()
            ->table($this->schema->table('mail_attachments').' as a')
            ->join($this->schema->table('mail_messages').' as m', 'm.id', '=', 'a.message_id')
            ->where('a.id', $this->str($handle, 'attachment_id'))
            ->first(['m.deleted_in_provider']);

        if (!$attJoin instanceof stdClass || $this->bool($attJoin, 'deleted_in_provider')) {
            throw new MailProblemException('message_deleted', 410, 'Source message has been deleted.');
        }

        return $handle;
    }

    /** @return list<string> */
    private function mailboxIdsForAccount(string $accountId): array
    {
        $ids = $this->db->connection()
            ->table($this->schema->table('mail_mailboxes'))
            ->where('account_id', $accountId)
            ->pluck('id')
            ->all();

        $out = [];
        foreach ($ids as $id) {
            if (is_string($id) && $id !== '') {
                $out[] = $id;
            }
        }

        return $out;
    }

    /** @return list<array{id: string, external_id: string, email: string}> */
    private function loadMailboxesForAccount(string $accountId): array
    {
        $rows = $this->db->connection()
            ->table($this->schema->table('mail_mailboxes'))
            ->where('account_id', $accountId)
            ->get();

        $out = [];
        foreach ($rows as $row) {
            $out[] = [
                'id' => $this->str($row, 'id'),
                'external_id' => $this->str($row, 'external_id'),
                'email' => $this->str($row, 'email'),
            ];
        }

        return $out;
    }

    /** @return list<array<string, mixed>> */
    private function loadAttachmentsForMessage(string $messageId): array
    {
        $rows = $this->db->connection()
            ->table($this->schema->table('mail_attachments'))
            ->where('message_id', $messageId)
            ->orderBy('created_at')
            ->get();

        $out = [];
        foreach ($rows as $row) {
            $out[] = [
                'id' => $this->str($row, 'id'),
                'message_id' => $this->str($row, 'message_id'),
                'external_id' => $this->str($row, 'external_id'),
                'filename' => $this->str($row, 'filename'),
                'declared_mime' => $this->str($row, 'declared_mime'),
                'sniffed_mime' => $this->str($row, 'sniffed_mime'),
                'size_bytes' => $this->int($row, 'size_bytes'),
                'sha256' => $this->str($row, 'sha256'),
                'content_id' => is_string($row->content_id ?? null) ? $row->content_id : null,
                'is_inline' => $this->bool($row, 'is_inline'),
            ];
        }

        return $out;
    }

    private function recheckReadMail(MailActor $actor, string $accountId): bool
    {
        return $this->authorization->canReadMail($actor, $accountId);
    }

    private function recheckSaveToDrive(MailActor $actor, string $driveId, ?string $targetFolderId): bool
    {
        return $this->authorization->canSaveToDrive($actor, $driveId, $targetFolderId);
    }

    /**
     * Public account serialization: NEVER includes `secret_ref`.
     *
     * @param  list<array{id: string, external_id: string, email: string}> $mailboxes
     * @return array<string, mixed>
     */
    private function formatPublicAccount(stdClass $row, array $mailboxes): array
    {
        return [
            'id' => $this->str($row, 'id'),
            'workspace_id' => $this->str($row, 'workspace_id'),
            'provider_key' => $this->str($row, 'provider_key'),
            'address' => $this->str($row, 'address'),
            'display_name' => $this->str($row, 'display_name'),
            'status' => $this->str($row, 'status'),
            'epoch' => $this->int($row, 'epoch'),
            'revoked_at' => is_string($row->revoked_at ?? null) ? $row->revoked_at : null,
            'mailboxes' => $mailboxes,
        ];
    }

    /**
     * @param  list<array<string, mixed>> $attachments
     * @return array<string, mixed>
     */
    private function formatMessage(stdClass $row, array $attachments): array
    {
        $fromDecoded = $this->decodeJsonObject($this->str($row, 'from_json'));
        $fromAddress = is_string($fromDecoded['address'] ?? null) ? $fromDecoded['address'] : '';

        return [
            'id' => $this->str($row, 'id'),
            'account_id' => $this->str($row, 'account_id'),
            'mailbox_id' => $this->str($row, 'mailbox_id'),
            'folder_id' => $this->str($row, 'folder_id'),
            'thread_id' => $this->str($row, 'thread_id'),
            'external_id' => $this->str($row, 'external_id'),
            'rfc_message_id' => is_string($row->rfc_message_id ?? null) ? $row->rfc_message_id : null,
            'in_reply_to' => is_string($row->in_reply_to ?? null) ? $row->in_reply_to : null,
            'subject' => $this->str($row, 'subject'),
            'from' => $fromAddress,
            'to' => $this->stringList($this->decodeJsonList($this->str($row, 'to_json'))),
            'cc' => $this->stringList($this->decodeJsonList($this->str($row, 'cc_json'))),
            'sent_at' => $this->str($row, 'sent_at'),
            'text_body' => $this->str($row, 'text_body'),
            'sanitized_html' => $this->str($row, 'sanitized_html'),
            'html_preview' => $this->decodeJsonObject($this->str($row, 'html_preview_json')),
            'is_read' => $this->bool($row, 'is_read'),
            'deleted_in_provider' => $this->bool($row, 'deleted_in_provider'),
            'attachments' => $attachments,
        ];
    }

    /** @return array<string, mixed> */
    private function formatReceipt(stdClass $row): array
    {
        return [
            'id' => $this->str($row, 'id'),
            'operation_id' => $this->str($row, 'operation_id'),
            'workspace_id' => $this->str($row, 'workspace_id'),
            'account_id' => $this->str($row, 'account_id'),
            'attachment_id' => $this->str($row, 'attachment_id'),
            'drive_id' => $this->str($row, 'drive_id'),
            'target_folder_id' => is_string($row->target_folder_id ?? null) ? $row->target_folder_id : null,
            'target_node_id' => is_string($row->target_node_id ?? null) ? $row->target_node_id : null,
            'target_filename' => $this->str($row, 'target_filename'),
            'content_sha256' => is_string($row->content_sha256 ?? null) ? $row->content_sha256 : null,
            'verified_mime' => $this->str($row, 'verified_mime'),
            'status' => $this->str($row, 'status'),
            'error_code' => is_string($row->error_code ?? null) ? $row->error_code : null,
            'error_detail' => is_string($row->error_detail ?? null) ? $row->error_detail : null,
            'created_at' => $this->str($row, 'created_at'),
        ];
    }

    private function requireNonEmptyString(mixed $value, string $field, int $maxLength): string
    {
        if (!is_string($value) || trim($value) === '') {
            throw new MailProblemException('invalid_payload', 422, sprintf('Field "%s" must be a non-empty string.', $field));
        }
        $trimmed = trim($value);
        if (strlen($trimmed) > $maxLength) {
            throw new MailProblemException('invalid_payload', 422, sprintf('Field "%s" exceeds %d bytes.', $field, $maxLength));
        }

        return $trimmed;
    }

    /** @param array<string, mixed> $source */
    private function strFromArray(array $source, string $key): string
    {
        $val = $source[$key] ?? null;

        return is_string($val) ? trim($val) : '';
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

    /** @return array<string, mixed> */
    private function decodeJsonObject(string $json): array
    {
        $decoded = json_decode($json, true);
        if (!is_array($decoded)) {
            return [];
        }
        $out = [];
        foreach ($decoded as $k => $v) {
            if (is_string($k)) {
                $out[$k] = $v;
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

    private function bool(stdClass $row, string $field): bool
    {
        $value = $row->{$field} ?? null;

        return in_array($value, [true, 1, '1', 't', 'true'], true);
    }
}

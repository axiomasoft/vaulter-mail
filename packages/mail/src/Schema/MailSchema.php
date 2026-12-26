<?php

declare(strict_types=1);

namespace Vaulter\Mail\Schema;

use InvalidArgumentException;
use LogicException;
use RuntimeException;
use Vaulter\Schema\HostKeyColumns;
use Vaulter\Schema\ModuleSchema;
use Vaulter\Schema\SchemaHelpers;
use Vaulter\Schema\ValueObjects\KeyColumnExpectation;

final readonly class MailSchema implements ModuleSchema
{
    public function __construct(private SchemaHelpers $schema) {}

    /** @return list<string> */
    public function entities(): array
    {
        return [
            'mail_accounts',
            'mail_mailboxes',
            'mail_folders',
            'mail_cursors',
            'mail_threads',
            'mail_messages',
            'mail_attachments',
            'mail_attachment_handles',
            'mail_save_receipts',
            'mail_drafts',
            'mail_send_outbox',
        ];
    }

    /** @return list<KeyColumnExpectation> */
    public function keyColumns(): array
    {
        return [
            new KeyColumnExpectation('mail_accounts', 'tenant_id', 'HK'),
            new KeyColumnExpectation('mail_accounts', 'owner_id', 'HK'),
            new KeyColumnExpectation('mail_mailboxes', 'tenant_id', 'HK'),
            new KeyColumnExpectation('mail_folders', 'tenant_id', 'HK'),
            new KeyColumnExpectation('mail_cursors', 'tenant_id', 'HK'),
            new KeyColumnExpectation('mail_threads', 'tenant_id', 'HK'),
            new KeyColumnExpectation('mail_messages', 'tenant_id', 'HK'),
            new KeyColumnExpectation('mail_attachments', 'tenant_id', 'HK'),
            new KeyColumnExpectation('mail_attachments', 'blob_id', 'REF'),
            new KeyColumnExpectation('mail_attachment_handles', 'tenant_id', 'HK'),
            new KeyColumnExpectation('mail_attachment_handles', 'principal_id', 'HK'),
            new KeyColumnExpectation('mail_save_receipts', 'tenant_id', 'HK'),
            new KeyColumnExpectation('mail_save_receipts', 'principal_id', 'HK'),
            new KeyColumnExpectation('mail_drafts', 'tenant_id', 'HK'),
            new KeyColumnExpectation('mail_drafts', 'principal_id', 'HK'),
            new KeyColumnExpectation('mail_send_outbox', 'tenant_id', 'HK'),
            new KeyColumnExpectation('mail_send_outbox', 'principal_id', 'HK'),
        ];
    }

    public function create(string $entity): void
    {
        if (!in_array($entity, $this->entities(), true)) {
            throw new InvalidArgumentException('Unknown Mail table '.$entity);
        }

        $db = $this->schema->dbConnection();
        $rawSql = file_get_contents(dirname(__DIR__, 2).'/database/sql/'.$entity.'.sql');
        if ($rawSql === false) {
            throw new RuntimeException('Missing Mail SQL definition '.$entity);
        }

        $sql = $rawSql;
        $driver = $db->getDriverName();

        if ($driver === 'pgsql') {
            $db->statement("SET LOCAL lock_timeout = '2s'");
            $db->statement("SET LOCAL statement_timeout = '15s'");

            if (str_contains($sql, 'blob_id uuid')) {
                /** @var object{type?: mixed}|null $column */
                $column = $db->selectOne(
                    'SELECT format_type(atttypid, atttypmod) AS type FROM pg_attribute WHERE attrelid = to_regclass(?) AND attname = ?',
                    [$this->schema->table('blobs'), 'id'],
                );
                $type = $column !== null && isset($column->type) && is_string($column->type) ? $column->type : '';
                if (preg_match('/^(?:uuid|bigint|character(?: varying)?\(\d+\))$/D', $type) !== 1) {
                    throw new LogicException('Unsupported Vaulter blob key type '.$type);
                }
                $sql = str_replace('blob_id uuid', 'blob_id '.$type, $sql);
            }

            $hostKeyType = HostKeyColumns::sqlType('pgsql');
            foreach (['tenant_id', 'owner_id', 'principal_id'] as $hostField) {
                $sql = str_replace($hostField.' varchar(64)', $hostField.' '.$hostKeyType, $sql);
            }

            if ($entity === 'mail_messages') {
                $sql .= "\nCREATE INDEX v_mail_messages_fts_idx ON v_mail_messages USING GIN (to_tsvector('simple', search_text));";
            }
        } elseif ($driver === 'sqlite') {
            $sql = str_replace(
                [
                    'DEFAULT now()',
                    "content_sha256 ~ '^[0-9a-f]{64}$'",
                    "sha256 ~ '^[0-9a-f]{64}$'",
                    "fingerprint ~ '^[0-9a-f]{64}$'",
                ],
                [
                    'DEFAULT CURRENT_TIMESTAMP',
                    "length(content_sha256) = 64 AND content_sha256 NOT GLOB '*[^0-9a-f]*'",
                    "length(sha256) = 64 AND sha256 NOT GLOB '*[^0-9a-f]*'",
                    "length(fingerprint) = 64 AND fingerprint NOT GLOB '*[^0-9a-f]*'",
                ],
                $sql,
            );
        } else {
            throw new LogicException('Vaulter Mail requires PostgreSQL or SQLite.');
        }

        $replaced = preg_replace_callback('/\bv_(\w+)/', fn (array $match): string => $this->schema->table($match[1]), $sql);
        $sql = is_string($replaced) ? $replaced : $sql;

        foreach (array_filter(array_map(trim(...), explode(';', $sql)), static fn (string $statement): bool => $statement !== '') as $statement) {
            $db->statement($statement);
        }
    }

    public function drop(string $entity): void
    {
        $this->schema->schemaConnection()->dropIfExists($this->schema->table($entity));
    }
}

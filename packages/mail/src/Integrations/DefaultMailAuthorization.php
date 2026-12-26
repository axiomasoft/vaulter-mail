<?php

declare(strict_types=1);

namespace Vaulter\Mail\Integrations;

use Override;
use Packman\Attributes\Api;
use Throwable;
use Vaulter\Database\VaulterDatabase;
use Vaulter\Drive\Enums\Access\Ability;
use Vaulter\Drive\Vaulter;
use Vaulter\Mail\Contracts\MailAuthorizationPort;
use Vaulter\Mail\Data\MailActor;
use Vaulter\Schema\SchemaHelpers;

/**
 * Default tenant-scoped authorization enforcing mail account ownership and real Vaulter Drive Ability::Create checks.
 */
#[Api(since: '1.0')]
final readonly class DefaultMailAuthorization implements MailAuthorizationPort
{
    public function __construct(
        private VaulterDatabase $db,
        private SchemaHelpers $schema,
        private Vaulter $vaulter,
    ) {}

    #[Override]
    public function canReadMail(MailActor $actor, string $accountId): bool
    {
        return $this->db->connection()
            ->table($this->schema->table('mail_accounts'))
            ->where('id', $accountId)
            ->where('tenant_id', $actor->tenantId)
            ->where('workspace_id', $actor->workspaceId)
            ->where('owner_type', $actor->principalType)
            ->where('owner_id', $actor->principalId)
            ->exists();
    }

    #[Override]
    public function canSaveToDrive(MailActor $actor, string $driveId, ?string $targetFolderId): bool
    {
        if ($actor->user === null) {
            return false;
        }

        $drive = $this->vaulter->findDriveById($driveId);
        if ($drive === null) {
            return false;
        }

        try {
            $acting = $drive->actingAs($actor->user);
            $target = $targetFolderId !== null && $targetFolderId !== '' ? $targetFolderId : $acting->root()->id;
            $abilities = $acting->nodes()->abilities($target)->toArray();

            return ($abilities[Ability::Create->value] ?? false) === true;
        } catch (Throwable) {
            return false;
        }
    }
}

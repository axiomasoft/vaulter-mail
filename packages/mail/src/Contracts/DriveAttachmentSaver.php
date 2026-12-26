<?php

declare(strict_types=1);

namespace Vaulter\Mail\Contracts;

use Packman\Attributes\Spi;
use Packman\Attributes\SpiKind;
use Vaulter\Mail\Data\MailActor;
use Vaulter\Mail\Data\SavedDriveObject;

/**
 * Persists verified, scanned attachment bytes into a target Vaulter Drive folder as an independent node.
 */
#[Spi(kind: SpiKind::Implement, since: '1.0')]
interface DriveAttachmentSaver
{
    public function save(
        MailActor $actor,
        string $driveId,
        ?string $targetFolderId,
        string $filename,
        string $verifiedMime,
        string $bytes,
        string $operationId,
    ): SavedDriveObject;

    public function exists(MailActor $actor, string $driveId, string $nodeId): bool;
}

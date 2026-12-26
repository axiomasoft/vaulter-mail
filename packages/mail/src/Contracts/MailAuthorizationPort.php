<?php

declare(strict_types=1);

namespace Vaulter\Mail\Contracts;

use Packman\Attributes\Spi;
use Packman\Attributes\SpiKind;
use Vaulter\Mail\Data\MailActor;

/**
 * Authorization SPI enforcing tenant/workspace account access and destination Drive write permissions.
 */
#[Spi(kind: SpiKind::Implement, since: '1.0')]
interface MailAuthorizationPort
{
    public function canReadMail(MailActor $actor, string $accountId): bool;

    public function canSaveToDrive(MailActor $actor, string $driveId, ?string $targetFolderId): bool;
}

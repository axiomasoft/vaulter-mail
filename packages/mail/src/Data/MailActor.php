<?php

declare(strict_types=1);

namespace Vaulter\Mail\Data;

use Illuminate\Contracts\Auth\Access\Authorizable;
use Packman\Attributes\Api;

#[Api(since: '1.0')]
final readonly class MailActor
{
    public function __construct(
        public string $tenantId,
        public string $workspaceId,
        public string $principalType,
        public string $principalId,
        public ?Authorizable $user = null,
    ) {}
}

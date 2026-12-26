<?php

declare(strict_types=1);

namespace Vaulter\Mail\Http;

use Illuminate\Contracts\Auth\Access\Authorizable;
use Illuminate\Contracts\Container\Container;
use Illuminate\Http\Request;
use Vaulter\Configuration\TenancyOptions;
use Vaulter\Contracts\Tenancy\TenantResolver;
use Vaulter\Mail\Data\MailActor;
use Vaulter\Mail\Exceptions\MailProblemException;
use Vaulter\Support\Identity;
use Vaulter\ValueObjects\Access\Actor;

final readonly class MailActorResolver
{
    public function __construct(
        private Container $container,
        private TenancyOptions $tenancy,
    ) {}

    public function resolve(Request $request, ?string $workspaceOverride = null): MailActor
    {
        $user = $request->user();
        if (!$user instanceof Authorizable) {
            throw new MailProblemException('unauthenticated', 401, 'Authentication is required to access Vaulter Mail.');
        }

        $actorRef = Actor::user($user)->ref();
        $principalType = $actorRef->type;
        $principalId = $actorRef->id;
        if ($principalType === null || $principalId === null) {
            throw new MailProblemException('unauthenticated', 401, 'Unable to determine authenticated principal identity.');
        }

        $currentTenant = null;
        if ($this->tenancy->enabled || $this->tenancy->resolver !== null || $this->container->resolved(TenantResolver::class)) {
            $currentTenant = $this->container->make(TenantResolver::class)->current();
        }
        $tenantId = $currentTenant !== null ? Identity::stringify($currentTenant) : 'default';

        $headerWorkspace = $request->header('X-Workspace-Id');
        $workspaceId = is_string($workspaceOverride) && trim($workspaceOverride) !== ''
            ? trim($workspaceOverride)
            : (is_string($headerWorkspace) && trim($headerWorkspace) !== '' ? trim($headerWorkspace) : 'default');

        if (strlen($workspaceId) > 128) {
            throw new MailProblemException('invalid_payload', 422, 'Workspace identifier exceeds 128 bytes.');
        }

        return new MailActor(
            tenantId: $tenantId,
            workspaceId: $workspaceId,
            principalType: $principalType,
            principalId: Identity::stringify($principalId),
            user: $user,
        );
    }
}

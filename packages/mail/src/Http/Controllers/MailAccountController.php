<?php

declare(strict_types=1);

namespace Vaulter\Mail\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Vaulter\Mail\Http\MailActorResolver;
use Vaulter\Mail\Http\MailProblemResponder;
use Vaulter\Mail\Operations\MailOperations;

final readonly class MailAccountController
{
    public function __construct(
        private MailActorResolver $actors,
        private MailProblemResponder $responder,
        private MailOperations $operations,
    ) {}

    public function index(Request $request): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request): JsonResponse {
            $actor = $this->actors->resolve($request);

            return new JsonResponse(['data' => $this->operations->listAccounts($actor)], 200);
        });
    }

    public function store(Request $request): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request): JsonResponse {
            $body = $this->responder->decodeJsonBody($request);
            $workspace = is_string($body['workspace_id'] ?? null) ? $body['workspace_id'] : null;
            $actor = $this->actors->resolve($request, $workspace);

            return new JsonResponse(['data' => $this->operations->registerAccount($actor, $body)], 201);
        });
    }

    public function destroy(Request $request, string $account): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request, $account): JsonResponse {
            $actor = $this->actors->resolve($request);

            return new JsonResponse(['data' => $this->operations->disconnectAccount($actor, $account)], 200);
        });
    }

    public function sync(Request $request, string $account): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request, $account): JsonResponse {
            $body = $this->responder->decodeJsonBody($request);
            $actor = $this->actors->resolve($request);

            return new JsonResponse(['data' => $this->operations->syncPage($actor, $account, $body)], 200);
        });
    }
}

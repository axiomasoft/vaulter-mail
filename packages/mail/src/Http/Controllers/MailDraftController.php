<?php

declare(strict_types=1);

namespace Vaulter\Mail\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Vaulter\Mail\Http\MailActorResolver;
use Vaulter\Mail\Http\MailProblemResponder;
use Vaulter\Mail\Operations\MailDraftOperations;

final readonly class MailDraftController
{
    public function __construct(
        private MailActorResolver $actors,
        private MailProblemResponder $responder,
        private MailDraftOperations $drafts,
    ) {}

    public function index(Request $request): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request): JsonResponse {
            $actor = $this->actors->resolve($request);

            return new JsonResponse(['data' => $this->drafts->listDrafts($actor)], 200);
        });
    }

    public function store(Request $request): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request): JsonResponse {
            $body = $this->responder->decodeJsonBody($request);
            $actor = $this->actors->resolve($request);
            $created = $this->drafts->createDraft($actor, $body);
            $etag = is_string($created['etag'] ?? null) ? $created['etag'] : null;

            $response = new JsonResponse(['data' => $created], 201);
            if ($etag !== null) {
                $response->headers->set('ETag', $etag);
            }

            return $response;
        });
    }

    public function update(Request $request, string $draft): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request, $draft): JsonResponse {
            $body = $this->responder->decodeJsonBody($request);
            $actor = $this->actors->resolve($request);
            $ifMatch = $request->header('If-Match') ?? $request->header('X-Vaulter-If-Match');
            $updated = $this->drafts->updateDraft($actor, $draft, is_string($ifMatch) ? $ifMatch : null, $body);
            $etag = is_string($updated['etag'] ?? null) ? $updated['etag'] : null;

            $response = new JsonResponse(['data' => $updated], 200);
            if ($etag !== null) {
                $response->headers->set('ETag', $etag);
            }

            return $response;
        });
    }

    public function destroy(Request $request, string $draft): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request, $draft): JsonResponse {
            $actor = $this->actors->resolve($request);

            return new JsonResponse(['data' => $this->drafts->deleteDraft($actor, $draft)], 200);
        });
    }

    public function send(Request $request, string $draft): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request, $draft): JsonResponse {
            $body = $this->responder->decodeJsonBody($request);
            $actor = $this->actors->resolve($request);

            $headerKey = $request->header('Idempotency-Key');
            $idempotencyKey = is_string($headerKey) && trim($headerKey) !== ''
                ? trim($headerKey)
                : (is_string($body['idempotency_key'] ?? null) ? trim($body['idempotency_key']) : '');

            $confirmedRaw = is_array($body['confirmed_recipients'] ?? null) ? $body['confirmed_recipients'] : [];
            $confirmed = [];
            foreach ($confirmedRaw as $item) {
                if (is_string($item)) {
                    $confirmed[] = $item;
                }
            }

            $outbox = $this->drafts->sendDraft($actor, $draft, $idempotencyKey, $confirmed);

            return new JsonResponse(['data' => $outbox], 200);
        });
    }
}

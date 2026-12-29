<?php

declare(strict_types=1);

namespace Vaulter\Mail\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Vaulter\Mail\Exceptions\MailProblemException;
use Vaulter\Mail\Http\MailActorResolver;
use Vaulter\Mail\Http\MailProblemResponder;
use Vaulter\Mail\Operations\MailOperations;

final readonly class MailAttachmentController
{
    public function __construct(
        private MailActorResolver $actors,
        private MailProblemResponder $responder,
        private MailOperations $operations,
    ) {}

    public function createHandle(Request $request, string $account, string $attachment): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request, $account, $attachment): JsonResponse {
            $body = $this->responder->decodeJsonBody($request);
            $actor = $this->actors->resolve($request);

            $ttl = null;
            if (array_key_exists('ttl_seconds', $body)) {
                if (!is_int($body['ttl_seconds'])) {
                    throw new MailProblemException('invalid_ttl', 422, 'Field "ttl_seconds" must be an integer.');
                }
                $ttl = $body['ttl_seconds'];
            }

            $handle = $this->operations->createAttachmentHandle($actor, $account, $attachment, $ttl);

            return new JsonResponse(['data' => $handle], 201);
        });
    }

    public function saveToDrive(Request $request): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request): JsonResponse {
            $body = $this->responder->decodeJsonBody($request);
            $actor = $this->actors->resolve($request);

            $headerKey = $request->header('Idempotency-Key');
            if (!is_string($body['operation_id'] ?? null) || trim($body['operation_id']) === '') {
                if (is_string($headerKey) && trim($headerKey) !== '') {
                    $body['operation_id'] = trim($headerKey);
                }
            }

            $receipt = $this->operations->saveAttachmentToDrive($actor, $body);
            $status = ($receipt['status'] ?? '') === 'committed' ? 201 : 200;

            return new JsonResponse(['data' => $receipt], $status);
        });
    }

    public function showReceipt(Request $request, string $operationId): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request, $operationId): JsonResponse {
            $actor = $this->actors->resolve($request);

            return new JsonResponse(['data' => $this->operations->getReceipt($actor, $operationId)], 200);
        });
    }
}

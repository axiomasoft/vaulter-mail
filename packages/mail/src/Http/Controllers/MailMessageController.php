<?php

declare(strict_types=1);

namespace Vaulter\Mail\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Vaulter\Mail\Exceptions\MailProblemException;
use Vaulter\Mail\Http\MailActorResolver;
use Vaulter\Mail\Http\MailProblemResponder;
use Vaulter\Mail\Operations\MailOperations;

final readonly class MailMessageController
{
    public function __construct(
        private MailActorResolver $actors,
        private MailProblemResponder $responder,
        private MailOperations $operations,
    ) {}

    public function folders(Request $request, string $account): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request, $account): JsonResponse {
            $actor = $this->actors->resolve($request);

            return new JsonResponse(['data' => $this->operations->listFolders($actor, $account)], 200);
        });
    }

    public function threads(Request $request, string $account): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request, $account): JsonResponse {
            $actor = $this->actors->resolve($request);

            return new JsonResponse(['data' => $this->operations->listThreads($actor, $account)], 200);
        });
    }

    public function index(Request $request, string $account): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request, $account): JsonResponse {
            $actor = $this->actors->resolve($request);

            $q = $request->query('q');
            $folderId = $request->query('folder_id');
            $threadId = $request->query('thread_id');
            $unreadRaw = $request->query('unread');
            $pageRaw = $request->query('page', '1');
            $perPageRaw = $request->query('per_page', '25');

            if (!is_string($pageRaw) || !ctype_digit($pageRaw) || (int) $pageRaw < 1) {
                throw new MailProblemException('invalid_query', 422, 'Query parameter "page" must be a positive integer.');
            }
            if (!is_string($perPageRaw) || !ctype_digit($perPageRaw) || (int) $perPageRaw < 1 || (int) $perPageRaw > 100) {
                throw new MailProblemException('invalid_query', 422, 'Query parameter "per_page" must be between 1 and 100.');
            }

            $unread = null;
            if (is_string($unreadRaw) && $unreadRaw !== '') {
                $lower = strtolower($unreadRaw);
                if ($lower === 'true' || $lower === '1') {
                    $unread = true;
                } elseif ($lower === 'false' || $lower === '0') {
                    $unread = false;
                } else {
                    throw new MailProblemException('invalid_query', 422, 'Query parameter "unread" must be a boolean.');
                }
            }

            $result = $this->operations->listMessages($actor, $account, [
                'q' => is_string($q) ? $q : null,
                'folder_id' => is_string($folderId) ? $folderId : null,
                'thread_id' => is_string($threadId) ? $threadId : null,
                'unread' => $unread,
                'page' => (int) $pageRaw,
                'per_page' => (int) $perPageRaw,
            ]);

            return new JsonResponse($result, 200);
        });
    }

    public function show(Request $request, string $account, string $message): JsonResponse
    {
        return $this->responder->respond($request, function () use ($request, $account, $message): JsonResponse {
            $actor = $this->actors->resolve($request);

            return new JsonResponse(['data' => $this->operations->getMessage($actor, $account, $message)], 200);
        });
    }
}

<?php

declare(strict_types=1);

namespace Vaulter\Mail\Http;

use Closure;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Str;
use stdClass;
use Symfony\Component\HttpFoundation\Response;
use Throwable;
use Vaulter\Mail\Configuration\MailOptions;
use Vaulter\Mail\Exceptions\MailProblemException;

/**
 * Wraps Vaulter Mail HTTP controller execution with strict body-size limits (413),
 * RFC 9457 `application/problem+json` error envelopes with redacted `meta`,
 * `Cache-Control: private, no-store`, and `X-Vaulter-Api-Version: 1`.
 */
final readonly class MailProblemResponder
{
    /** @var array<string, true> */
    private const array FORBIDDEN_META_KEYS = [
        'secret' => true,
        'secret_ref' => true,
        'password' => true,
        'token' => true,
        'sql' => true,
        'trace' => true,
        'file' => true,
        'line' => true,
        'path' => true,
        'tenant_id' => true,
    ];

    public function __construct(private MailOptions $options) {}

    /**
     * @param Closure(): JsonResponse $callback
     */
    public function respond(Request $request, Closure $callback): JsonResponse
    {
        try {
            $response = $callback();
        } catch (MailProblemException $e) {
            $response = $this->problem($request, $e->status, $e->problemCode, $e->detail, $e->retryable, $e->meta);
        } catch (Throwable) {
            $response = $this->problem($request, 500, 'internal_error', 'An unexpected error occurred while processing the mail request.', 'with_backoff', []);
        }

        $response->headers->set('Cache-Control', 'private, no-store');
        $response->headers->set('X-Vaulter-Api-Version', '1');

        return $response;
    }

    /**
     * Enforce strict raw request body size limit and decode JSON object safely.
     *
     * @return array<string, mixed>
     */
    public function decodeJsonBody(Request $request): array
    {
        $raw = $request->getContent();
        if (strlen($raw) > $this->options->maxRequestBytes) {
            throw new MailProblemException(
                'payload_too_large',
                413,
                sprintf('Request body exceeds maximum allowed size of %d bytes.', $this->options->maxRequestBytes),
            );
        }

        if (trim($raw) === '') {
            return [];
        }

        try {
            $decoded = json_decode($raw, true, 64, JSON_THROW_ON_ERROR);
        } catch (Throwable) {
            throw new MailProblemException('invalid_json', 422, 'Request body must be valid JSON.');
        }

        if (!is_array($decoded)) {
            throw new MailProblemException('invalid_json', 422, 'Request body must be a JSON object.');
        }

        $out = [];
        foreach ($decoded as $k => $v) {
            if (is_string($k)) {
                $out[$k] = $v;
            }
        }

        return $out;
    }

    /**
     * @param array<string, mixed> $meta
     */
    private function problem(
        Request $request,
        int $status,
        string $code,
        string $detail,
        string $retryable,
        array $meta,
    ): JsonResponse {
        $requestId = $request->header('X-Correlation-Id');
        $resolvedRequestId = is_string($requestId) && trim($requestId) !== '' ? trim($requestId) : (string) Str::uuid7();
        $redactedMeta = $this->redactMeta($meta);

        $response = new JsonResponse(
            data: [
                'type' => 'https://vaulter.dev/errors/'.$code,
                'title' => Response::$statusTexts[$status] ?? 'Error',
                'status' => $status,
                'code' => $code,
                'detail' => $detail,
                'retryable' => $retryable,
                'request_id' => $resolvedRequestId,
                'meta' => $redactedMeta === [] ? new stdClass : $redactedMeta,
            ],
            status: $status,
        );
        $response->headers->set('Content-Type', 'application/problem+json');

        return $response;
    }

    /**
     * @param  array<string, mixed> $meta
     * @return array<string, mixed>
     */
    private function redactMeta(array $meta): array
    {
        $clean = [];
        foreach ($meta as $key => $value) {
            if (isset(self::FORBIDDEN_META_KEYS[strtolower($key)])) {
                continue;
            }
            if (is_array($value)) {
                $nested = [];
                foreach ($value as $nk => $nv) {
                    if (is_string($nk)) {
                        $nested[$nk] = $nv;
                    }
                }
                $clean[$key] = $this->redactMeta($nested);
            } else {
                $clean[$key] = $value;
            }
        }

        return $clean;
    }
}

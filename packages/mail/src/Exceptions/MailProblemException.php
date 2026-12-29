<?php

declare(strict_types=1);

namespace Vaulter\Mail\Exceptions;

use Packman\Attributes\Api;
use RuntimeException;

#[Api(since: '1.0')]
final class MailProblemException extends RuntimeException
{
    /**
     * @param array<string, mixed> $meta
     */
    public function __construct(
        public readonly string $problemCode,
        public readonly int $status,
        public readonly string $detail,
        public readonly string $retryable = 'never',
        public readonly array $meta = [],
    ) {
        parent::__construct($detail, $status);
    }
}

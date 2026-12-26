<?php

declare(strict_types=1);

namespace Vaulter\Mail\Data;

use Packman\Attributes\Api;

#[Api(since: '1.0')]
final readonly class ScanVerdict
{
    /**
     * @param 'clean'|'infected'|'error' $status
     */
    public function __construct(
        public string $status,
        public ?string $reason = null,
    ) {}

    public static function clean(): self
    {
        return new self('clean');
    }

    public static function infected(string $reason): self
    {
        return new self('infected', $reason);
    }

    public static function error(string $reason): self
    {
        return new self('error', $reason);
    }

    public function isClean(): bool
    {
        return $this->status === 'clean';
    }
}

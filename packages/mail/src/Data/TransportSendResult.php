<?php

declare(strict_types=1);

namespace Vaulter\Mail\Data;

use Packman\Attributes\Api;

#[Api(since: '1.0')]
final readonly class TransportSendResult
{
    /**
     * @param 'sent'|'failed'|'unknown_outcome' $state
     */
    public function __construct(
        public string $state,
        public ?string $providerMessageId = null,
        public ?string $errorCode = null,
        public ?string $errorDetail = null,
    ) {}

    public static function sent(string $providerMessageId): self
    {
        return new self(state: 'sent', providerMessageId: $providerMessageId);
    }

    public static function failed(string $errorCode, string $errorDetail): self
    {
        return new self(state: 'failed', errorCode: $errorCode, errorDetail: $errorDetail);
    }

    public static function unknownOutcome(string $errorDetail): self
    {
        return new self(state: 'unknown_outcome', errorCode: 'transport_unknown_outcome', errorDetail: $errorDetail);
    }
}

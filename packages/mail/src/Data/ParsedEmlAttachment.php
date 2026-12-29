<?php

declare(strict_types=1);

namespace Vaulter\Mail\Data;

use Packman\Attributes\Api;

#[Api(since: '1.0')]
final readonly class ParsedEmlAttachment
{
    public function __construct(
        public string $externalId,
        public string $filename,
        public string $declaredMime,
        public ?string $contentId,
        public bool $isInline,
        public int $sizeBytes,
        public string $sha256,
        public string $bytes,
    ) {}
}

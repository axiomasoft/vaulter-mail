<?php

declare(strict_types=1);

namespace Vaulter\Mail\Data;

use Packman\Attributes\Api;

#[Api(since: '1.0')]
final readonly class AttachmentProbe
{
    public function __construct(
        public string $filename,
        public string $declaredMime,
        public string $sniffedMime,
        public string $verifiedMime,
        public bool $signatureMatched,
        public bool $mimeMismatch,
        public bool $dangerous,
        public bool $canOpenInPdfViewer,
        public ?string $reason = null,
    ) {}
}

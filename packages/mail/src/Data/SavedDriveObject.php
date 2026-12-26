<?php

declare(strict_types=1);

namespace Vaulter\Mail\Data;

use Packman\Attributes\Api;

#[Api(since: '1.0')]
final readonly class SavedDriveObject
{
    public function __construct(
        public string $driveId,
        public ?string $targetFolderId,
        public string $targetNodeId,
        public string $filename,
        public string $verifiedMime,
        public string $sha256,
        public int $sizeBytes,
    ) {}
}

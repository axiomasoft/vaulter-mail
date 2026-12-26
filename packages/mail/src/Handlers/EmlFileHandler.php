<?php

declare(strict_types=1);

namespace Vaulter\Mail\Handlers;

use Override;
use Packman\Attributes\Api;
use Vaulter\Drive\Contracts\Handlers\FileHandler;
use Vaulter\Drive\ValueObjects\Handlers\ContentCapabilities;
use Vaulter\Drive\ValueObjects\Handlers\FileDescriptor;
use Vaulter\Drive\ValueObjects\Handlers\ViewerDescriptor;

/**
 * Vaulter Drive FileHandler for RFC 5322 `.eml` (`message/rfc822`) files.
 */
#[Api(since: '1.0')]
final class EmlFileHandler implements FileHandler
{
    public const string KEY = 'vaulter/mail';

    public const int PRIORITY = 90;

    #[Override]
    public function key(): string
    {
        return self::KEY;
    }

    /** @return list<string> */
    #[Override]
    public function mimeTypes(): array
    {
        return ['message/rfc822'];
    }

    /** @return list<string> */
    #[Override]
    public function extensions(): array
    {
        return ['eml'];
    }

    #[Override]
    public function priority(): int
    {
        return self::PRIORITY;
    }

    #[Override]
    public function capabilities(FileDescriptor $file): ContentCapabilities
    {
        return new ContentCapabilities(
            editable: false,
            previewable: true,
            downloadable: true,
            thumbnailable: false,
            collaborative: false,
        );
    }

    #[Override]
    public function viewer(FileDescriptor $file): ViewerDescriptor
    {
        return new ViewerDescriptor(
            key: self::KEY,
            props: [
                'mode' => 'read-only',
                'sandbox' => '',
                'referrer_policy' => 'no-referrer',
                'block_remote_images' => true,
            ],
        );
    }
}

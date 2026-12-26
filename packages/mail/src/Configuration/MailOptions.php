<?php

declare(strict_types=1);

namespace Vaulter\Mail\Configuration;

use Illuminate\Contracts\Config\Repository;
use Packman\Attributes\Api;

#[Api(since: '1.0')]
final readonly class MailOptions
{
    public function __construct(
        public string $prefix = 'api/vaulter-mail/v1',
        public bool $composeEnabled = false,
        public int $maxRequestBytes = 2 * 1024 * 1024,
        public int $maxPageSize = 100,
        public int $maxAttachmentBytes = 50 * 1024 * 1024,
        public int $maxHtmlBytes = 4 * 1024 * 1024,
        public int $maxHtmlNodes = 50_000,
        public int $maxHtmlDepth = 128,
        public int $maxInlineImageBytes = 512 * 1024,
        public int $handleTtlSeconds = 300,
        public int $maxHandleTtlSeconds = 3600,
        public bool $allowSafeInlineDataImages = false,
        public ?string $blobDisk = null,
        public string $dedupScope = 'tenant',
    ) {}

    public static function fromConfig(Repository $config): self
    {
        $prefix = $config->get('vaulter-mail.prefix', 'api/vaulter-mail/v1');
        $disk = $config->get('vaulter-mail.blob_disk');
        $dedupScope = $config->get('vaulter-mail.dedup_scope', 'tenant');

        return new self(
            prefix: is_string($prefix) && $prefix !== '' ? $prefix : 'api/vaulter-mail/v1',
            composeEnabled: (bool) $config->get('vaulter-mail.compose_enabled', false),
            maxRequestBytes: max(1024, self::intValue($config->get('vaulter-mail.max_request_bytes', 2 * 1024 * 1024), 2 * 1024 * 1024)),
            maxPageSize: max(1, min(1000, self::intValue($config->get('vaulter-mail.max_page_size', 100), 100))),
            maxAttachmentBytes: max(1, self::intValue($config->get('vaulter-mail.max_attachment_bytes', 50 * 1024 * 1024), 50 * 1024 * 1024)),
            maxHtmlBytes: max(1024, self::intValue($config->get('vaulter-mail.max_html_bytes', 4 * 1024 * 1024), 4 * 1024 * 1024)),
            maxHtmlNodes: max(100, self::intValue($config->get('vaulter-mail.max_html_nodes', 50_000), 50_000)),
            maxHtmlDepth: max(8, self::intValue($config->get('vaulter-mail.max_html_depth', 128), 128)),
            maxInlineImageBytes: max(1024, self::intValue($config->get('vaulter-mail.max_inline_image_bytes', 512 * 1024), 512 * 1024)),
            handleTtlSeconds: max(1, self::intValue($config->get('vaulter-mail.handle_ttl_seconds', 300), 300)),
            maxHandleTtlSeconds: max(1, self::intValue($config->get('vaulter-mail.max_handle_ttl_seconds', 3600), 3600)),
            allowSafeInlineDataImages: (bool) $config->get('vaulter-mail.allow_safe_inline_data_images', false),
            blobDisk: is_string($disk) && $disk !== '' ? $disk : null,
            dedupScope: is_string($dedupScope) && in_array($dedupScope, ['tenant', 'drive', 'off'], true) ? $dedupScope : 'tenant',
        );
    }

    private static function intValue(mixed $value, int $fallback): int
    {
        if (is_int($value)) {
            return $value;
        }
        if (is_string($value) && ctype_digit($value)) {
            return (int) $value;
        }

        return $fallback;
    }
}

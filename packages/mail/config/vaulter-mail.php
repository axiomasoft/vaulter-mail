<?php

declare(strict_types=1);

return [
    'prefix' => env('VAULTER_MAIL_PREFIX', 'api/vaulter-mail/v1'),
    'compose_enabled' => (bool) env('VAULTER_MAIL_COMPOSE_ENABLED', false),
    'max_request_bytes' => (int) env('VAULTER_MAIL_MAX_REQUEST_BYTES', 2 * 1024 * 1024),
    'max_page_size' => (int) env('VAULTER_MAIL_MAX_PAGE_SIZE', 100),
    'max_attachment_bytes' => (int) env('VAULTER_MAIL_MAX_ATTACHMENT_BYTES', 50 * 1024 * 1024),
    'max_html_bytes' => (int) env('VAULTER_MAIL_MAX_HTML_BYTES', 4 * 1024 * 1024),
    'max_html_nodes' => (int) env('VAULTER_MAIL_MAX_HTML_NODES', 50_000),
    'max_html_depth' => (int) env('VAULTER_MAIL_MAX_HTML_DEPTH', 128),
    'max_inline_image_bytes' => (int) env('VAULTER_MAIL_MAX_INLINE_IMAGE_BYTES', 512 * 1024),
    'handle_ttl_seconds' => (int) env('VAULTER_MAIL_HANDLE_TTL_SECONDS', 300),
    'max_handle_ttl_seconds' => (int) env('VAULTER_MAIL_MAX_HANDLE_TTL_SECONDS', 3600),
    'allow_safe_inline_data_images' => (bool) env('VAULTER_MAIL_ALLOW_SAFE_INLINE_DATA_IMAGES', false),
    'blob_disk' => env('VAULTER_MAIL_BLOB_DISK'),
    'dedup_scope' => env('VAULTER_MAIL_DEDUP_SCOPE', 'tenant'),
];

<?php

declare(strict_types=1);

namespace Vaulter\Mail\Data;

use Packman\Attributes\Api;

#[Api(since: '1.0')]
final readonly class ParsedEml
{
    /**
     * @param array<string, list<string>> $headers
     * @param list<string>                $references
     * @param list<string>                $to
     * @param list<string>                $cc
     * @param list<ParsedEmlAttachment>   $attachments
     */
    public function __construct(
        public array $headers,
        public ?string $rfcMessageId,
        public ?string $inReplyTo,
        public array $references,
        public string $threadKey,
        public string $subject,
        public string $from,
        public array $to,
        public array $cc,
        public ?string $sentAt,
        public string $textBody,
        public string $rawHtmlBody,
        public SanitizedHtmlResult $htmlPreview,
        public array $attachments,
        public bool $truncated,
    ) {}
}

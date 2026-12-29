<?php

declare(strict_types=1);

namespace Vaulter\Mail\Parsers;

use DateTimeImmutable;
use Packman\Attributes\Api;
use Throwable;
use Vaulter\Mail\Data\ParsedEml;
use Vaulter\Mail\Data\ParsedEmlAttachment;
use Vaulter\Mail\Exceptions\MailProblemException;
use Vaulter\Mail\Sanitization\MailHtmlSanitizer;

#[Api(since: '1.0')]
final readonly class EmlParser
{
    public const int DEFAULT_MAX_BYTES = 25 * 1024 * 1024;

    public const int DEFAULT_MAX_PARTS = 64;

    public const int DEFAULT_MAX_DEPTH = 12;

    public const int DEFAULT_MAX_HEADERS = 256;

    public function __construct(
        private MailHtmlSanitizer $sanitizer = new MailHtmlSanitizer,
        private int $maxBytes = self::DEFAULT_MAX_BYTES,
        private int $maxParts = self::DEFAULT_MAX_PARTS,
        private int $maxDepth = self::DEFAULT_MAX_DEPTH,
        private int $maxHeaders = self::DEFAULT_MAX_HEADERS,
    ) {}

    public function parse(string $rawEml): ParsedEml
    {
        if (strlen($rawEml) > $this->maxBytes) {
            throw new MailProblemException(
                'payload_too_large',
                413,
                sprintf('EML payload (%d bytes) exceeds limit (%d bytes).', strlen($rawEml), $this->maxBytes),
            );
        }

        [$headerBlock, $body] = self::splitHeaderAndBody($rawEml);
        $headers = $this->parseHeaders($headerBlock);

        /** @var list<string> $textParts */
        $textParts = [];
        /** @var list<string> $htmlParts */
        $htmlParts = [];
        /** @var list<ParsedEmlAttachment> $attachments */
        $attachments = [];
        $partCount = 0;
        $truncated = false;

        $this->walkEntity($headers, $body, 1, $partCount, $truncated, $textParts, $htmlParts, $attachments);

        $rawHtmlBody = implode("\n", $htmlParts);
        $htmlPreview = $this->sanitizer->sanitize($rawHtmlBody);
        $textBody = $textParts !== [] ? implode("\n", $textParts) : $htmlPreview->plainText;

        $rfcMessageId = self::normalizeMessageId($headers['message-id'][0] ?? null);
        $inReplyTo = self::normalizeMessageId($headers['in-reply-to'][0] ?? null);
        $references = self::extractMessageIds($headers['references'] ?? []);
        $threadKey = $references[0] ?? $inReplyTo ?? $rfcMessageId ?? ('eml-sha256:'.substr(hash('sha256', $rawEml), 0, 24));

        $subject = self::decodeRfc2047($headers['subject'][0] ?? '');
        $from = self::decodeRfc2047($headers['from'][0] ?? '');
        $to = self::parseAddressList($headers['to'] ?? []);
        $cc = self::parseAddressList($headers['cc'] ?? []);

        $rawDate = $headers['date'][0] ?? null;
        $sentAt = null;
        if (is_string($rawDate) && trim($rawDate) !== '') {
            try {
                $sentAt = new DateTimeImmutable($rawDate)->format(DATE_ATOM);
            } catch (Throwable) {
                $sentAt = trim($rawDate);
            }
        }

        return new ParsedEml(
            headers: $headers,
            rfcMessageId: $rfcMessageId,
            inReplyTo: $inReplyTo,
            references: $references,
            threadKey: $threadKey,
            subject: $subject,
            from: $from,
            to: $to,
            cc: $cc,
            sentAt: $sentAt,
            textBody: $textBody,
            rawHtmlBody: $rawHtmlBody,
            htmlPreview: $htmlPreview,
            attachments: $attachments,
            truncated: $truncated,
        );
    }

    public static function decodeRfc2047(string $input): string
    {
        $collapsed = preg_replace('/(\?=)[ \t]+(=\?)/', '$1$2', $input);
        $source = is_string($collapsed) ? $collapsed : $input;

        $decoded = preg_replace_callback(
            '/=\?([^?\s]+)\?([bBqQ])\?([^?]*)\?=/',
            static function (array $matches): string {
                $charset = $matches[1];
                $encoding = strtoupper($matches[2]);
                $text = $matches[3];

                if ($encoding === 'B') {
                    $raw = base64_decode($text, true);
                    if (!is_string($raw)) {
                        return $matches[0];
                    }

                    return self::toUtf8($raw, $charset);
                }

                $raw = quoted_printable_decode(str_replace('_', ' ', $text));

                return self::toUtf8($raw, $charset);
            },
            $source,
        );

        return is_string($decoded) ? $decoded : $source;
    }

    /**
     * @param array<string, list<string>> $entityHeaders
     * @param list<string>                $textParts
     * @param list<string>                $htmlParts
     * @param list<ParsedEmlAttachment>   $attachments
     */
    private function walkEntity(
        array $entityHeaders,
        string $entityBody,
        int $depth,
        int &$partCount,
        bool &$truncated,
        array &$textParts,
        array &$htmlParts,
        array &$attachments,
    ): void {
        if ($depth > $this->maxDepth || $partCount >= $this->maxParts) {
            $truncated = true;

            return;
        }
        $partCount++;

        $ctRaw = $entityHeaders['content-type'][0] ?? 'text/plain; charset=utf-8';
        $cdRaw = $entityHeaders['content-disposition'][0] ?? '';
        $cteRaw = $entityHeaders['content-transfer-encoding'][0] ?? '7bit';
        $cidRaw = $entityHeaders['content-id'][0] ?? null;

        [$mime, $ctParams] = self::parseParameterizedHeader($ctRaw);
        [$disp, $cdParams] = self::parseParameterizedHeader($cdRaw);
        $mime = $mime !== '' ? $mime : 'text/plain';
        $charset = $ctParams['charset'] ?? 'utf-8';

        if (str_starts_with($mime, 'multipart/')) {
            $boundary = $ctParams['boundary'] ?? '';
            if ($boundary === '') {
                return;
            }
            foreach (self::splitMultipartBody($entityBody, $boundary) as $subPart) {
                if ($partCount >= $this->maxParts) {
                    $truncated = true;
                    break;
                }
                [$subHeaderBlock, $subBody] = self::splitHeaderAndBody($subPart);
                $this->walkEntity(
                    $this->parseHeaders($subHeaderBlock),
                    $subBody,
                    $depth + 1,
                    $partCount,
                    $truncated,
                    $textParts,
                    $htmlParts,
                    $attachments,
                );
            }

            return;
        }

        $filename = self::extractFilename($cdParams, $ctParams);
        $contentId = is_string($cidRaw) ? trim(trim($cidRaw), '<>') : null;
        if ($contentId === '') {
            $contentId = null;
        }

        $isAttachment = $disp === 'attachment'
            || $filename !== null
            || ($disp === 'inline' && $contentId !== null && !str_starts_with($mime, 'text/'))
            || ($mime !== 'text/plain' && $mime !== 'text/html');

        $bytes = self::decodeTransferEncoding($entityBody, $cteRaw);

        if ($isAttachment) {
            $index = count($attachments) + 1;
            $attachments[] = new ParsedEmlAttachment(
                externalId: 'part-'.$index,
                filename: $filename ?? ('attachment-'.$index),
                declaredMime: $mime,
                contentId: $contentId,
                isInline: $disp === 'inline' || $contentId !== null,
                sizeBytes: strlen($bytes),
                sha256: hash('sha256', $bytes),
                bytes: $bytes,
            );

            return;
        }

        $text = self::toUtf8($bytes, $charset);
        if ($mime === 'text/html') {
            $htmlParts[] = $text;
        } else {
            $textParts[] = $text;
        }
    }

    /** @return array{0: string, 1: string} */
    private static function splitHeaderAndBody(string $raw): array
    {
        $crlf = strpos($raw, "\r\n\r\n");
        $lf = strpos($raw, "\n\n");

        if ($crlf !== false && ($lf === false || $crlf < $lf)) {
            return [substr($raw, 0, $crlf), substr($raw, $crlf + 4)];
        }
        if ($lf !== false) {
            return [substr($raw, 0, $lf), substr($raw, $lf + 2)];
        }

        return [$raw, ''];
    }

    /** @return array<string, list<string>> */
    private function parseHeaders(string $headerBlock): array
    {
        $lines = preg_split('/\r?\n/', $headerBlock);
        if (!is_array($lines)) {
            return [];
        }

        /** @var list<string> $unfolded */
        $unfolded = [];
        foreach ($lines as $line) {
            if ($line === '') {
                continue;
            }
            if ((str_starts_with($line, ' ') || str_starts_with($line, "\t")) && $unfolded !== []) {
                $last = count($unfolded) - 1;
                $unfolded[$last] .= ' '.trim($line);
            } else {
                if (count($unfolded) >= $this->maxHeaders) {
                    break;
                }
                $unfolded[] = $line;
            }
        }

        /** @var array<string, list<string>> $map */
        $map = [];
        foreach ($unfolded as $entry) {
            $colon = strpos($entry, ':');
            if ($colon === false || $colon <= 0) {
                continue;
            }
            $name = strtolower(trim(substr($entry, 0, $colon)));
            $value = trim(substr($entry, $colon + 1));
            if ($name === '') {
                continue;
            }
            $map[$name][] = $value;
        }

        return $map;
    }

    /** @return array{0: string, 1: array<string, string>} */
    private static function parseParameterizedHeader(string $raw): array
    {
        $segments = [];
        $current = '';
        $inQuotes = false;
        $escape = false;
        $len = strlen($raw);

        for ($i = 0; $i < $len; $i++) {
            $ch = $raw[$i];
            if ($escape) {
                $current .= $ch;
                $escape = false;

                continue;
            }
            if ($ch === '\\' && $inQuotes) {
                $escape = true;

                continue;
            }
            if ($ch === '"') {
                $inQuotes = !$inQuotes;

                continue;
            }
            if ($ch === ';' && !$inQuotes) {
                $segments[] = trim($current);
                $current = '';

                continue;
            }
            $current .= $ch;
        }
        if (trim($current) !== '') {
            $segments[] = trim($current);
        }

        $value = strtolower($segments[0] ?? '');
        $params = [];
        $count = count($segments);
        for ($i = 1; $i < $count; $i++) {
            $eq = strpos($segments[$i], '=');
            if ($eq === false || $eq <= 0) {
                continue;
            }
            $k = strtolower(trim(substr($segments[$i], 0, $eq)));
            $v = trim(substr($segments[$i], $eq + 1));
            $params[$k] = $v;
        }

        return [$value, $params];
    }

    /**
     * @param array<string, string> $cdParams
     * @param array<string, string> $ctParams
     */
    private static function extractFilename(array $cdParams, array $ctParams): ?string
    {
        $star = $cdParams['filename*'] ?? $ctParams['name*'] ?? null;
        if (is_string($star) && $star !== '') {
            if (preg_match("/^([^']*)'[^']*'(.*)$/", $star, $matches) === 1) {
                return self::toUtf8(rawurldecode($matches[2]), $matches[1] !== '' ? $matches[1] : 'UTF-8');
            }

            return self::decodeRfc2047($star);
        }
        $plain = $cdParams['filename'] ?? $ctParams['name'] ?? null;

        return is_string($plain) && $plain !== '' ? self::decodeRfc2047($plain) : null;
    }

    /** @return list<string> */
    private static function splitMultipartBody(string $body, string $boundary): array
    {
        $delimiter = '--'.$boundary;
        $closing = '--'.$boundary.'--';
        $lines = preg_split('/\r?\n/', $body);
        if (!is_array($lines)) {
            return [];
        }

        /** @var list<string> $parts */
        $parts = [];
        /** @var list<string>|null $current */
        $current = null;

        foreach ($lines as $line) {
            $trimmed = rtrim($line, " \t\r");
            if ($trimmed === $closing) {
                if ($current !== null) {
                    $parts[] = implode("\r\n", $current);
                }
                break;
            }
            if ($trimmed === $delimiter) {
                if ($current !== null) {
                    $parts[] = implode("\r\n", $current);
                }
                $current = [];

                continue;
            }
            if ($current !== null) {
                $current[] = $line;
            }
        }

        return $parts;
    }

    private static function decodeTransferEncoding(string $body, string $encoding): string
    {
        $normalized = strtolower(trim($encoding));
        if ($normalized === 'base64') {
            $cleaned = preg_replace('/[^A-Za-z0-9+\/=]/', '', $body);
            if (!is_string($cleaned) || $cleaned === '') {
                return '';
            }
            $decoded = base64_decode($cleaned, true);

            return is_string($decoded) ? $decoded : '';
        }
        if ($normalized === 'quoted-printable') {
            return quoted_printable_decode($body);
        }

        return $body;
    }

    /**
     * @param  list<string> $values
     * @return list<string>
     */
    private static function parseAddressList(array $values): array
    {
        $result = [];
        foreach ($values as $raw) {
            $decoded = self::decodeRfc2047($raw);
            $current = '';
            $inQuotes = false;
            $len = strlen($decoded);
            for ($i = 0; $i < $len; $i++) {
                $ch = $decoded[$i];
                if ($ch === '"') {
                    $inQuotes = !$inQuotes;
                    $current .= $ch;
                } elseif ($ch === ',' && !$inQuotes) {
                    $trimmed = trim($current);
                    if ($trimmed !== '') {
                        $result[] = $trimmed;
                    }
                    $current = '';
                } else {
                    $current .= $ch;
                }
            }
            $tail = trim($current);
            if ($tail !== '') {
                $result[] = $tail;
            }
        }

        return $result;
    }

    private static function normalizeMessageId(?string $raw): ?string
    {
        if ($raw === null || trim($raw) === '') {
            return null;
        }
        if (preg_match('/<([^<>\s]+)>/', $raw, $matches) === 1) {
            return trim($matches[1]);
        }

        return trim($raw);
    }

    /**
     * @param  list<string> $values
     * @return list<string>
     */
    private static function extractMessageIds(array $values): array
    {
        $ids = [];
        $seen = [];
        foreach ($values as $raw) {
            if (preg_match_all('/<([^<>\s]+)>/', $raw, $matches) > 0) {
                foreach ($matches[1] as $id) {
                    $trimmed = trim($id);
                    if ($trimmed !== '' && !isset($seen[$trimmed])) {
                        $seen[$trimmed] = true;
                        $ids[] = $trimmed;
                    }
                }
            }
        }

        return $ids;
    }

    private static function toUtf8(string $bytes, string $charset): string
    {
        $normalized = strtoupper(trim($charset));
        if (in_array($normalized, ['', 'UTF-8', 'UTF8', 'US-ASCII', 'ASCII'], true)) {
            return $bytes;
        }
        try {
            $converted = mb_convert_encoding($bytes, 'UTF-8', $normalized);

            return is_string($converted) ? $converted : $bytes;
        } catch (Throwable) {
            return $bytes;
        }
    }
}

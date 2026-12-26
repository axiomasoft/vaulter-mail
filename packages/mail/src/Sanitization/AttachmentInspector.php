<?php

declare(strict_types=1);

namespace Vaulter\Mail\Sanitization;

use Packman\Attributes\Api;
use Vaulter\Mail\Data\AttachmentProbe;
use Vaulter\Mail\Exceptions\MailProblemException;

#[Api(since: '1.0')]
final readonly class AttachmentInspector
{
    /** @var array<string, true> */
    private const array DANGEROUS_EXTENSIONS = [
        '.exe' => true, '.dll' => true, '.bat' => true, '.cmd' => true, '.com' => true,
        '.msi' => true, '.scr' => true, '.ps1' => true, '.sh' => true, '.bash' => true,
        '.zsh' => true, '.js' => true, '.mjs' => true, '.cjs' => true, '.jse' => true,
        '.vbs' => true, '.vbe' => true, '.wsf' => true, '.wsh' => true, '.hta' => true,
        '.jar' => true, '.lnk' => true, '.pif' => true, '.reg' => true,
        '.docm' => true, '.xlsm' => true, '.pptm' => true, '.dotm' => true, '.xltm' => true, '.potm' => true,
        '.html' => true, '.htm' => true, '.xhtml' => true, '.svg' => true, '.svgz' => true,
        '.app' => true, '.dmg' => true, '.pkg' => true, '.elf' => true, '.so' => true, '.dylib' => true,
    ];

    /** @var array<string, true> */
    private const array DANGEROUS_MIMES = [
        'application/x-elf' => true,
        'application/x-msdownload' => true,
        'application/x-dosexec' => true,
        'application/x-mach-binary' => true,
        'application/x-executable' => true,
        'application/x-sharedlib' => true,
        'application/x-ms-shortcut' => true,
        'application/hta' => true,
        'application/java-archive' => true,
        'text/x-shellscript' => true,
        'application/x-sh' => true,
        'application/javascript' => true,
        'text/javascript' => true,
        'application/ecmascript' => true,
        'text/html' => true,
        'application/xhtml+xml' => true,
        'image/svg+xml' => true,
        'application/vnd.ms-word.document.macroenabled.12' => true,
        'application/vnd.ms-excel.sheet.macroenabled.12' => true,
        'application/vnd.ms-powerpoint.presentation.macroenabled.12' => true,
    ];

    /** @var array<string, true> */
    private const array SAFE_ZIP_OOXML_MIMES = [
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document' => true,
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' => true,
        'application/vnd.openxmlformats-officedocument.presentationml.presentation' => true,
    ];

    /** @var array<string, true> */
    private const array SAFE_TEXT_DECLARED_MIMES = [
        'text/plain' => true,
        'text/csv' => true,
        'text/markdown' => true,
        'application/json' => true,
        'message/rfc822' => true,
        'application/octet-stream' => true,
    ];

    public function sanitizeFilename(string $rawFilename): string
    {
        if (str_contains($rawFilename, '/') || str_contains($rawFilename, '\\') || str_contains($rawFilename, "\0")) {
            throw new MailProblemException('invalid_filename', 422, 'Filename must not contain path separators or null bytes.');
        }

        $cleaned = preg_replace('/[\x00-\x1F\x7F]|\xE2\x80[\xAA-\xAE]|\xE2\x81[\xA6-\xA9]/', '', $rawFilename);
        $cleaned = is_string($cleaned) ? trim($cleaned) : '';

        if (in_array($cleaned, ['', '.', '..'], true) || str_contains($cleaned, '..')) {
            throw new MailProblemException('invalid_filename', 422, 'Filename contains invalid path traversal or is empty.');
        }

        if (strlen($cleaned) > 255) {
            throw new MailProblemException('invalid_filename', 422, 'Filename exceeds 255 byte limit.');
        }

        $ext = self::extensionOf($cleaned);
        if ($ext !== '' && isset(self::DANGEROUS_EXTENSIONS[$ext])) {
            throw new MailProblemException('invalid_filename', 422, sprintf('Dangerous attachment extension blocked (%s).', $ext));
        }

        return $cleaned;
    }

    public function probe(string $filename, string $declaredMime, string $bytes): AttachmentProbe
    {
        $normalizedDeclared = strtolower(trim(explode(';', $declaredMime)[0]));
        $sniffed = $this->sniffMime($bytes);
        $ext = self::extensionOf($filename);

        $dangerous = isset(self::DANGEROUS_MIMES[$sniffed])
            || isset(self::DANGEROUS_MIMES[$normalizedDeclared])
            || ($ext !== '' && isset(self::DANGEROUS_EXTENSIONS[$ext]));

        $pdfDeclaredOrExt = $normalizedDeclared === 'application/pdf' || $ext === '.pdf';
        $isRealPdf = $sniffed === 'application/pdf';

        $mimeMismatch = false;
        $reason = null;

        if ($pdfDeclaredOrExt && !$isRealPdf) {
            $mimeMismatch = true;
            $reason = sprintf('Declared PDF (%s) does not match magic bytes (%s).', $normalizedDeclared !== '' ? $normalizedDeclared : $ext, $sniffed);
        } elseif ($isRealPdf && $normalizedDeclared !== '' && $normalizedDeclared !== 'application/pdf') {
            $mimeMismatch = true;
            $reason = sprintf('PDF magic bytes conflict with declared MIME type "%s".', $normalizedDeclared);
        } elseif (in_array($normalizedDeclared, ['image/png', 'image/jpeg', 'image/gif', 'image/webp'], true) && $sniffed !== $normalizedDeclared) {
            $mimeMismatch = true;
            $reason = sprintf('Declared image MIME (%s) does not match magic bytes (%s).', $normalizedDeclared, $sniffed);
        } elseif ((str_starts_with($normalizedDeclared, 'text/plain') || $normalizedDeclared === 'application/pdf') && in_array($sniffed, ['text/html', 'image/svg+xml'], true)) {
            $mimeMismatch = true;
            $reason = sprintf('Declared MIME (%s) conflicts with active content signature (%s).', $normalizedDeclared, $sniffed);
        } elseif (isset(self::SAFE_ZIP_OOXML_MIMES[$normalizedDeclared]) && $sniffed !== 'application/zip') {
            $mimeMismatch = true;
            $reason = sprintf('Declared OOXML MIME (%s) does not match ZIP container signature (%s).', $normalizedDeclared, $sniffed);
        }

        if ($dangerous && $reason === null) {
            $reason = sprintf('Dangerous attachment type blocked (%s).', $ext !== '' ? $ext : $sniffed);
        }

        $verifiedMime = $sniffed;
        if ($sniffed === 'application/zip' && isset(self::SAFE_ZIP_OOXML_MIMES[$normalizedDeclared]) && !$dangerous) {
            $verifiedMime = $normalizedDeclared;
        } elseif ($sniffed === 'application/octet-stream' && isset(self::SAFE_TEXT_DECLARED_MIMES[$normalizedDeclared])) {
            $verifiedMime = $normalizedDeclared;
        }

        return new AttachmentProbe(
            filename: $filename,
            declaredMime: $normalizedDeclared,
            sniffedMime: $sniffed,
            verifiedMime: $verifiedMime,
            signatureMatched: !$mimeMismatch,
            mimeMismatch: $mimeMismatch,
            dangerous: $dangerous,
            canOpenInPdfViewer: $isRealPdf && $normalizedDeclared === 'application/pdf' && !$mimeMismatch && !$dangerous,
            reason: $reason,
        );
    }

    public function sniffMime(string $bytes): string
    {
        if (str_starts_with($bytes, '%PDF-')) {
            return 'application/pdf';
        }
        if (str_starts_with($bytes, "\x89PNG\r\n\x1a\n")) {
            return 'image/png';
        }
        if (str_starts_with($bytes, "\xff\xd8\xff")) {
            return 'image/jpeg';
        }
        if (str_starts_with($bytes, 'GIF87a') || str_starts_with($bytes, 'GIF89a')) {
            return 'image/gif';
        }
        if (strlen($bytes) >= 12 && str_starts_with($bytes, 'RIFF') && substr($bytes, 8, 4) === 'WEBP') {
            return 'image/webp';
        }
        if (str_starts_with($bytes, "PK\x03\x04") || str_starts_with($bytes, "PK\x05\x06") || str_starts_with($bytes, "PK\x07\x08")) {
            return 'application/zip';
        }
        if (str_starts_with($bytes, "\x7fELF")) {
            return 'application/x-elf';
        }
        if (str_starts_with($bytes, 'MZ')) {
            return 'application/x-msdownload';
        }
        if (
            str_starts_with($bytes, "\xfe\xed\xfa\xce")
            || str_starts_with($bytes, "\xfe\xed\xfa\xcf")
            || str_starts_with($bytes, "\xce\xfa\xed\xfe")
            || str_starts_with($bytes, "\xcf\xfa\xed\xfe")
            || str_starts_with($bytes, "\xca\xfe\xba\xbe")
            || str_starts_with($bytes, "\xbe\xba\xfe\xca")
        ) {
            return 'application/x-mach-binary';
        }
        if (str_starts_with($bytes, "\x4c\x00\x00\x00\x01\x14\x02\x00")) {
            return 'application/x-ms-shortcut';
        }
        if (str_starts_with($bytes, '#!')) {
            return 'text/x-shellscript';
        }

        $head = strtolower(ltrim(substr($bytes, 0, 512)));
        if (str_starts_with($head, '<svg') || (str_starts_with($head, '<?xml') && preg_match('/<svg[\s>]/i', $head) === 1)) {
            return 'image/svg+xml';
        }
        if (
            str_starts_with($head, '<!doctype html')
            || str_starts_with($head, '<html')
            || str_starts_with($head, '<script')
            || str_starts_with($head, '<head')
            || str_starts_with($head, '<body')
            || str_starts_with($head, '<iframe')
            || str_starts_with($head, '<object')
        ) {
            return 'text/html';
        }

        return 'application/octet-stream';
    }

    private static function extensionOf(string $filename): string
    {
        $trimmed = trim($filename);
        $dot = strrpos($trimmed, '.');
        if ($dot === false || $dot <= 0) {
            return '';
        }

        return strtolower(substr($trimmed, $dot));
    }
}

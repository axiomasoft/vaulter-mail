<?php

declare(strict_types=1);

use Vaulter\Mail\Exceptions\MailProblemException;
use Vaulter\Mail\Parsers\EmlParser;
use Vaulter\Mail\Sanitization\AttachmentInspector;
use Vaulter\Mail\Sanitization\MailHtmlSanitizer;

it('sanitizes hostile HTML, tracks blocked remote resources, decodes entities once, and validates raster inline images', function (): void {
    $sanitizer = new MailHtmlSanitizer;
    $raw = <<<'HTML'
<!doctype html>
<html>
<head>
  <title>HIDDEN TITLE</title>
  <style>body { background: url(https://css.tracker.test/bg.png); }</style>
  <link rel="stylesheet" href="https://css.tracker.test/ext.css">
</head>
<body background="https://body.tracker.test/px.gif">
  <p onclick="alert(1)" style="background:url(https://inline.tracker.test/a.png)">Hello &amp; Safe</p>
  <img src="https://img.tracker.test/pixel.gif" alt="px">
  <script>alert(1)</script>
  <svg><script>alert(2)</script></svg>
  <template><p>Hidden template</p></template>
  <a href="javascript:alert(3)">Plain Link</a>
</body>
</html>
HTML;

    $result = $sanitizer->sanitize($raw);

    expect($result->html)->not->toContain('tracker.test')
        ->and($result->html)->not->toContain('<script')
        ->and($result->html)->not->toContain('onclick')
        ->and($result->html)->not->toContain('HIDDEN TITLE')
        ->and($result->html)->not->toContain('Hidden template')
        ->and($result->html)->toContain('Hello &amp; Safe')
        ->and($result->html)->not->toContain('&amp;amp;')
        ->and($result->plainText)->toContain('Hello & Safe')
        ->and($result->plainText)->toContain('Plain Link')
        ->and($result->csp)->toContain("img-src 'none'")
        ->and(count($result->blockedRemoteImages))->toBeGreaterThanOrEqual(4);

    $png = "\x89PNG\r\n\x1a\n\x00\x00\x00\x0d";
    $validPngUri = 'data:image/png;base64,'.base64_encode($png);
    $svgUri = 'data:image/svg+xml;base64,'.base64_encode('<svg onload="alert(1)"/>');
    $inlineResult = $sanitizer->sanitize('<img src="'.$validPngUri.'" alt="ok"><img src="'.$svgUri.'" alt="bad">', true);

    expect($inlineResult->html)->toContain($validPngUri)
        ->and($inlineResult->html)->not->toContain('image/svg+xml')
        ->and($inlineResult->csp)->toContain('img-src data:');
});

it('blocks dangerous extensions, executables, Mach-O, HTML, SVG, macro docs, and traversal filenames', function (): void {
    $inspector = new AttachmentInspector;
    $pdf = "%PDF-1.7\n%%EOF\n";
    $macho = "\xcf\xfa\xed\xfe\x07\x00\x00\x01";
    $zip = "PK\x03\x04\x14\x00\x00\x00";

    $okPdf = $inspector->probe('report.pdf', 'application/pdf', $pdf);
    expect($okPdf->dangerous)->toBeFalse()
        ->and($okPdf->mimeMismatch)->toBeFalse()
        ->and($okPdf->canOpenInPdfViewer)->toBeTrue()
        ->and($okPdf->verifiedMime)->toBe('application/pdf');

    expect($inspector->probe('evil.html', 'text/html', '<html></html>')->dangerous)->toBeTrue();
    expect($inspector->probe('icon.svg', 'image/svg+xml', '<svg></svg>')->dangerous)->toBeTrue();
    expect($inspector->probe('app.bin', 'application/octet-stream', $macho)->dangerous)->toBeTrue();
    expect($inspector->probe('macro.docm', 'application/zip', $zip)->dangerous)->toBeTrue();
    expect($inspector->probe('macro.xlsm', 'application/zip', $zip)->dangerous)->toBeTrue();
    expect($inspector->probe('macro.pptm', 'application/zip', $zip)->dangerous)->toBeTrue();
    expect($inspector->probe('bad.jar', 'application/zip', $zip)->dangerous)->toBeTrue();
    expect($inspector->probe('bad.hta', 'application/octet-stream', 'x')->dangerous)->toBeTrue();
    expect($inspector->probe('bad.lnk', 'application/octet-stream', "\x4c\x00\x00\x00\x01\x14\x02\x00")->dangerous)->toBeTrue();

    expect(static fn (): string => $inspector->sanitizeFilename('../passwd'))->toThrow(MailProblemException::class);
    expect(static fn (): string => $inspector->sanitizeFilename('invoice.exe'))->toThrow(MailProblemException::class);
    expect($inspector->sanitizeFilename('quarterly-report.pdf'))->toBe('quarterly-report.pdf');
});

it('parses RFC 5322 multipart .eml with RFC 2047 headers, cid inline images, attachments, and thread key', function (): void {
    $pdf = "%PDF-1.7\n%%EOF\n";
    $png = "\x89PNG\r\n\x1a\n\x00\x00";
    $raw = implode("\r\n", [
        'From: =?UTF-8?B?'.base64_encode('Алиса').'?= <alice@example.test>',
        'To: bob@example.test',
        'Subject: =?UTF-8?Q?Contract_=2342?=',
        'Date: Tue, 23 Dec 2026 10:00:00 +0000',
        'Message-ID: <m3@example.test>',
        'In-Reply-To: <m2@example.test>',
        'References: <m1@example.test> <m2@example.test>',
        'MIME-Version: 1.0',
        'Content-Type: multipart/mixed; boundary="outer"',
        '',
        '--outer',
        'Content-Type: multipart/alternative; boundary="alt"',
        '',
        '--alt',
        'Content-Type: text/plain; charset=utf-8',
        'Content-Transfer-Encoding: quoted-printable',
        '',
        'Hello =3D world',
        '--alt',
        'Content-Type: text/html; charset=utf-8',
        '',
        '<p>Body <b>HTML</b></p><script>alert(1)</script>',
        '--alt--',
        '--outer',
        'Content-Type: image/png; name="logo.png"',
        'Content-Disposition: inline; filename="logo.png"',
        'Content-ID: <cid-logo>',
        'Content-Transfer-Encoding: base64',
        '',
        base64_encode($png),
        '--outer',
        'Content-Type: application/pdf',
        "Content-Disposition: attachment; filename*=UTF-8''invoice%2042.pdf",
        'Content-Transfer-Encoding: base64',
        '',
        base64_encode($pdf),
        '--outer--',
    ]);

    $parsed = (new EmlParser)->parse($raw);

    expect($parsed->subject)->toBe('Contract #42')
        ->and($parsed->from)->toBe('Алиса <alice@example.test>')
        ->and($parsed->threadKey)->toBe('m1@example.test')
        ->and($parsed->rfcMessageId)->toBe('m3@example.test')
        ->and($parsed->inReplyTo)->toBe('m2@example.test')
        ->and(trim($parsed->textBody))->toBe('Hello = world')
        ->and($parsed->htmlPreview->html)->toContain('<b>HTML</b>')
        ->and($parsed->htmlPreview->html)->not->toContain('<script')
        ->and($parsed->attachments)->toHaveCount(2)
        ->and($parsed->attachments[0]->contentId)->toBe('cid-logo')
        ->and($parsed->attachments[0]->isInline)->toBeTrue()
        ->and($parsed->attachments[1]->filename)->toBe('invoice 42.pdf')
        ->and($parsed->attachments[1]->bytes)->toBe($pdf);
});

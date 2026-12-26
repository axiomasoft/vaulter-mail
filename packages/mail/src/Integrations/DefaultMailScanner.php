<?php

declare(strict_types=1);

namespace Vaulter\Mail\Integrations;

use Override;
use Packman\Attributes\Api;
use Vaulter\Mail\Contracts\MailScannerPort;
use Vaulter\Mail\Data\ScanVerdict;
use Vaulter\Mail\Sanitization\AttachmentInspector;

/**
 * Default baseline attachment scanner rejecting the EICAR test signature and dangerous binary formats.
 * Hosts replace this binding with their ClamAV / ICAP MailScannerPort implementation in production.
 */
#[Api(since: '1.0')]
final readonly class DefaultMailScanner implements MailScannerPort
{
    private const string EICAR_SIGNATURE = 'X5O!P%@AP[4\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

    public function __construct(private AttachmentInspector $inspector = new AttachmentInspector) {}

    #[Override]
    public function scan(
        string $bytes,
        string $filename,
        string $mimeType,
        string $sha256,
        string $operationId,
    ): ScanVerdict {
        if (str_contains($bytes, self::EICAR_SIGNATURE)) {
            return ScanVerdict::infected('EICAR test signature detected.');
        }

        $probe = $this->inspector->probe($filename, $mimeType, $bytes);
        if ($probe->dangerous) {
            return ScanVerdict::infected($probe->reason ?? 'Blocked dangerous attachment signature.');
        }

        return ScanVerdict::clean();
    }
}

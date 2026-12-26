<?php

declare(strict_types=1);

namespace Vaulter\Mail\Contracts;

use Packman\Attributes\Spi;
use Packman\Attributes\SpiKind;
use Vaulter\Mail\Data\ScanVerdict;

/**
 * Host-pluggable attachment malware/content scanner SPI (ClamAV / ICAP / custom scanner).
 */
#[Spi(kind: SpiKind::Implement, since: '1.0')]
interface MailScannerPort
{
    public function scan(
        string $bytes,
        string $filename,
        string $mimeType,
        string $sha256,
        string $operationId,
    ): ScanVerdict;
}

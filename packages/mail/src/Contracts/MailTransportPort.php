<?php

declare(strict_types=1);

namespace Vaulter\Mail\Contracts;

use Packman\Attributes\Spi;
use Packman\Attributes\SpiKind;
use Vaulter\Mail\Data\TransportSendResult;

/**
 * Host-pluggable mail transport SPI (IMAP / JMAP / Microsoft Graph / Gmail / SMTP).
 */
#[Spi(kind: SpiKind::Implement, since: '1.0')]
interface MailTransportPort
{
    /**
     * Pull a page of folders and messages from an external provider using the host's opaque secret reference.
     *
     * @return array<string, mixed>
     */
    public function fetchSyncPage(
        string $providerKey,
        string $secretRef,
        string $mailboxExternalId,
        ?string $cursorToken,
        int $maxPageSize,
    ): array;

    /**
     * Deliver an opt-in outbound message via the host mail transport.
     * Implementations MUST return TransportSendResult::unknownOutcome() when delivery confirmation is ambiguous
     * so callers never perform blind duplicate retries.
     *
     * @param list<string>                                                               $to
     * @param list<string>                                                               $cc
     * @param list<string>                                                               $bcc
     * @param list<array{filename: string, mime: string, bytes: string, sha256: string}> $attachments
     */
    public function send(
        string $providerKey,
        string $secretRef,
        string $fromAddress,
        array $to,
        array $cc,
        array $bcc,
        string $subject,
        string $textBody,
        array $attachments,
        string $idempotencyKey,
    ): TransportSendResult;
}

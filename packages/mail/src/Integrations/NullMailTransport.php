<?php

declare(strict_types=1);

namespace Vaulter\Mail\Integrations;

use Override;
use Packman\Attributes\Api;
use Vaulter\Mail\Contracts\MailTransportPort;
use Vaulter\Mail\Data\TransportSendResult;
use Vaulter\Mail\Exceptions\MailProblemException;

/**
 * Default fail-closed transport when no IMAP/JMAP/Graph/Gmail/SMTP host adapter is bound.
 */
#[Api(since: '1.0')]
final readonly class NullMailTransport implements MailTransportPort
{
    /** @return array<string, mixed> */
    #[Override]
    public function fetchSyncPage(
        string $providerKey,
        string $secretRef,
        string $mailboxExternalId,
        ?string $cursorToken,
        int $maxPageSize,
    ): array {
        throw new MailProblemException(
            'transport_not_configured',
            501,
            'No mail transport adapter is configured for provider pull sync.',
        );
    }

    /**
     * @param list<string>                                                               $to
     * @param list<string>                                                               $cc
     * @param list<string>                                                               $bcc
     * @param list<array{filename: string, mime: string, bytes: string, sha256: string}> $attachments
     */
    #[Override]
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
    ): TransportSendResult {
        return TransportSendResult::failed(
            'transport_not_configured',
            'No outbound mail transport adapter is configured.',
        );
    }
}

<?php

declare(strict_types=1);

namespace Vaulter\Mail;

use Closure;
use Illuminate\Contracts\Config\Repository;
use Illuminate\Contracts\Foundation\Application;
use Override;
use Vaulter\Mail\Configuration\MailOptions;
use Vaulter\Mail\Contracts\DriveAttachmentSaver;
use Vaulter\Mail\Contracts\MailAuthorizationPort;
use Vaulter\Mail\Contracts\MailScannerPort;
use Vaulter\Mail\Contracts\MailTransportPort;
use Vaulter\Mail\Handlers\EmlFileHandler;
use Vaulter\Mail\Http\MailActorResolver;
use Vaulter\Mail\Http\MailProblemResponder;
use Vaulter\Mail\Integrations\DefaultMailAuthorization;
use Vaulter\Mail\Integrations\DefaultMailScanner;
use Vaulter\Mail\Integrations\NullMailTransport;
use Vaulter\Mail\Integrations\VaulterDriveAttachmentSaver;
use Vaulter\Mail\Operations\MailDraftOperations;
use Vaulter\Mail\Operations\MailOperations;
use Vaulter\Mail\Parsers\EmlParser;
use Vaulter\Mail\Sanitization\AttachmentInspector;
use Vaulter\Mail\Sanitization\MailHtmlSanitizer;
use Vaulter\Modules\ModuleBindings;

final class MailBindings implements ModuleBindings
{
    #[Override]
    public function register(Application $app): void
    {
        self::bindScopedDefault(
            $app,
            MailOptions::class,
            static fn (Application $app): MailOptions => MailOptions::fromConfig($app->make(Repository::class)),
        );
        self::bindScopedDefault($app, AttachmentInspector::class, AttachmentInspector::class);
        self::bindScopedDefault($app, MailHtmlSanitizer::class, MailHtmlSanitizer::class);
        self::bindScopedDefault($app, EmlParser::class, EmlParser::class);
        self::bindScopedDefault($app, EmlFileHandler::class, EmlFileHandler::class);
        $app->tag([EmlFileHandler::class], 'vaulter-drive.handlers');

        self::bindScopedDefault($app, MailTransportPort::class, NullMailTransport::class);
        self::bindScopedDefault($app, MailScannerPort::class, DefaultMailScanner::class);
        self::bindScopedDefault($app, MailAuthorizationPort::class, DefaultMailAuthorization::class);
        self::bindScopedDefault($app, DriveAttachmentSaver::class, VaulterDriveAttachmentSaver::class);

        self::bindScopedDefault($app, MailActorResolver::class, MailActorResolver::class);
        self::bindScopedDefault($app, MailProblemResponder::class, MailProblemResponder::class);
        self::bindScopedDefault($app, MailOperations::class, MailOperations::class);
        self::bindScopedDefault($app, MailDraftOperations::class, MailDraftOperations::class);
    }

    #[Override]
    public function boot(Application $app): void {}

    /**
     * Register a default scoped binding only when the host has not already bound the contract.
     *
     * @param class-string                              $contract
     * @param class-string|Closure(Application): object $concrete
     */
    private static function bindScopedDefault(Application $app, string $contract, string|Closure $concrete): void
    {
        if (!$app->bound($contract)) {
            $app->scoped($contract, $concrete);
        }
    }
}

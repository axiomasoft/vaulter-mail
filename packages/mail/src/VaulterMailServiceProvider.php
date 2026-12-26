<?php

declare(strict_types=1);

namespace Vaulter\Mail;

use Illuminate\Support\ServiceProvider;
use Override;
use Packman\Attributes\Api;
use Vaulter\Modules\OffersModules;

/**
 * Vaulter Mail — registers the enterprise mail reader, .eml file handler,
 * Attachment-to-Drive receipt pipeline, and opt-in drafts module with Vaulter's kernel.
 */
#[Api(since: '1.0')]
final class VaulterMailServiceProvider extends ServiceProvider
{
    use OffersModules;

    #[Override]
    public function register(): void
    {
        if ($this->moduleProviderRegistered()) {
            return;
        }

        $this->mergeConfigFrom(dirname(__DIR__).'/config/vaulter-mail.php', 'vaulter-mail');
        $this->offerModule(MailModule::class);
    }

    public function boot(): void
    {
        if ($this->moduleProviderBooted()) {
            return;
        }

        $this->markModuleProviderBooted();
    }
}

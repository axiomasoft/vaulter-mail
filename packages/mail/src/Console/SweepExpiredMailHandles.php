<?php

declare(strict_types=1);

namespace Vaulter\Mail\Console;

use Illuminate\Console\Command;
use Override;
use Vaulter\Mail\Operations\MailOperations;

final class SweepExpiredMailHandles extends Command
{
    #[Override]
    protected $signature = 'vaulter:mail:sweep-handles';

    #[Override]
    protected $description = 'Remove expired and revoked temporary mail attachment handles.';

    public function handle(MailOperations $operations): int
    {
        $swept = $operations->sweepExpiredHandles();
        $this->info(sprintf('Swept %d expired/revoked mail attachment handle(s).', $swept));

        return self::SUCCESS;
    }
}

<?php

declare(strict_types=1);

use Illuminate\Foundation\Application as Laravel;
use Illuminate\Support\Facades\Artisan;
use Orchestra\Testbench\Foundation\Application;
use Vaulter\Drive\VaulterDriveServiceProvider;
use Vaulter\Mail\VaulterMailServiceProvider;
use Vaulter\Media\VaulterMediaServiceProvider;
use Vaulter\Testing\Support\SuiteDatabaseConnection;
use Vaulter\VaulterServiceProvider;

require dirname(__DIR__, 2).'/vendor/autoload.php';

$fixture = new class extends Application
{
    protected function defineEnvironment($app): void
    {
        /** @var Laravel $app */
        $app['config']->set('app.key', 'base64:'.base64_encode(str_repeat('a', 32)));
        $app['config']->set('cache.default', 'array');
        $app['config']->set('database.default', 'testing');
        $app['config']->set('database.connections.testing', SuiteDatabaseConnection::resolve());
        $app['config']->set('vaulter.database.write_guard', false);
        $app['config']->set('vaulter.ids.strategy', 'bigint');
        $app['config']->set('vaulter.routes.middleware.authenticated', []);
        $app['config']->set('vaulter-drive.access.permission_driver', 'database');
    }
};

$app = $fixture->configure([
    'extra' => [
        'providers' => [
            VaulterServiceProvider::class,
            VaulterMediaServiceProvider::class,
            VaulterDriveServiceProvider::class,
            VaulterMailServiceProvider::class,
        ],
    ],
])->createApplication();

$exit = Artisan::call('migrate:fresh', [
    '--force' => true,
    '--realpath' => true,
    '--path' => SuiteDatabaseConnection::migrationPaths($app),
]);

echo Artisan::output();
exit($exit);

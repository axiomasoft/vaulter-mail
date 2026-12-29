<?php

declare(strict_types=1);

use Vaulter\Drive\Contracts\Handlers\FileHandlerRegistry;
use Vaulter\Drive\Enums\Handlers\Capability;
use Vaulter\Drive\Testing\Contracts\FileHandlerContractTests;
use Vaulter\Drive\ValueObjects\Handlers\FileDescriptor;
use Vaulter\Mail\Handlers\EmlFileHandler;
use Vaulter\Mail\MailModule;
use Vaulter\Mail\Schema\MailSchema;

it('satisfies Vaulter Drive FileHandler contract and resolves .eml and message/rfc822', function (): void {
    $handler = app(EmlFileHandler::class);
    (new FileHandlerContractTests)->assertFileHandlerContract($handler);

    $registry = app(FileHandlerRegistry::class);
    $byMime = $registry->resolve(
        FileDescriptor::make(nodeId: 'n1', filename: 'message.eml', detectedMime: 'message/rfc822', size: 128),
        Capability::Preview,
    );
    $byExt = $registry->resolve(
        FileDescriptor::make(nodeId: 'n2', filename: 'archive.eml', size: 128),
        Capability::Preview,
    );

    expect($byMime->key())->toBe('vaulter/mail')
        ->and($byExt->key())->toBe('vaulter/mail')
        ->and($byMime->viewer(FileDescriptor::make(nodeId: 'n1', filename: 'message.eml'))->key)->toBe('vaulter/mail');
});

it('registers MailModule with all 11 mail tables and slots', function (): void {
    $module = new MailModule;
    $schema = app(MailSchema::class);

    expect($module->id()->value)->toBe('mail')
        ->and($module->tablePrefix())->toBe('v_')
        ->and($schema->entities())->toHaveCount(11)
        ->and($module->slotContributions())->toHaveCount(2);
});

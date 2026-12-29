<?php

declare(strict_types=1);

use Illuminate\Support\Facades\Route;
use Vaulter\Configuration\RoutesOptions;
use Vaulter\Mail\Http\Controllers\MailAccountController;
use Vaulter\Mail\Http\Controllers\MailAttachmentController;
use Vaulter\Mail\Http\Controllers\MailDraftController;
use Vaulter\Mail\Http\Controllers\MailMessageController;

$prefix = config('vaulter-mail.prefix', 'api/vaulter-mail/v1');

Route::prefix(is_string($prefix) && $prefix !== '' ? $prefix : 'api/vaulter-mail/v1')
    ->name('vaulter.mail.v1.')
    ->middleware(app(RoutesOptions::class)->authenticatedMiddleware())
    ->where([
        'account' => '[0-9a-fA-F-]+',
        'message' => '[0-9a-fA-F-]+',
        'attachment' => '[0-9a-fA-F-]+',
        'draft' => '[0-9a-fA-F-]+',
        'operationId' => '[A-Za-z0-9._-]+',
    ])
    ->group(static function (): void {
        Route::get('accounts', [MailAccountController::class, 'index'])->name('accounts.index');
        Route::post('accounts', [MailAccountController::class, 'store'])->name('accounts.store');
        Route::delete('accounts/{account}', [MailAccountController::class, 'destroy'])->name('accounts.destroy');
        Route::post('accounts/{account}/sync', [MailAccountController::class, 'sync'])->name('accounts.sync');

        Route::get('accounts/{account}/folders', [MailMessageController::class, 'folders'])->name('folders.index');
        Route::get('accounts/{account}/threads', [MailMessageController::class, 'threads'])->name('threads.index');
        Route::get('accounts/{account}/messages', [MailMessageController::class, 'index'])->name('messages.index');
        Route::get('accounts/{account}/messages/{message}', [MailMessageController::class, 'show'])->name('messages.show');

        Route::post('accounts/{account}/attachments/{attachment}/handles', [MailAttachmentController::class, 'createHandle'])->name('handles.store');
        Route::post('attachments/save-to-drive', [MailAttachmentController::class, 'saveToDrive'])->name('attachments.save_to_drive');
        Route::get('receipts/{operationId}', [MailAttachmentController::class, 'showReceipt'])->name('receipts.show');

        Route::get('drafts', [MailDraftController::class, 'index'])->name('drafts.index');
        Route::post('drafts', [MailDraftController::class, 'store'])->name('drafts.store');
        Route::patch('drafts/{draft}', [MailDraftController::class, 'update'])->name('drafts.update');
        Route::delete('drafts/{draft}', [MailDraftController::class, 'destroy'])->name('drafts.destroy');
        Route::post('drafts/{draft}/send', [MailDraftController::class, 'send'])->name('drafts.send');
    });

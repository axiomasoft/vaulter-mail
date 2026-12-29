<?php

declare(strict_types=1);

namespace Vaulter\Mail\Http;

use Override;
use Vaulter\Contracts\Routing\RouteLabelSource;

final class MailRouteLabelSource implements RouteLabelSource
{
    /** @return array<string, string> */
    #[Override]
    public function operations(): array
    {
        return [
            'vaulter.mail.v1.accounts.index' => 'mail_accounts_list',
            'vaulter.mail.v1.accounts.store' => 'mail_accounts_create',
            'vaulter.mail.v1.accounts.destroy' => 'mail_accounts_disconnect',
            'vaulter.mail.v1.folders.index' => 'mail_folders_list',
            'vaulter.mail.v1.threads.index' => 'mail_threads_list',
            'vaulter.mail.v1.messages.index' => 'mail_messages_list',
            'vaulter.mail.v1.messages.show' => 'mail_messages_show',
            'vaulter.mail.v1.accounts.sync' => 'mail_sync',
            'vaulter.mail.v1.handles.store' => 'mail_handle_create',
            'vaulter.mail.v1.attachments.save_to_drive' => 'mail_save_to_drive',
            'vaulter.mail.v1.receipts.show' => 'mail_receipt_show',
            'vaulter.mail.v1.drafts.index' => 'mail_drafts_list',
            'vaulter.mail.v1.drafts.store' => 'mail_drafts_create',
            'vaulter.mail.v1.drafts.update' => 'mail_drafts_update',
            'vaulter.mail.v1.drafts.destroy' => 'mail_drafts_delete',
            'vaulter.mail.v1.drafts.send' => 'mail_drafts_send',
        ];
    }

    /** @return list<array{methods: list<string>, pattern: string, operation: string}> */
    #[Override]
    public function operationPaths(): array
    {
        return [
            ['methods' => ['POST'], 'pattern' => 'accounts/{id}/sync', 'operation' => 'mail_sync'],
            ['methods' => ['POST'], 'pattern' => 'attachments/save-to-drive', 'operation' => 'mail_save_to_drive'],
            ['methods' => ['POST'], 'pattern' => 'drafts/{id}/send', 'operation' => 'mail_drafts_send'],
            ['methods' => ['GET'], 'pattern' => 'accounts/{id}/messages', 'operation' => 'mail_messages_list'],
        ];
    }

    /** @return array<string, string> */
    #[Override]
    public function throttled(): array
    {
        return [
            'vaulter.mail.v1.accounts.sync' => 'mail.sync',
            'vaulter.mail.v1.attachments.save_to_drive' => 'mail.save_to_drive',
            'vaulter.mail.v1.drafts.send' => 'mail.drafts.send',
        ];
    }
}

CREATE TABLE v_mail_cursors (
    id uuid PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    mailbox_id uuid NOT NULL REFERENCES v_mail_mailboxes(id) ON DELETE CASCADE,
    folder_id uuid REFERENCES v_mail_folders(id) ON DELETE CASCADE,
    cursor_token varchar(512) NOT NULL,
    account_epoch bigint NOT NULL CHECK (account_epoch >= 1),
    synced_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX v_mail_cursors_mailbox_folder_idx ON v_mail_cursors (mailbox_id, folder_id);
CREATE INDEX v_mail_cursors_folder_fk_idx ON v_mail_cursors (folder_id);
CREATE INDEX v_mail_cursors_tenant_mailbox_idx ON v_mail_cursors (tenant_id, mailbox_id);

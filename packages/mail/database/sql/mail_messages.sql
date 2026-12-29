CREATE TABLE v_mail_messages (
    id uuid PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    account_id uuid NOT NULL REFERENCES v_mail_accounts(id) ON DELETE CASCADE,
    mailbox_id uuid NOT NULL REFERENCES v_mail_mailboxes(id) ON DELETE CASCADE,
    folder_id uuid NOT NULL REFERENCES v_mail_folders(id) ON DELETE CASCADE,
    thread_id uuid NOT NULL REFERENCES v_mail_threads(id) ON DELETE CASCADE,
    external_id varchar(255) NOT NULL,
    rfc_message_id varchar(512),
    in_reply_to varchar(512),
    subject varchar(998) NOT NULL,
    from_json jsonb NOT NULL,
    to_json jsonb NOT NULL,
    cc_json jsonb NOT NULL,
    sent_at timestamptz NOT NULL,
    text_body text NOT NULL DEFAULT '',
    sanitized_html text NOT NULL DEFAULT '',
    html_preview_json jsonb NOT NULL,
    content_sha256 char(64) NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
    is_read boolean NOT NULL DEFAULT false,
    deleted_in_provider boolean NOT NULL DEFAULT false,
    search_text text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (account_id, external_id)
);
CREATE INDEX v_mail_messages_mailbox_sent_idx ON v_mail_messages (mailbox_id, sent_at);
CREATE INDEX v_mail_messages_folder_sent_idx ON v_mail_messages (folder_id, sent_at);
CREATE INDEX v_mail_messages_thread_sent_idx ON v_mail_messages (thread_id, sent_at);
CREATE INDEX v_mail_messages_tenant_account_idx ON v_mail_messages (tenant_id, account_id, deleted_in_provider, sent_at);

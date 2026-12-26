CREATE TABLE v_mail_threads (
    id uuid PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    mailbox_id uuid NOT NULL REFERENCES v_mail_mailboxes(id) ON DELETE CASCADE,
    external_id varchar(255) NOT NULL,
    subject varchar(998) NOT NULL,
    participant_summary text NOT NULL DEFAULT '',
    last_message_at timestamptz NOT NULL,
    message_count integer NOT NULL DEFAULT 0 CHECK (message_count >= 0),
    unread_count integer NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (mailbox_id, external_id)
);
CREATE INDEX v_mail_threads_tenant_mailbox_last_idx ON v_mail_threads (tenant_id, mailbox_id, last_message_at);

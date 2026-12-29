CREATE TABLE v_mail_folders (
    id uuid PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    mailbox_id uuid NOT NULL REFERENCES v_mail_mailboxes(id) ON DELETE CASCADE,
    external_id varchar(255) NOT NULL,
    name varchar(255) NOT NULL,
    role varchar(32) NOT NULL CHECK (role IN ('inbox', 'sent', 'drafts', 'archive', 'trash', 'custom')),
    unread_count integer NOT NULL DEFAULT 0 CHECK (unread_count >= 0),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (mailbox_id, external_id)
);
CREATE INDEX v_mail_folders_tenant_mailbox_idx ON v_mail_folders (tenant_id, mailbox_id);

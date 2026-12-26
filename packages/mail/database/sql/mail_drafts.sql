CREATE TABLE v_mail_drafts (
    id uuid PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    workspace_id varchar(128) NOT NULL,
    account_id uuid NOT NULL REFERENCES v_mail_accounts(id) ON DELETE CASCADE,
    principal_type varchar(120) NOT NULL,
    principal_id varchar(64) NOT NULL,
    in_reply_to_message_id uuid REFERENCES v_mail_messages(id) ON DELETE SET NULL,
    mode varchar(16) NOT NULL CHECK (mode IN ('compose', 'reply', 'forward')),
    to_json jsonb NOT NULL,
    cc_json jsonb NOT NULL,
    bcc_json jsonb NOT NULL,
    subject varchar(998) NOT NULL DEFAULT '',
    text_body text NOT NULL DEFAULT '',
    drive_attachment_node_ids_json jsonb NOT NULL,
    status varchar(16) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'queued', 'sent', 'discarded')),
    version bigint NOT NULL DEFAULT 1 CHECK (version >= 1),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX v_mail_drafts_account_status_idx ON v_mail_drafts (account_id, status);
CREATE INDEX v_mail_drafts_reply_message_fk_idx ON v_mail_drafts (in_reply_to_message_id);
CREATE INDEX v_mail_drafts_principal_idx ON v_mail_drafts (tenant_id, workspace_id, principal_type, principal_id);

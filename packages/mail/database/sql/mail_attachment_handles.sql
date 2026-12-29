CREATE TABLE v_mail_attachment_handles (
    id uuid PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    workspace_id varchar(128) NOT NULL,
    account_id uuid NOT NULL REFERENCES v_mail_accounts(id) ON DELETE CASCADE,
    attachment_id uuid NOT NULL REFERENCES v_mail_attachments(id) ON DELETE CASCADE,
    principal_type varchar(120) NOT NULL,
    principal_id varchar(64) NOT NULL,
    account_epoch bigint NOT NULL CHECK (account_epoch >= 1),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX v_mail_attachment_handles_account_revoked_idx ON v_mail_attachment_handles (account_id, revoked_at);
CREATE INDEX v_mail_attachment_handles_attachment_fk_idx ON v_mail_attachment_handles (attachment_id);
CREATE INDEX v_mail_attachment_handles_expires_idx ON v_mail_attachment_handles (expires_at);
CREATE INDEX v_mail_attachment_handles_principal_idx ON v_mail_attachment_handles (tenant_id, workspace_id, principal_type, principal_id);

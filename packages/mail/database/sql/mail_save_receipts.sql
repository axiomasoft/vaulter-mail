CREATE TABLE v_mail_save_receipts (
    id uuid PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    workspace_id varchar(128) NOT NULL,
    operation_id varchar(255) NOT NULL,
    fingerprint char(64) NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
    principal_type varchar(120) NOT NULL,
    principal_id varchar(64) NOT NULL,
    account_id uuid NOT NULL REFERENCES v_mail_accounts(id) ON DELETE CASCADE,
    attachment_id uuid NOT NULL REFERENCES v_mail_attachments(id) ON DELETE CASCADE,
    drive_id varchar(64) NOT NULL,
    target_folder_id varchar(64),
    target_node_id varchar(64),
    target_filename varchar(512) NOT NULL,
    content_sha256 char(64) CHECK (content_sha256 IS NULL OR content_sha256 ~ '^[0-9a-f]{64}$'),
    verified_mime varchar(255) NOT NULL,
    status varchar(16) NOT NULL CHECK (status IN ('committed', 'aborted', 'failed')),
    error_code varchar(128),
    error_detail text,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, workspace_id, operation_id)
);
CREATE INDEX v_mail_save_receipts_account_fk_idx ON v_mail_save_receipts (account_id);
CREATE INDEX v_mail_save_receipts_attachment_fk_idx ON v_mail_save_receipts (attachment_id);
CREATE INDEX v_mail_save_receipts_principal_idx ON v_mail_save_receipts (tenant_id, workspace_id, principal_type, principal_id);

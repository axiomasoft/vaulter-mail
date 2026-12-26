CREATE TABLE v_mail_attachments (
    id uuid PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    message_id uuid NOT NULL REFERENCES v_mail_messages(id) ON DELETE CASCADE,
    external_id varchar(255) NOT NULL,
    filename varchar(512) NOT NULL,
    declared_mime varchar(255) NOT NULL,
    sniffed_mime varchar(255) NOT NULL,
    size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
    sha256 char(64) NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
    content_id varchar(255),
    is_inline boolean NOT NULL DEFAULT false,
    blob_id uuid REFERENCES v_blobs(id) ON DELETE RESTRICT,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (message_id, external_id)
);
CREATE INDEX v_mail_attachments_blob_fk_idx ON v_mail_attachments (blob_id);
CREATE INDEX v_mail_attachments_tenant_message_idx ON v_mail_attachments (tenant_id, message_id);

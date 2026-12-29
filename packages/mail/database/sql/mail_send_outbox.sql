CREATE TABLE v_mail_send_outbox (
    id uuid PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    workspace_id varchar(128) NOT NULL,
    draft_id uuid NOT NULL REFERENCES v_mail_drafts(id) ON DELETE CASCADE,
    account_id uuid NOT NULL REFERENCES v_mail_accounts(id) ON DELETE CASCADE,
    principal_type varchar(120) NOT NULL,
    principal_id varchar(64) NOT NULL,
    idempotency_key varchar(255) NOT NULL,
    fingerprint char(64) NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
    confirmed_recipients_json jsonb NOT NULL,
    state varchar(24) NOT NULL CHECK (state IN ('pending', 'unknown_outcome', 'sent', 'failed')),
    provider_message_id varchar(512),
    error_code varchar(128),
    error_detail text,
    attempted_at timestamptz,
    completed_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, workspace_id, idempotency_key)
);
CREATE INDEX v_mail_send_outbox_draft_fk_idx ON v_mail_send_outbox (draft_id);
CREATE INDEX v_mail_send_outbox_account_state_idx ON v_mail_send_outbox (account_id, state);
CREATE INDEX v_mail_send_outbox_tenant_state_idx ON v_mail_send_outbox (tenant_id, workspace_id, state);

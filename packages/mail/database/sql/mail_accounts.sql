CREATE TABLE v_mail_accounts (
    id uuid PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    workspace_id varchar(128) NOT NULL,
    owner_type varchar(120) NOT NULL,
    owner_id varchar(64) NOT NULL,
    provider_key varchar(64) NOT NULL,
    address varchar(320) NOT NULL,
    display_name varchar(255) NOT NULL,
    secret_ref varchar(512) NOT NULL,
    status varchar(16) NOT NULL CHECK (status IN ('active', 'revoked')),
    epoch bigint NOT NULL DEFAULT 1 CHECK (epoch >= 1),
    revoked_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX v_mail_accounts_tenant_ws_status_idx ON v_mail_accounts (tenant_id, workspace_id, status);
CREATE INDEX v_mail_accounts_owner_idx ON v_mail_accounts (tenant_id, owner_type, owner_id);

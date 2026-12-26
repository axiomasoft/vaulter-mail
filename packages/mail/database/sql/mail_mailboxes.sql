CREATE TABLE v_mail_mailboxes (
    id uuid PRIMARY KEY,
    tenant_id varchar(64) NOT NULL,
    account_id uuid NOT NULL REFERENCES v_mail_accounts(id) ON DELETE CASCADE,
    external_id varchar(255) NOT NULL,
    email varchar(320) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (account_id, external_id)
);
CREATE INDEX v_mail_mailboxes_tenant_account_idx ON v_mail_mailboxes (tenant_id, account_id);

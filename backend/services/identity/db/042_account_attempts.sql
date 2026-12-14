-- Existing phone passwords and identity-provider attempts keep their original type.
ALTER TABLE auth_attempts ADD COLUMN account_method text
  CHECK (account_method IS NULL OR
    (account_method IN ('account', 'email') AND credential_kind IS NULL AND social_provider IS NULL));

-- Short-lived replay protection. Only encrypted successful responses can be retried.
CREATE TABLE account_auth_receipts (
  browser_hash text NOT NULL,
  request_key uuid NOT NULL,
  account_id uuid REFERENCES accounts(id),
  result_cipher bytea,
  replays smallint NOT NULL DEFAULT 0 CHECK (replays BETWEEN 0 AND 5),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp() + interval '5 minutes',
  PRIMARY KEY (browser_hash, request_key)
);
CREATE INDEX account_auth_receipts_expiry ON account_auth_receipts(expires_at);
CREATE INDEX account_auth_receipts_account ON account_auth_receipts(account_id);

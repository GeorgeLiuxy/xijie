-- One password identity maps to one existing application account. No login
-- identifier, password, one-time email code or recovery code is kept in clear.
CREATE TABLE account_credentials (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  subject uuid NOT NULL UNIQUE,
  method text NOT NULL CHECK (method IN ('account', 'email')),
  key_id text NOT NULL CHECK (length(key_id) = 64),
  password_salt bytea NOT NULL CHECK (octet_length(password_salt) = 16),
  password_hash bytea NOT NULL CHECK (octet_length(password_hash) = 32),
  recovery_hash bytea NOT NULL CHECK (octet_length(recovery_hash) = 32),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- A verified address has exactly one owner, whether registered directly or
-- later attached to a username. A credential has at most one of each alias.
CREATE TABLE account_login_aliases (
  identifier_hash text PRIMARY KEY CHECK (length(identifier_hash) = 64),
  account_id uuid NOT NULL REFERENCES account_credentials(account_id) ON DELETE CASCADE,
  method text NOT NULL CHECK (method IN ('account', 'email')),
  identifier_cipher bytea NOT NULL,
  UNIQUE (account_id, method)
);

-- A code is bound to a browser, purpose and recipient. For recovery the
-- verifier also commits to the credential version at the time of delivery.
CREATE TABLE account_email_challenges (
  scope_hash text PRIMARY KEY CHECK (length(scope_hash) = 64),
  id uuid NOT NULL UNIQUE,
  code_hash bytea NOT NULL CHECK (octet_length(code_hash) = 32),
  attempts smallint NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5),
  delivered boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL
);
CREATE INDEX account_email_expiration ON account_email_challenges(expires_at);

CREATE TABLE account_rate_limits (
  scope_hash text PRIMARY KEY CHECK (length(scope_hash) = 64),
  hits integer NOT NULL CHECK (hits > 0),
  resets_at timestamptz NOT NULL
);
CREATE INDEX account_rate_expiration ON account_rate_limits(resets_at);

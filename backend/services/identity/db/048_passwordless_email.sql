-- Older local identities keep their existing password. A verified email can
-- now own a credential before the account holder chooses a password.
ALTER TABLE account_credentials ADD COLUMN has_password boolean NOT NULL DEFAULT true;

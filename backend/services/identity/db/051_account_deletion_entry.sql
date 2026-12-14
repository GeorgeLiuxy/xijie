-- A deletion request can authenticate an existing account without starting registration.
ALTER TABLE auth_attempts ADD COLUMN return_route_key text NOT NULL DEFAULT 'home'
  CHECK (return_route_key IN ('home', 'account_deletion'));
ALTER TABLE auth_sms_challenges ADD COLUMN existing_account_only boolean NOT NULL DEFAULT false;

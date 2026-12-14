-- A stable row also serializes the first release with sign-in completion.
CREATE TABLE login_policy_versions (
  revision integer PRIMARY KEY CHECK (revision >= 0),
  policy jsonb NOT NULL CHECK (jsonb_typeof(policy) = 'object'),
  actor text NOT NULL CHECK (length(actor) BETWEEN 1 AND 40),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  restored_from integer REFERENCES login_policy_versions(revision)
);
CREATE TABLE login_policy_head (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision integer REFERENCES login_policy_versions(revision)
);
INSERT INTO login_policy_head DEFAULT VALUES;

-- The platform is a delivery preference, never proof of a user's identity.
ALTER TABLE auth_attempts ADD COLUMN login_platform text
  CHECK (login_platform IN ('android','ios','web'));

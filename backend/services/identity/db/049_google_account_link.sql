ALTER TABLE auth_attempts DROP CONSTRAINT auth_attempts_purpose_check;
ALTER TABLE auth_attempts ADD CONSTRAINT auth_attempts_purpose_check
  CHECK (purpose IN ('sign_in','switch','reauthenticate','link_google'));
ALTER TABLE auth_attempts DROP CONSTRAINT auth_attempts_initiator_check;
ALTER TABLE auth_attempts ADD CONSTRAINT auth_attempts_initiator_check
  CHECK ((purpose <> 'sign_in') = (initiating_session_id IS NOT NULL));

-- Only a recheck with the local password or a code to the existing linked mailbox sets this.
ALTER TABLE app_sessions ADD COLUMN local_reauthenticated_at timestamptz;
ALTER TABLE auth_identities ADD COLUMN linked_google_subject_hash text
  CHECK (length(linked_google_subject_hash) = 64);
CREATE UNIQUE INDEX account_one_linked_google ON auth_identities(account_id)
  WHERE linked_google_subject_hash IS NOT NULL;
CREATE UNIQUE INDEX linked_google_one_owner ON auth_identities(issuer,linked_google_subject_hash)
  WHERE linked_google_subject_hash IS NOT NULL;

CREATE TABLE account_google_emails (
  identifier_hash text PRIMARY KEY CHECK (length(identifier_hash)=64),
  identity_id uuid NOT NULL UNIQUE REFERENCES auth_identities(id) ON DELETE CASCADE
);

-- Serialize both registration orders, including a still-running older application instance.
CREATE FUNCTION prevent_google_email_conflict() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.method='email' THEN
    PERFORM pg_advisory_xact_lock(hashtextextended(NEW.identifier_hash, 49));
    IF EXISTS(SELECT 1 FROM account_google_emails g JOIN auth_identities i ON i.id=g.identity_id
              WHERE g.identifier_hash=NEW.identifier_hash AND i.account_id<>NEW.account_id) THEN
      RETURN NULL;
    END IF;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER prevent_google_email_conflict BEFORE INSERT ON account_login_aliases
  FOR EACH ROW EXECUTE FUNCTION prevent_google_email_conflict();

CREATE FUNCTION clear_disabled_google_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status='disabled' THEN
    DELETE FROM account_google_emails WHERE identity_id=NEW.id;
    NEW.linked_google_subject_hash=NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER clear_disabled_google_identity BEFORE UPDATE OF status ON auth_identities
  FOR EACH ROW EXECUTE FUNCTION clear_disabled_google_identity();

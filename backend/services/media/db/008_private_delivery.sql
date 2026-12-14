-- Snapshot the server's choice at allocation. Existing objects, including
-- unresolved cases, retain their original manual review requirement.
ALTER TABLE media_objects
  ADD COLUMN private_direct boolean NOT NULL DEFAULT false,
  ADD COLUMN private_recovery_blocked boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT media_private_recovery CHECK (NOT private_recovery_blocked OR private_direct),
  ADD CONSTRAINT media_private_direct_purpose CHECK (
    NOT private_direct OR purpose IN (
      'post_attachment', 'person_photo', 'conversation_attachment', 'gift_delivery_photo'
    )
  );

-- Keep the original account gate. An isolated recovery may only add a
-- quarantine marker, even if the account was already being erased.
CREATE FUNCTION media_object_write_gate() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE fenced timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND (
    NEW.account_id <> OLD.account_id OR NEW.private_direct <> OLD.private_direct
    OR (OLD.private_recovery_blocked AND NOT NEW.private_recovery_blocked)
  ) THEN RAISE EXCEPTION 'Immutable media ownership or delivery policy' USING ERRCODE='42501'; END IF;
  SELECT erased_at INTO fenced FROM media_account_write_gates WHERE account_id=NEW.account_id FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Missing media account gate' USING ERRCODE='42501'; END IF;
  IF fenced IS NOT NULL AND NEW.status NOT IN ('revoked','deleted') AND NOT (
    TG_OP='UPDATE' AND NEW.private_recovery_blocked AND NOT OLD.private_recovery_blocked
    AND (to_jsonb(NEW)-'private_recovery_blocked') IS NOT DISTINCT FROM (to_jsonb(OLD)-'private_recovery_blocked')
  ) THEN RAISE EXCEPTION 'Media account erased' USING ERRCODE='42501'; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER media_objects_gate ON media_objects;
CREATE TRIGGER media_objects_gate BEFORE INSERT OR UPDATE ON media_objects FOR EACH ROW EXECUTE FUNCTION media_object_write_gate();

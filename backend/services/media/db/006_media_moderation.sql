-- A normalized image is private and unavailable to normal consumers until a
-- reviewer approves these exact bytes under the captured policy.
CREATE TABLE media_moderation_cases (
 id uuid PRIMARY KEY,
 account_id uuid NOT NULL,
 media_id uuid NOT NULL,
 media_version integer NOT NULL CHECK(media_version>0),
 source_status text NOT NULL CHECK(source_status IN('verifying','ready')),
 policy_version text NOT NULL CHECK(policy_version ~ '^[-a-zA-Z0-9._]{1,80}$'),
 purpose text NOT NULL,
 input_sha256 text NOT NULL CHECK(input_sha256 ~ '^[a-f0-9]{64}$'),
 sha256 text NOT NULL CHECK(sha256 ~ '^[a-f0-9]{64}$'),
 object_key text NOT NULL,
 mime_type text NOT NULL CHECK(mime_type='image/webp'),
 byte_size integer NOT NULL CHECK(byte_size BETWEEN 1 AND 1048576),
 width integer NOT NULL CHECK(width BETWEEN 1 AND 2048),
 height integer NOT NULL CHECK(height BETWEEN 1 AND 2048),
 account_access_version integer NOT NULL CHECK(account_access_version>0),
 authorization_version integer NOT NULL CHECK(authorization_version>0),
 storage_authorization_version integer,
 gift_storage_authorization_version integer,
 photo_authorization_version integer NOT NULL CHECK(photo_authorization_version>0),
 state text NOT NULL DEFAULT 'pending' CHECK(state IN('pending','approved','rejected','invalidated')),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 reviewer_id text CHECK(reviewer_id ~ '^[a-zA-Z0-9_.-]{1,80}$'),
 reason_code text CHECK(reason_code ~ '^[a-z][a-z0-9_]{0,79}$'),
 decided_at timestamptz(3),
 recovery_blocked boolean NOT NULL DEFAULT false,
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(account_id,media_id) REFERENCES media_objects(account_id,id) ON DELETE CASCADE,
 UNIQUE(account_id,media_id,media_version,policy_version),
 UNIQUE(account_id,id),
 CHECK((decided_at IS NULL)=(reviewer_id IS NULL)),
 CHECK((decided_at IS NULL)=(reason_code IS NULL)),
 CHECK(state<>'pending' OR decided_at IS NULL),
 CHECK(state NOT IN('approved','rejected') OR decided_at IS NOT NULL)
);
CREATE INDEX media_moderation_pending ON media_moderation_cases(state,created_at,id) WHERE NOT recovery_blocked;
CREATE TABLE media_moderation_commands (
 id uuid PRIMARY KEY,
 account_id uuid NOT NULL,
 case_id uuid NOT NULL,
 request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(account_id,case_id) REFERENCES media_moderation_cases(account_id,id) ON DELETE CASCADE
);
CREATE TABLE media_moderation_audit (
 id uuid PRIMARY KEY,
 account_id uuid NOT NULL,
 case_id uuid NOT NULL,
 operator_id text NOT NULL CHECK(operator_id ~ '^[a-zA-Z0-9_.-]{1,80}$'),
 action text NOT NULL CHECK(action IN('evidence_read','approved','rejected','restricted')),
 reason_code text CHECK(reason_code ~ '^[a-z][a-z0-9_]{0,79}$'),
 command_id uuid,
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(account_id,case_id) REFERENCES media_moderation_cases(account_id,id) ON DELETE CASCADE
);
CREATE FUNCTION media_moderation_write_gate() RETURNS trigger LANGUAGE plpgsql AS $$DECLARE fenced timestamptz;BEGIN
 IF TG_OP='UPDATE' AND NEW.account_id<>OLD.account_id THEN RAISE EXCEPTION 'Immutable media review account' USING ERRCODE='42501'; END IF;
 SELECT erased_at INTO fenced FROM media_account_write_gates WHERE account_id=NEW.account_id FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Missing media review account gate' USING ERRCODE='42501'; END IF;
 IF fenced IS NOT NULL AND NOT (TG_OP='UPDATE' AND (NEW.state='invalidated' OR NEW.recovery_blocked) AND (to_jsonb(NEW)-ARRAY['state','version','updated_at','recovery_blocked']) IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','version','updated_at','recovery_blocked'])) THEN RAISE EXCEPTION 'Media review account erased' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END$$;
CREATE TRIGGER media_moderation_cases_gate BEFORE INSERT OR UPDATE ON media_moderation_cases FOR EACH ROW EXECUTE FUNCTION media_moderation_write_gate();
CREATE TRIGGER media_moderation_commands_gate BEFORE INSERT OR UPDATE ON media_moderation_commands FOR EACH ROW EXECUTE FUNCTION media_enforce_write_gate();
CREATE TRIGGER media_moderation_audit_gate BEFORE INSERT OR UPDATE ON media_moderation_audit FOR EACH ROW EXECUTE FUNCTION media_enforce_write_gate();

CREATE FUNCTION media_moderation_immutable() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
 IF (to_jsonb(NEW)-ARRAY['state','version','reviewer_id','reason_code','decided_at','updated_at','recovery_blocked']) IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['state','version','reviewer_id','reason_code','decided_at','updated_at','recovery_blocked']) THEN RAISE EXCEPTION 'Immutable media review source' USING ERRCODE='42501'; END IF;
 IF OLD.state<>'pending' AND NEW.state NOT IN(OLD.state,'invalidated') THEN RAISE EXCEPTION 'Final media review decision' USING ERRCODE='42501'; END IF;
 IF OLD.decided_at IS NOT NULL AND ROW(NEW.decided_at,NEW.reviewer_id,NEW.reason_code) IS DISTINCT FROM ROW(OLD.decided_at,OLD.reviewer_id,OLD.reason_code) THEN RAISE EXCEPTION 'Immutable media review decision' USING ERRCODE='42501'; END IF;
 IF OLD.recovery_blocked AND NOT NEW.recovery_blocked THEN RAISE EXCEPTION 'Media review requires recovery release' USING ERRCODE='42501'; END IF;
 RETURN NEW;
END$$;
CREATE TRIGGER media_moderation_immutable BEFORE UPDATE ON media_moderation_cases FOR EACH ROW EXECUTE FUNCTION media_moderation_immutable();

CREATE FUNCTION media_invalidate_moderation() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
 -- Preserve an approval when these exact normalized bytes become ready. A
 -- revocation, rejection, deletion or different source version invalidates it.
 UPDATE media_moderation_cases c SET state='invalidated',version=version+1,updated_at=clock_timestamp()
 WHERE c.account_id=NEW.account_id AND c.media_id=NEW.id AND c.state NOT IN('invalidated','rejected')
 AND NOT ((c.source_status='verifying' AND NEW.status='verifying' AND NEW.version=c.media_version)
 OR (NEW.status='ready' AND NEW.sha256=c.sha256 AND NEW.object_key=c.object_key AND ((c.source_status='verifying' AND c.state='approved' AND NEW.version=c.media_version+1) OR(c.source_status='ready' AND NEW.version=c.media_version))));
 RETURN NEW;
END$$;
CREATE TRIGGER media_invalidate_moderation AFTER UPDATE OF status,version,sha256,object_key ON media_objects FOR EACH ROW EXECUTE FUNCTION media_invalidate_moderation();

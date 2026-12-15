-- Push is opt-in per installation. Only a worker with a matching key advertises readiness.
CREATE TABLE chat_push_worker (
  worker_id uuid PRIMARY KEY, key_fingerprint text NOT NULL, heartbeat_at timestamptz NOT NULL
);
CREATE TABLE chat_push_bindings (
  id uuid PRIMARY KEY, account_id uuid NOT NULL, installation_id uuid NOT NULL UNIQUE,
  session_id uuid NOT NULL, session_expires_at timestamptz NOT NULL,
  account_version integer NOT NULL CHECK(account_version>0),
  story_version integer NOT NULL CHECK(story_version>0),
  key_fingerprint text NOT NULL, token_hash text NOT NULL UNIQUE, token_cipher bytea NOT NULL,
  time_zone text NOT NULL, quiet_start time, quiet_end time,
  muted_people uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  UNIQUE (account_id,id),
  CHECK ((quiet_start IS NULL)=(quiet_end IS NULL) AND quiet_start IS DISTINCT FROM quiet_end OR
         (quiet_start IS NULL AND quiet_end IS NULL))
);
CREATE INDEX chat_push_expiring ON chat_push_bindings(session_expires_at);
CREATE TABLE chat_push_commands (
  account_id uuid NOT NULL, session_id uuid NOT NULL, command_id uuid NOT NULL,
  digest text NOT NULL, binding_id uuid, created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(account_id,session_id,command_id)
);
CREATE INDEX chat_push_command_age ON chat_push_commands(created_at);

CREATE TABLE chat_push_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), account_id uuid NOT NULL, binding_id uuid NOT NULL,
  conversation_id uuid NOT NULL, person_id uuid NOT NULL, message_id uuid NOT NULL,
  message_version integer NOT NULL, person_access_version integer NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','sending','sent','discarded')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 4),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  due_at timestamptz NOT NULL, expires_at timestamptz NOT NULL, lease_id uuid, lease_until timestamptz,
  CHECK ((state='sending')=(lease_id IS NOT NULL) AND (lease_id IS NULL)=(lease_until IS NULL)),
  FOREIGN KEY(account_id,binding_id) REFERENCES chat_push_bindings(account_id,id) ON DELETE CASCADE,
  FOREIGN KEY(account_id,conversation_id,message_id) REFERENCES messages(account_id,conversation_id,id) ON DELETE CASCADE,
  UNIQUE(binding_id,message_id)
);
CREATE UNIQUE INDEX chat_push_merge ON chat_push_deliveries(binding_id,conversation_id)
  WHERE state='queued' AND attempts=0;
CREATE INDEX chat_push_due ON chat_push_deliveries(due_at) WHERE state='queued';
CREATE INDEX chat_push_leases ON chat_push_deliveries(lease_until) WHERE state='sending';
CREATE INDEX chat_push_expiry ON chat_push_deliveries(expires_at);
CREATE TRIGGER chat_push_binding_gate BEFORE INSERT OR UPDATE ON chat_push_bindings
  FOR EACH ROW EXECUTE FUNCTION enforce_account_erasure_fence();
CREATE TRIGGER chat_push_command_gate BEFORE INSERT OR UPDATE ON chat_push_commands
  FOR EACH ROW EXECUTE FUNCTION enforce_account_erasure_fence();
-- Deliveries inherit erasure through both owner-scoped ON DELETE CASCADE
-- foreign keys. The worker locks a row before updating it. Taking the account
-- fence afterwards would invert the order used by the message merge below.

CREATE FUNCTION chat_push_quiet(at_time timestamptz, zone_name text, quiet_start time, quiet_end time)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT CASE WHEN quiet_start IS NULL THEN false
    WHEN quiet_start < quiet_end THEN local_time >= quiet_start AND local_time < quiet_end
    ELSE local_time >= quiet_start OR local_time < quiet_end END
  FROM (SELECT (at_time AT TIME ZONE zone_name)::time AS local_time) t
$$;

-- Fan out only a newly committed character reply. Neither an SSE reconnect nor
-- enabling an installation schedules old messages. Pending replies from one
-- conversation coalesce until delivery starts; retries keep the same UUID.
CREATE FUNCTION enqueue_chat_push() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO chat_push_deliveries(account_id,binding_id,conversation_id,person_id,message_id,
    message_version,person_access_version,due_at,expires_at)
  SELECT b.account_id,b.id,m.conversation_id,j.person_id,m.id,m.version,j.person_access_version,
         NEW.occurred_at + interval '5 seconds',NEW.occurred_at + interval '20 minutes'
  FROM chat_push_bindings b
  JOIN messages m ON m.account_id=b.account_id AND m.id=NEW.aggregate_id
  JOIN generation_jobs j ON j.account_id=m.account_id AND j.id=m.generation_job_id AND j.reply_id=m.id
  WHERE b.account_id=NEW.account_id AND m.kind='text' AND m.author_kind='persona'
    AND m.conversation_kind='direct' AND m.source_domain='private_text' AND m.removed_at IS NULL
    AND NOT m.reply_seen AND m.version=NEW.aggregate_version AND j.state='succeeded'
    AND b.created_at<=NEW.occurred_at AND b.session_expires_at>NEW.occurred_at
    AND b.account_version=j.account_access_version AND b.story_version=j.authorization_version
    AND NOT (j.person_id=ANY(b.muted_people))
    AND NOT chat_push_quiet(NEW.occurred_at,b.time_zone,b.quiet_start,b.quiet_end)
    AND EXISTS (SELECT 1 FROM chat_push_worker w WHERE w.key_fingerprint=b.key_fingerprint
      AND w.heartbeat_at>clock_timestamp()-interval '60 seconds' FOR KEY SHARE)
  FOR KEY SHARE OF b
  ON CONFLICT(binding_id,conversation_id) WHERE state='queued' AND attempts=0 DO UPDATE
    SET message_id=excluded.message_id,message_version=excluded.message_version,
        person_access_version=excluded.person_access_version,
        due_at=LEAST(chat_push_deliveries.created_at+interval '12 seconds',excluded.due_at),
        expires_at=excluded.expires_at;
  RETURN NULL;
END;
$$;
CREATE TRIGGER chat_push_on_new_reply AFTER INSERT ON outbox_events
  FOR EACH ROW WHEN (NEW.type='ReplyCommitted.v1' AND NEW.aggregate_type='message')
  EXECUTE FUNCTION enqueue_chat_push();

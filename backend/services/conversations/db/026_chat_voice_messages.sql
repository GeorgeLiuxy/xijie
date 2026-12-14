CREATE TABLE conversation_voice_messages (
  account_id uuid NOT NULL,
  conversation_id uuid NOT NULL,
  conversation_kind text NOT NULL DEFAULT 'direct' CHECK (conversation_kind = 'direct'),
  id uuid NOT NULL,
  sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  duration_ms integer NOT NULL CHECK (duration_ms BETWEEN 250 AND 22000),
  mime_type text NOT NULL CHECK (mime_type IN ('audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav')),
  content_digest text NOT NULL CHECK (content_digest ~ '^[0-9a-f]{64}$'),
  audio bytea CHECK (octet_length(audio) BETWEEN 1 AND 1048576),
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  removed_at timestamptz(3),
  recovery_blocked boolean NOT NULL DEFAULT false,
  PRIMARY KEY (account_id, conversation_id, id),
  FOREIGN KEY (account_id, conversation_id, conversation_kind)
    REFERENCES conversations(account_id, id, kind) ON DELETE CASCADE,
  CHECK ((removed_at IS NULL) = (audio IS NOT NULL)),
  CHECK (removed_at IS NULL OR removed_at >= created_at)
);

CREATE INDEX conversation_voice_messages_read
  ON conversation_voice_messages(account_id, conversation_id, sequence DESC)
  WHERE removed_at IS NULL AND NOT recovery_blocked;

CREATE TRIGGER conversation_voice_messages_erasure
  BEFORE INSERT OR UPDATE ON conversation_voice_messages
  FOR EACH ROW EXECUTE FUNCTION enforce_account_erasure_fence();

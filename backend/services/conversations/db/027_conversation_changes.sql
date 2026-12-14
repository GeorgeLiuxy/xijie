-- Commit-time invalidations only. Separate schemas (including parallel test
-- fixtures) listen on different channels. No message, recipient or job data.
CREATE FUNCTION publish_conversation_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  owner_id uuid;
  topic text := TG_ARGV[0];
BEGIN
  IF TG_OP = 'DELETE' THEN owner_id := OLD.account_id;
  ELSE owner_id := NEW.account_id;
  END IF;

  IF topic = 'messages' AND TG_OP <> 'INSERT' THEN
    topic := 'reset';
    IF TG_TABLE_NAME = 'messages' AND TG_OP = 'UPDATE' THEN
      -- Simultaneous content edits must invalidate even when the receipt changed.
      IF NEW.reply_seen IS DISTINCT FROM OLD.reply_seen AND
         (to_jsonb(NEW) - 'reply_seen') = (to_jsonb(OLD) - 'reply_seen') THEN
        topic := 'messages';
      END IF;
    END IF;
  ELSIF TG_NARGS > 1 AND TG_ARGV[1] = 'job' AND TG_OP <> 'DELETE' THEN
    IF NEW.state = 'running' OR (TG_OP = 'INSERT' AND NEW.state = 'queued') THEN RETURN NULL; END IF;
    IF TG_OP = 'UPDATE' AND NEW.state = OLD.state THEN RETURN NULL; END IF;
  END IF;

  PERFORM pg_notify('xijie_chat_' || md5(TG_TABLE_SCHEMA),
    encode(sha256(convert_to(owner_id::text, 'UTF8')), 'hex') || ':' || topic);
  RETURN NULL;
END;
$$;

CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OR DELETE ON messages
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('messages');
CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OR DELETE ON story_messages
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('messages');
CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OR DELETE ON conversation_voice_messages
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('messages');
CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OF state OR DELETE ON generation_jobs
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('jobs','job');
CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OF state OR DELETE ON photo_reply_jobs
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('jobs','job');
CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OF state OR DELETE ON gather_reply_jobs
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('jobs','job');
CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OF state OR DELETE ON gather_reply_slots
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('jobs','job');
CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OF state OR DELETE ON story_jobs
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('jobs','job');
CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OR DELETE ON letters
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('letters');
CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OR DELETE ON letter_replies
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('letters');
CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OR DELETE ON letter_read_cursors
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('letters');
CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OF state OR DELETE ON letter_reply_jobs
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('letters','job');
CREATE TRIGGER conversation_change AFTER INSERT OR UPDATE OF state OR DELETE ON call_sessions
  FOR EACH ROW EXECUTE FUNCTION publish_conversation_change('calls');

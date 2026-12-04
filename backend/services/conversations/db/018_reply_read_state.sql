-- Historical replies have no reliable read receipt. Start notifications with new replies.
ALTER TABLE messages ADD COLUMN reply_seen boolean NOT NULL DEFAULT true;
ALTER TABLE messages ALTER COLUMN reply_seen SET DEFAULT false;

CREATE INDEX messages_unread_reply_idx ON messages (account_id, conversation_id, sequence)
 WHERE author_kind = 'persona' AND kind = 'text' AND removed_at IS NULL AND NOT reply_seen;

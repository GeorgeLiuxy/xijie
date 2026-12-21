-- Liveness only. No messages, account identifiers or model credentials.
CREATE UNLOGGED TABLE conversation_worker_presence (
  worker_id uuid NOT NULL,
  queue_schema text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('encounters','gather_reply','photo_reply','story_branch')),
  heartbeat_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (worker_id, purpose)
);

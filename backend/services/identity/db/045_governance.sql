-- A confirmed violation belongs to the author, not to whoever reported it.
-- The same object may be reviewed under multiple report IDs / policy versions.
CREATE TABLE governance_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  source_type text NOT NULL CHECK (source_type IN ('report','image')),
  source_id uuid NOT NULL,
  subject_type text NOT NULL CHECK (subject_type IN ('post','comment','image')),
  subject_id uuid NOT NULL,
  source_version integer NOT NULL CHECK (source_version > 0),
  action text NOT NULL CHECK (action IN ('warning','restrict','suspend')),
  reason text NOT NULL CHECK (char_length(reason) BETWEEN 1 AND 300),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz(3) NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz(3),
  appeal_note text CHECK (char_length(appeal_note) BETWEEN 1 AND 500),
  appeal_decision text CHECK (appeal_decision IN ('accept','reject')),
  released boolean NOT NULL DEFAULT false,
  resolution_reason text CHECK (char_length(resolution_reason) BETWEEN 1 AND 300),
  UNIQUE (source_type,source_id),
  UNIQUE (subject_type,subject_id),
  CHECK ((source_type='image')=(subject_type='image')),
  CHECK ((action='warning')=(expires_at IS NULL)),
  CHECK (appeal_decision IS NULL OR appeal_note IS NOT NULL),
  CHECK (NOT released OR appeal_note IS NULL OR appeal_decision IS NOT DISTINCT FROM 'reject'),
  CHECK ((released OR appeal_decision IS NOT NULL)=(resolution_reason IS NOT NULL))
);

CREATE INDEX governance_owner_history ON governance_actions(account_id,created_at DESC,id DESC);
CREATE INDEX governance_history ON governance_actions(created_at DESC,id DESC);
CREATE INDEX governance_pending ON governance_actions(created_at,id)
  WHERE appeal_note IS NOT NULL AND appeal_decision IS NULL;

-- Command receipts also provide an append-only timeline. No raw image, reported
-- text, session token, or copy of the user's appeal is needed in this table.
CREATE TABLE governance_events (
  action_id uuid NOT NULL REFERENCES governance_actions(id) ON DELETE CASCADE,
  version integer NOT NULL,
  actor text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('issue','appeal','resolve')),
  decision text CHECK (decision IN ('release','accept','reject')),
  reason text CHECK (char_length(reason) BETWEEN 1 AND 300),
  command_id uuid NOT NULL,
  request_hash text NOT NULL CHECK (request_hash ~ '^[a-f0-9]{64}$'),
  created_at timestamptz(3) NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY (actor,operation,command_id),
  UNIQUE (action_id,version)
);

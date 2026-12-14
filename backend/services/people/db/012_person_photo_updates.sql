-- Unpublished selections are never read through person_draft_media.
CREATE TABLE person_photo_updates (
  account_id uuid NOT NULL,
  draft_id uuid NOT NULL,
  change_id uuid NOT NULL DEFAULT gen_random_uuid(),
  state text NOT NULL CHECK (state IN ('pending','rejected','unavailable')),
  media_ids uuid[] NOT NULL,
  story_version integer NOT NULL CHECK (story_version > 0),
  photo_version integer NOT NULL CHECK (photo_version > 0),
  next_check timestamptz NOT NULL DEFAULT clock_timestamp(),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (account_id, draft_id),
  FOREIGN KEY (account_id,draft_id) REFERENCES person_drafts(account_id,id) ON DELETE CASCADE,
  CHECK (CASE WHEN state='pending' THEN cardinality(media_ids) BETWEEN 1 AND 6 ELSE cardinality(media_ids)=0 END)
);
CREATE INDEX person_photo_update_due ON person_photo_updates(next_check,change_id) WHERE state='pending';
CREATE TRIGGER person_photo_update_erasure BEFORE INSERT OR UPDATE ON person_photo_updates
 FOR EACH ROW EXECUTE FUNCTION enforce_account_erasure_fence();

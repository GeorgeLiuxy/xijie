-- Optional. An administrator installs pgvector in public before enabling the
-- Memories migration. Normal deployments do not require extension privileges.
CREATE TABLE memory_semantic_index (
  account_id uuid NOT NULL,
  person_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('cherished','automatic')),
  source_id uuid NOT NULL,
  source_version integer NOT NULL CHECK (source_version > 0),
  grant_key text NOT NULL,
  model text NOT NULL,
  embedding public.vector(384) NOT NULL,
  cherished_id uuid GENERATED ALWAYS AS (CASE WHEN kind='cherished' THEN source_id END) STORED,
  automatic_id uuid GENERATED ALWAYS AS (CASE WHEN kind='automatic' THEN source_id END) STORED,
  PRIMARY KEY(account_id, person_id, kind, source_id),
  FOREIGN KEY (account_id,person_id,cherished_id) REFERENCES memories(account_id,person_id,id) ON DELETE CASCADE,
  FOREIGN KEY (account_id,person_id,automatic_id) REFERENCES automatic_memory_entries(account_id,person_id,id) ON DELETE CASCADE
);
CREATE INDEX memory_semantic_cherished_fk ON memory_semantic_index(account_id,person_id,cherished_id)
  WHERE cherished_id IS NOT NULL;
CREATE INDEX memory_semantic_automatic_fk ON memory_semantic_index(account_id,person_id,automatic_id)
  WHERE automatic_id IS NOT NULL;

-- Remove projections in the same transaction as an edit, correction, hiding,
-- supersession or withdrawal. A late indexer must also lock and check the version.
CREATE FUNCTION expire_memory_embedding() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM memory_semantic_index
    WHERE account_id=OLD.account_id AND person_id=OLD.person_id
      AND kind=TG_ARGV[0] AND source_id=OLD.id;
  RETURN NEW;
END;
$$;
CREATE TRIGGER expire_cherished_embedding AFTER UPDATE OF version,body,title,removed_at ON memories
  FOR EACH ROW EXECUTE FUNCTION expire_memory_embedding('cherished');
CREATE TRIGGER expire_automatic_embedding AFTER UPDATE OF version,body,topic,corrected_body,corrected_topic,state ON automatic_memory_entries
  FOR EACH ROW EXECUTE FUNCTION expire_memory_embedding('automatic');

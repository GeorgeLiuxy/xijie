-- One explicitly saved snapshot per account. Empty snapshots retain only the
-- revision and retry token so stale devices cannot replay an old write.
CREATE TABLE person_keepsakes (
  account_id uuid PRIMARY KEY,
  version integer NOT NULL CHECK (version > 1),
  custom jsonb NOT NULL CHECK (jsonb_typeof(custom) = 'array' AND jsonb_array_length(custom) <= 256),
  bookmarks jsonb NOT NULL CHECK (jsonb_typeof(bookmarks) = 'array' AND jsonb_array_length(bookmarks) <= 1024),
  last_request uuid,
  request_hash text,
  CHECK ((last_request IS NULL) = (request_hash IS NULL))
);

CREATE TRIGGER person_keepsakes_erasure BEFORE INSERT OR UPDATE ON person_keepsakes
  FOR EACH ROW EXECUTE FUNCTION enforce_account_erasure_fence();

CREATE FUNCTION remove_person_keepsakes() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE person_keepsakes k SET
    custom = COALESCE((SELECT jsonb_agg(item ORDER BY pos)
      FROM jsonb_array_elements(k.custom) WITH ORDINALITY AS d(item,pos)
      WHERE item->>'person' <> NEW.id::text), '[]'::jsonb),
    bookmarks = COALESCE((SELECT jsonb_agg(item ORDER BY pos)
      FROM jsonb_array_elements(k.bookmarks) WITH ORDINALITY AS b(item,pos)
      WHERE item->>0 <> NEW.id::text), '[]'::jsonb),
    version = k.version + 1, last_request = NULL, request_hash = NULL
  WHERE k.account_id = NEW.account_id AND (
    EXISTS (SELECT FROM jsonb_array_elements(k.custom) d WHERE d->>'person' = NEW.id::text)
    OR EXISTS (SELECT FROM jsonb_array_elements(k.bookmarks) b WHERE b->>0 = NEW.id::text));
  RETURN NEW;
END;
$$;

CREATE TRIGGER remove_person_keepsakes AFTER UPDATE OF status ON persons
  FOR EACH ROW WHEN (OLD.status='active' AND NEW.status <> 'active')
  EXECUTE FUNCTION remove_person_keepsakes();

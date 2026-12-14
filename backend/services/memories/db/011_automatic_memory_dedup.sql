-- An exact fact is scoped to its owner, character, kind of source and stated
-- time. A different date, a negation or a different subject remains a new fact.
-- Keep digests on the entry so the account-erasure transaction removes them too.
CREATE FUNCTION automatic_fact_key(owner_id uuid, character_id uuid, origin_kind text, fact text, fact_time text)
RETURNS bytea LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
 SELECT sha256(convert_to(owner_id::text || ':' || character_id::text || ':' || origin_kind || ':' ||
   encode(sha256(convert_to(lower(btrim(regexp_replace(normalize(fact_time,NFKC),'[[:space:]]+',' ','g'))),'UTF8')),'hex') ||
   lower(regexp_replace(btrim(regexp_replace(normalize(fact,NFKC),'[[:space:]]+',' ','g')),'[。.!！]+$','')), 'UTF8'))
$$;

ALTER TABLE automatic_memory_entries
 ADD COLUMN fact_key bytea GENERATED ALWAYS AS
  (automatic_fact_key(account_id,person_id,source_kind,COALESCE(corrected_body,body),
     CASE WHEN corrected_at IS NULL THEN time_description ELSE '' END)) STORED,
 ADD COLUMN suppressed_keys bytea[] NOT NULL DEFAULT '{}',
 ADD COLUMN erased_at timestamptz(3),
 ADD CONSTRAINT automatic_memory_erased_content CHECK (
    erased_at IS NULL OR (state='withdrawn' AND corrected_at IS NULL AND topic='–' AND body='–' AND evidence='–' AND time_description='')
 );

-- Carry forward explicit controls from older releases. A source invalidation
-- alone is not an instruction to suppress a later independent report.
UPDATE automatic_memory_entries
 SET suppressed_keys=ARRAY[automatic_fact_key(account_id,person_id,source_kind,body,time_description)]
   || CASE WHEN state='withdrawn' THEN ARRAY[fact_key] ELSE ARRAY[]::bytea[] END
 WHERE last_control_key IS NOT NULL;
CREATE INDEX automatic_memory_fact_match ON automatic_memory_entries(fact_key)
 WHERE state IN ('active','superseded');
CREATE INDEX automatic_memory_suppression ON automatic_memory_entries USING gin(suppressed_keys);

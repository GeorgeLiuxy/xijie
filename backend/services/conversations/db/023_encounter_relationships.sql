ALTER TABLE encounter_plans ADD COLUMN interest text CHECK (interest IN ('market','music','garden'));

ALTER TABLE encounter_events
  ADD COLUMN pursuit text,
  ADD COLUMN initiative text,
  ADD COLUMN exchange text,
  ADD COLUMN practice_step text CHECK (practice_step IS NULL OR
    (exchange IS NOT NULL AND exchange='collaborated' AND practice_step IN ('variation','sharing'))),
  ADD COLUMN social_source uuid REFERENCES encounter_events(id) ON DELETE SET NULL,
  ADD CONSTRAINT encounter_exchange_valid CHECK (
    (pursuit IS NULL AND initiative IS NULL AND exchange IS NULL AND social_source IS NULL)
    OR (scene_version IS NOT NULL AND pursuit IS NOT NULL AND pursuit IN ('market','music','garden')
      AND initiative IS NOT NULL AND initiative IN ('first','second')
      AND exchange IS NOT NULL AND exchange IN ('joined','declined','traded','collaborated')
      AND (social_source IS NULL OR social_source<>id))
  );
CREATE INDEX encounter_social_source ON encounter_events(social_source) WHERE social_source IS NOT NULL;

-- Only a real meeting of these same people can influence a later outing.
-- The action they took that day survives withdrawal of its explanation.
CREATE FUNCTION check_encounter_social_source() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.social_source IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM encounter_events s WHERE s.id=NEW.social_source AND s.exchange IS NOT NULL
      AND s.world_code=NEW.world_code AND s.occurred_at<NEW.occurred_at
      AND s.occurred_at>NEW.occurred_at-interval '30 days'
      AND ((s.a_account,s.a_person,s.b_account,s.b_person)=(NEW.a_account,NEW.a_person,NEW.b_account,NEW.b_person)
        OR (s.a_account,s.a_person,s.b_account,s.b_person)=(NEW.b_account,NEW.b_person,NEW.a_account,NEW.a_person))
      AND (CASE WHEN s.exchange='declined'
        THEN NEW.exchange IN ('traded','declined') AND (CASE WHEN s.initiative='first' THEN s.a_person ELSE s.b_person END)
          <> (CASE WHEN NEW.initiative='first' THEN NEW.a_person ELSE NEW.b_person END)
        ELSE NEW.exchange='collaborated' AND s.pursuit=NEW.pursuit AND (
          (s.exchange IN ('joined','traded') AND NEW.practice_step IS NULL)
          OR (s.exchange='collaborated' AND s.practice_step IS NULL AND NEW.practice_step='variation')
          OR (s.exchange='collaborated' AND s.practice_step='variation' AND NEW.practice_step='sharing')
        ) END)
  ) THEN RAISE EXCEPTION 'Invalid shared outing source' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER encounter_social_source_check BEFORE INSERT OR UPDATE OF social_source ON encounter_events
  FOR EACH ROW EXECUTE FUNCTION check_encounter_social_source();

ALTER TABLE encounter_events
  ADD COLUMN scene_version smallint,
  ADD COLUMN opening text,
  ADD COLUMN outcome text,
  ADD COLUMN resumed_from uuid REFERENCES encounter_events(id) ON DELETE SET NULL,
  ADD CONSTRAINT encounter_scene_valid CHECK (
    (scene_version IS NULL AND opening IS NULL AND outcome IS NULL AND resumed_from IS NULL)
    OR (scene_version IS NOT NULL AND scene_version=1 AND opening IS NOT NULL AND outcome IS NOT NULL
      AND ((activity='postcards' AND opening IN ('gust','wet_ink','sorting_table'))
        OR (activity='lantern' AND opening IN ('tilted_frame','torn_shade','workbench'))
        OR (activity='leaves' AND opening IN ('scattered_pattern','brittle_leaves','sheltered_step')))
      AND (outcome IN ('completed','adapted','deferred') OR
        (outcome='abandoned' AND opening IN ('gust','torn_shade','brittle_leaves')))
      AND (resumed_from IS NULL OR (resumed_from<>id AND opening IN ('sorting_table','workbench','sheltered_step'))))
  );
CREATE INDEX encounter_resumed_source ON encounter_events(resumed_from) WHERE resumed_from IS NOT NULL;

-- A continuation can only use a real, unfinished encounter belonging to both
-- of these people. The current fact survives deletion of its optional source.
CREATE FUNCTION check_encounter_continuation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.resumed_from IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM encounter_events s WHERE s.id=NEW.resumed_from AND s.outcome='deferred'
    AND s.world_code=NEW.world_code AND s.activity=NEW.activity AND s.occurred_at<NEW.occurred_at
    AND s.occurred_at>NEW.occurred_at-interval '30 days'
    AND ((s.a_account,s.a_person,s.b_account,s.b_person)=(NEW.a_account,NEW.a_person,NEW.b_account,NEW.b_person)
      OR (s.a_account,s.a_person,s.b_account,s.b_person)=(NEW.b_account,NEW.b_person,NEW.a_account,NEW.a_person))
  ) THEN RAISE EXCEPTION 'Invalid shared encounter source' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER encounter_continuation BEFORE INSERT OR UPDATE OF resumed_from ON encounter_events
  FOR EACH ROW EXECUTE FUNCTION check_encounter_continuation();

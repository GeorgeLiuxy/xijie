ALTER TABLE person_world_events
  ADD COLUMN life_mood_quote text,
  ADD COLUMN life_interest_quote text,
  ADD CONSTRAINT life_continuity_source CHECK (
    (life_mood_quote IS NULL AND life_interest_quote IS NULL) OR source_kind = 'offline_life'
  ),
  ADD CONSTRAINT life_mood_grounded CHECK (life_mood_quote IS NULL OR (
    length(trim(life_mood_quote)) > 0 AND length(life_mood_quote) <= 120 AND
    strpos(memory, life_mood_quote) > 0
  )),
  ADD CONSTRAINT life_interest_grounded CHECK (life_interest_quote IS NULL OR (
    length(trim(life_interest_quote)) > 0 AND length(life_interest_quote) <= 120 AND
    strpos(memory, life_interest_quote) > 0
  ));

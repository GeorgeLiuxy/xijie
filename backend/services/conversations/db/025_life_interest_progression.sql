-- NULL marks earlier episodes, whose authors could not distinguish leaving an
-- interest in the background from having finished with it.
ALTER TABLE person_world_events
  ADD COLUMN life_interest_status text,
  ADD COLUMN life_interest_end_quote text,
  ADD CONSTRAINT life_interest_transition CHECK (
    CASE WHEN life_interest_status IS NULL THEN life_interest_end_quote IS NULL
    ELSE source_kind = 'offline_life' AND CASE life_interest_status
      WHEN 'background' THEN life_interest_quote IS NULL AND life_interest_end_quote IS NULL
      WHEN 'open' THEN life_interest_quote IS NOT NULL AND life_interest_end_quote IS NULL
      WHEN 'resolved' THEN life_interest_quote IS NULL AND life_interest_end_quote IS NOT NULL
      WHEN 'released' THEN life_interest_quote IS NULL AND life_interest_end_quote IS NOT NULL
      ELSE false END
    END
  ),
  ADD CONSTRAINT life_interest_end_grounded CHECK (life_interest_end_quote IS NULL OR (
    length(trim(life_interest_end_quote)) BETWEEN 1 AND 120
    AND strpos(memory, life_interest_end_quote) > 0
  ));

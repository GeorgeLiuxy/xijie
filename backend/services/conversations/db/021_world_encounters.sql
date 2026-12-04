CREATE TABLE encounter_plans (
  account_id uuid NOT NULL, person_id uuid NOT NULL,
  enabled boolean NOT NULL, version integer NOT NULL CHECK (version>0),
  world_id uuid NOT NULL, world_version integer NOT NULL CHECK (world_version>0),
  world_code text NOT NULL CHECK (world_code IN ('courtyard','tide','isles')),
  account_version integer NOT NULL, person_access_version integer NOT NULL, storage_version integer NOT NULL,
  next_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  check_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (account_id,person_id)
);
CREATE INDEX encounter_due ON encounter_plans(world_id,next_at) WHERE enabled;
CREATE INDEX encounter_oldest_due ON encounter_plans(next_at,person_id) WHERE enabled;
CREATE INDEX encounter_check_due ON encounter_plans(check_at);
CREATE TRIGGER encounter_plan_erasure BEFORE INSERT OR UPDATE ON encounter_plans
  FOR EACH ROW EXECUTE FUNCTION enforce_account_erasure_fence();

-- A single row is the fact both participants see. Removing either owner
-- removes the link and both projections, including on account erasure.
CREATE TABLE encounter_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  a_account uuid NOT NULL, a_person uuid NOT NULL,
  b_account uuid NOT NULL, b_person uuid NOT NULL,
  world_code text NOT NULL CHECK (world_code IN ('courtyard','tide','isles')),
  activity text NOT NULL CHECK (activity IN ('postcards','lantern','leaves')),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (a_account,a_person) REFERENCES encounter_plans(account_id,person_id) ON DELETE CASCADE,
  FOREIGN KEY (b_account,b_person) REFERENCES encounter_plans(account_id,person_id) ON DELETE CASCADE,
  CHECK(a_account<>b_account)
);
CREATE INDEX encounter_a_history ON encounter_events(a_account,a_person,occurred_at DESC);
CREATE INDEX encounter_b_history ON encounter_events(b_account,b_person,occurred_at DESC);

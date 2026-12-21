-- Payment follow-up is private account data. No email, free text, screenshots,
-- purchase tokens, prices or authorization to execute financial actions.
CREATE UNIQUE INDEX play_purchase_owner_ref ON play_purchases(account_id,id);
CREATE TABLE play_support_cases (
  purchase_id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  ticket text NOT NULL UNIQUE CHECK(ticket ~ '^ELY-[1-9][0-9]{11}$'),
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
  UNIQUE(account_id,purchase_id),
  FOREIGN KEY(account_id,purchase_id) REFERENCES play_purchases(account_id,id)
);
CREATE TABLE play_support_events (
  account_id uuid NOT NULL, purchase_id uuid NOT NULL, version integer NOT NULL CHECK(version>0),
  command_id uuid NOT NULL, request_hash text NOT NULL CHECK(request_hash ~ '^[a-f0-9]{64}$'),
  event text NOT NULL CHECK(event IN ('open','reopen','claim','release','handoff','wait','resolve')),
  actor_role text NOT NULL CHECK(actor_role IN ('user','support','finance')),
  actor text CHECK(actor ~ '^[A-Za-z0-9._-]{3,64}$'),
  issue text NOT NULL CHECK(issue IN ('missing','balance','refund','delivery')),
  delivery_id uuid,
  team text NOT NULL CHECK(team IN ('support','finance')),
  assignee text CHECK(assignee ~ '^[A-Za-z0-9._-]{3,64}$'),
  outcome text CHECK(outcome IN ('credited','no_refund','released','cancelled','refunded','reviewed','delivered','returned')),
  created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(), next_check_at timestamptz(3),
  PRIMARY KEY(purchase_id,version), UNIQUE(account_id,command_id),
  FOREIGN KEY(account_id,purchase_id) REFERENCES play_support_cases(account_id,purchase_id) ON DELETE CASCADE,
  FOREIGN KEY(account_id,delivery_id) REFERENCES gift_deliveries(account_id,id),
  CHECK((issue='delivery')=(delivery_id IS NOT NULL)),
  CHECK((version=1)=(event='open')),
  CHECK((event IN ('open','reopen'))=(actor_role='user')),
  CHECK((actor_role='user')=(actor IS NULL)),
  CHECK((event IN ('claim','wait','resolve'))=(assignee IS NOT NULL)),
  CHECK(assignee IS NULL OR (actor=assignee AND actor_role=team)),
  CHECK((event='resolve')=(outcome IS NOT NULL)),
  CHECK((event='resolve')=(next_check_at IS NULL))
);
CREATE INDEX play_support_created ON play_support_cases(created_at,purchase_id);
CREATE INDEX play_support_owner ON play_support_cases(account_id,created_at DESC,purchase_id DESC);
CREATE INDEX play_support_by_account ON play_support_events(account_id,created_at DESC);
CREATE TRIGGER play_support_case_gate BEFORE INSERT OR UPDATE ON play_support_cases
  FOR EACH ROW EXECUTE FUNCTION gifts_write_gate();
CREATE TRIGGER play_support_event_gate BEFORE INSERT OR UPDATE ON play_support_events
  FOR EACH ROW EXECUTE FUNCTION gifts_write_gate();

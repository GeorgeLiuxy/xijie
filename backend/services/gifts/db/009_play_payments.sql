-- One Play environment per database. Changing application or key requires a migration.
CREATE TABLE play_environment(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 mode text NOT NULL CHECK(mode IN ('test','live')), package_name text NOT NULL,
 key_id char(64) NOT NULL, recovery_blocked boolean NOT NULL DEFAULT false, UNIQUE(mode,package_name)
);
CREATE TABLE play_accounts(
 account_id uuid PRIMARY KEY REFERENCES gifts_account_write_gates(account_id),
 binding text NOT NULL UNIQUE CHECK(binding ~ '^[a-zA-Z0-9_-]{43}$')
);
CREATE TABLE play_intents(
 id uuid PRIMARY KEY, account_id uuid NOT NULL REFERENCES play_accounts(account_id),
 product_id text NOT NULL, sku_id text NOT NULL, version integer NOT NULL CHECK(version>0),
 units integer NOT NULL CHECK(units>0), price_minor integer NOT NULL CHECK(price_minor>0),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), UNIQUE(account_id,id)
);
CREATE INDEX play_recent ON play_intents(account_id,product_id,created_at DESC);
CREATE TABLE play_purchases(
 id uuid PRIMARY KEY, fingerprint text NOT NULL UNIQUE CHECK(fingerprint ~ '^[0-9a-f]{64}$'),
 encrypted_token text, mode text NOT NULL, package_name text NOT NULL, product_id text NOT NULL,
 account_id uuid REFERENCES play_accounts(account_id), intent_id uuid UNIQUE, store_order_id text UNIQUE,
 order_id uuid UNIQUE, price_minor integer CHECK(price_minor>0), money jsonb,
 status text NOT NULL DEFAULT 'verifying' CHECK(status IN ('verifying','pending','credited','consumed','cancelled','refunded','review')),
 attempts integer NOT NULL DEFAULT 0, last_error text, next_at timestamptz DEFAULT clock_timestamp(),
 lease_until timestamptz, lease_id uuid, dirty boolean NOT NULL DEFAULT false,
 consumed_at timestamptz, refund_requested_at timestamptz, refund_approved_at timestamptz, refund_sent_at timestamptz,
 void_hint text, review_action_id uuid, shortfall_units integer NOT NULL DEFAULT 0 CHECK(shortfall_units>=0), review_resolution text,
 erased_at timestamptz, created_at timestamptz NOT NULL DEFAULT clock_timestamp(), updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 FOREIGN KEY(mode,package_name) REFERENCES play_environment(mode,package_name),
 FOREIGN KEY(account_id,intent_id) REFERENCES play_intents(account_id,id),
 FOREIGN KEY(account_id,order_id) REFERENCES commerce_orders(account_id,id),
 CHECK((lease_id IS NULL)=(lease_until IS NULL)),
 CHECK((erased_at IS NULL)=(encrypted_token IS NOT NULL)),
 CHECK(erased_at IS NULL OR (account_id IS NULL AND intent_id IS NULL AND order_id IS NULL AND store_order_id IS NULL AND next_at IS NULL)),
 CHECK(order_id IS NULL OR (account_id IS NOT NULL AND store_order_id IS NOT NULL AND price_minor IS NOT NULL)),
 CHECK(status NOT IN ('credited','consumed') OR order_id IS NOT NULL OR erased_at IS NOT NULL)
);
CREATE INDEX play_due ON play_purchases(next_at) WHERE next_at IS NOT NULL;
CREATE INDEX play_owner ON play_purchases(account_id,created_at DESC);
CREATE INDEX play_review ON play_purchases(status,updated_at DESC);
-- Client claims never assign the beneficiary. Only a verified store binding can do so.
CREATE TABLE play_commands(
 account_id uuid NOT NULL REFERENCES gifts_account_write_gates(account_id), acceptance_key uuid NOT NULL,
 request_hash char(64) NOT NULL, intent_id uuid, purchase_id uuid REFERENCES play_purchases(id),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(account_id,acceptance_key),
 FOREIGN KEY(account_id,intent_id) REFERENCES play_intents(account_id,id),
 CHECK(intent_id IS NOT NULL OR purchase_id IS NOT NULL)
);
CREATE INDEX play_claims ON play_commands(purchase_id,account_id);
CREATE TABLE play_messages(
 subscription text NOT NULL, message_id text NOT NULL, kind text NOT NULL, order_digest char(64), review_secret text, purchase_id uuid REFERENCES play_purchases(id),
 received_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(subscription,message_id)
);
CREATE TABLE play_actions(
 id uuid PRIMARY KEY,purchase_id uuid NOT NULL REFERENCES play_purchases(id),
 action text NOT NULL CHECK(action IN ('retry','refund','reject','resolve','clear_review')),reviewer text NOT NULL,reason_code text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE play_purchases ADD FOREIGN KEY(review_action_id) REFERENCES play_actions(id) DEFERRABLE INITIALLY DEFERRED;
CREATE INDEX play_action_history ON play_actions(purchase_id,created_at);
CREATE FUNCTION protect_play_audit() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
 RAISE EXCEPTION 'payment audit is append only' USING ERRCODE='42501';
END$$;
CREATE TRIGGER play_audit_immutable BEFORE UPDATE OR DELETE ON play_actions FOR EACH ROW EXECUTE FUNCTION protect_play_audit();
CREATE TABLE play_scan(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), through_at timestamptz, worker_at timestamptz,
 next_at timestamptz NOT NULL DEFAULT clock_timestamp(), lease_id uuid, lease_until timestamptz, last_error text
);
INSERT INTO play_scan(singleton) VALUES(true);
CREATE FUNCTION check_play_evidence() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
 IF NEW.order_id IS NOT NULL AND NOT EXISTS(
   SELECT 1 FROM commerce_orders o JOIN commerce_verified_evidence e ON e.order_id=o.id
    WHERE e.outcome='paid' AND e.provider='google-play' AND e.transaction_id=NEW.store_order_id
      AND o.account_id=NEW.account_id AND o.id=NEW.order_id AND e.amount=NEW.price_minor
      AND e.currency='SGD' AND o.fulfillment_state='fulfilled') THEN
   RAISE EXCEPTION 'Play order requires matching evidence' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END$$;
CREATE CONSTRAINT TRIGGER play_paid_check AFTER INSERT OR UPDATE OF order_id,store_order_id,price_minor,account_id
 ON play_purchases DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_play_evidence();

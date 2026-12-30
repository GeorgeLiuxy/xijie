-- The environment and bundle are pinned per database. Sandbox tokens and
-- orders must never migrate into a live wallet.
CREATE TABLE app_store_environment(
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 mode text NOT NULL UNIQUE CHECK(mode IN ('Sandbox','Production')),
 bundle_id text NOT NULL CHECK(bundle_id='app.elysium.xijie'),
 app_id bigint NOT NULL CHECK(app_id>0),
 recovery_blocked boolean NOT NULL DEFAULT false
);
-- Each API or reconciliation process may only know one provider. Serialize
-- initial enrollment across both providers, even when two processes race.
CREATE FUNCTION check_native_wallet_environment() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
 PERFORM pg_advisory_xact_lock('app_store_environment'::regclass::oid::bigint);
 IF EXISTS (SELECT 1 FROM play_environment g CROSS JOIN app_store_environment a
            WHERE (g.mode='live') IS DISTINCT FROM (a.mode='Production')) THEN
   RAISE EXCEPTION 'Native store environments cannot share a wallet' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END$$;
CREATE TRIGGER check_wallet_mode AFTER INSERT OR UPDATE OF mode ON app_store_environment
 FOR EACH ROW EXECUTE FUNCTION check_native_wallet_environment();
CREATE TRIGGER check_wallet_mode AFTER INSERT OR UPDATE OF mode ON play_environment
 FOR EACH ROW EXECUTE FUNCTION check_native_wallet_environment();

CREATE TABLE app_store_bindings(
 account_id uuid PRIMARY KEY REFERENCES gifts_account_write_gates(account_id),
 token uuid UNIQUE NOT NULL, created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp()
);
-- Keep the accepted price across changes to the catalog and delayed approval.
CREATE TABLE app_store_intents(
 account_id uuid NOT NULL REFERENCES app_store_bindings(account_id), acceptance_key uuid NOT NULL,
 price_minor integer NOT NULL CHECK(price_minor BETWEEN 1 AND 99999999),
 created_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(account_id,acceptance_key)
);
CREATE INDEX app_store_price ON app_store_intents(account_id,price_minor,created_at);
CREATE INDEX app_store_recent_intents ON app_store_intents(created_at,account_id) INCLUDE (price_minor);
CREATE TABLE app_store_purchases(
 id uuid PRIMARY KEY,
 account_id uuid NOT NULL REFERENCES app_store_bindings(account_id),
 mode text NOT NULL REFERENCES app_store_environment(mode),
 package_name text NOT NULL CHECK(package_name='app.elysium.xijie'),
 store_order_id text NOT NULL UNIQUE CHECK(store_order_id ~ '^[1-9][0-9]{0,19}$'),
 fingerprint text NOT NULL UNIQUE CHECK(fingerprint ~ '^[a-f0-9]{64}$'),
 price_minor integer NOT NULL CHECK(price_minor BETWEEN 1 AND 99999999),
 purchased_at timestamptz(3) NOT NULL, signed_at timestamptz(3) NOT NULL,
 order_id uuid UNIQUE, FOREIGN KEY(account_id,order_id) REFERENCES commerce_orders(account_id,id),
 revoked_at timestamptz(3), review text CHECK(review IN ('partial','refund_reversed','price','revocation')),
 shortfall_units integer NOT NULL DEFAULT 0 CHECK(shortfall_units BETWEEN 0 AND 40),
 updated_at timestamptz(3) NOT NULL DEFAULT clock_timestamp(),
 CHECK(order_id IS NOT NULL OR revoked_at IS NOT NULL OR review IS NOT NULL),
 CHECK(shortfall_units=0 OR (order_id IS NOT NULL AND revoked_at IS NOT NULL))
);
CREATE INDEX app_store_history ON app_store_purchases(account_id,updated_at);
CREATE FUNCTION check_app_store_evidence() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN
 IF NEW.order_id IS NOT NULL AND NOT EXISTS(
   SELECT 1 FROM commerce_orders o JOIN commerce_verified_evidence e ON e.order_id=o.id
     JOIN commerce_quotes q ON q.id=o.quote_id
    WHERE e.outcome='paid' AND e.provider='app-store' AND e.transaction_id=NEW.store_order_id
      AND o.account_id=NEW.account_id AND o.id=NEW.order_id AND e.amount=NEW.price_minor
      AND q.channel='app-store' AND q.price_amount=e.amount AND q.currency=e.currency
      AND e.currency='SGD' AND o.fulfillment_state='fulfilled') THEN
   RAISE EXCEPTION 'App Store order requires matching evidence' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END$$;
CREATE CONSTRAINT TRIGGER app_store_paid_check AFTER INSERT OR UPDATE OF order_id,store_order_id,price_minor,account_id
 ON app_store_purchases DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_app_store_evidence();

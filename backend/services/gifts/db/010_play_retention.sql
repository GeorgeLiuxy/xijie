-- A legacy balance on a refunded lot needs explicit reconciliation. Never
-- silently spend it or infer a new refund from a historical ledger mismatch.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM play_purchases p
    JOIN commerce_orders o ON (o.account_id,o.id)=(p.account_id,p.order_id)
    JOIN asset_lots l ON l.issuance_transaction_id=o.credit_transaction_id
    WHERE l.balance_units>0 AND (p.shortfall_units>0 OR EXISTS (
      SELECT 1 FROM commerce_refunds r WHERE r.order_id=o.id AND r.state='refunded'
    ))
  ) THEN
    RAISE EXCEPTION 'Reconcile refunded Play lots before migration 010' USING ERRCODE='23514';
  END IF;
END$$;

-- Annotate each new gift reversal at insertion, so ledger pagination does
-- not affect the visible net return. Historical entries remain unchanged.
ALTER TABLE ledger_entries ADD COLUMN recaptured_units integer
  CHECK (recaptured_units IS NULL OR (direction='credit' AND recaptured_units IN (0,units)));

-- Preflight fixes the policy and expiry, not the final financial facts.
-- Only an existing Play binding can have a plan. The binding and its plan
-- disappear together in the transaction that commits the immutable archive.
ALTER TABLE play_accounts
  ADD COLUMN archive_id uuid UNIQUE,
  ADD COLUMN retention_request_id uuid UNIQUE,
  ADD COLUMN retention_policy_version text,
  ADD COLUMN retention_days integer,
  ADD COLUMN retention_started_at timestamptz(3),
  ADD CONSTRAINT play_retention_plan CHECK (
    (archive_id IS NULL AND retention_request_id IS NULL AND retention_policy_version IS NULL
      AND retention_days IS NULL AND retention_started_at IS NULL)
    OR (archive_id IS NOT NULL AND retention_request_id IS NOT NULL
      AND retention_policy_version IS NOT NULL AND retention_policy_version ~ '^[-a-zA-Z0-9._]{1,80}$'
      AND retention_days IS NOT NULL AND retention_days BETWEEN 1 AND 36500
      AND retention_started_at IS NOT NULL)
  );

CREATE FUNCTION protect_play_retention_plan() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    IF OLD.archive_id IS NULL OR EXISTS (
      SELECT 1 FROM gifts_account_write_gates g JOIN financial_retention_records r USING(account_id)
      WHERE g.account_id=OLD.account_id AND g.erased_at IS NOT NULL
        AND g.request_id=OLD.retention_request_id AND r.request_id=g.request_id AND r.id=OLD.archive_id
        AND r.policy_version=OLD.retention_policy_version AND r.retention_days=OLD.retention_days
        AND r.created_at=OLD.retention_started_at
        AND r.retain_until=OLD.retention_started_at+OLD.retention_days*interval '24 hours'
    ) THEN RETURN OLD; END IF;
  ELSIF OLD.archive_id IS NULL AND NEW.account_id=OLD.account_id AND NEW.binding=OLD.binding THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Play retention plan is immutable until archived' USING ERRCODE='42501';
END$$;
CREATE TRIGGER play_retention_plan_immutable BEFORE UPDATE OR DELETE ON play_accounts
  FOR EACH ROW EXECUTE FUNCTION protect_play_retention_plan();

-- Keep the new-checkout guard independent of already settled order volume.
CREATE INDEX play_unconsumed_orders ON play_purchases(status, attempts)
  WHERE order_id IS NOT NULL AND consumed_at IS NULL AND refund_approved_at IS NULL
    AND void_hint IS NULL AND review_resolution IS NULL;

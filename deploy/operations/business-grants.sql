\set ON_ERROR_STOP on
\connect xijie_identity
BEGIN;
\ir business-check.sql
GRANT CONNECT ON DATABASE xijie_identity TO xijie_ops_reader;
GRANT USAGE ON SCHEMA public TO xijie_ops_reader;
GRANT SELECT (id,status,registered_at) ON public.accounts TO xijie_ops_reader;
\ir business-verify.sql
COMMIT;

\connect xijie_gifts
BEGIN;
\ir business-check.sql
GRANT CONNECT ON DATABASE xijie_gifts TO xijie_ops_reader;
GRANT USAGE ON SCHEMA public TO xijie_ops_reader;
GRANT SELECT (id,version,snapshot) ON public.gift_catalog_items TO xijie_ops_reader;
GRANT SELECT (id,account_id,quote_id,payment_state,fulfillment_state,created_at)
  ON public.commerce_orders TO xijie_ops_reader;
GRANT SELECT (id,price_amount,currency) ON public.commerce_quotes TO xijie_ops_reader;
-- Only return an already-readable order ID for an exact purchase/support reference.
-- Do not grant the console any direct access to the Play or support tables.
SET LOCAL search_path = pg_catalog;
CREATE OR REPLACE VIEW public.elynear_order_reference WITH (security_barrier=true) AS
  SELECT o.id
    FROM public.play_purchases p
    JOIN public.commerce_orders o ON o.id=p.order_id AND o.account_id=p.account_id
   WHERE p.erased_at IS NULL AND p.id=CASE
     WHEN current_setting('elynear.reference',true) ~ '^ELY-[1-9][0-9]{11}$' THEN
       (SELECT purchase_id FROM public.play_support_cases WHERE ticket=current_setting('elynear.reference',true))
     WHEN current_setting('elynear.reference',true) ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN
       current_setting('elynear.reference',true)::uuid
   END;
REVOKE ALL ON public.elynear_order_reference FROM PUBLIC;
GRANT SELECT (id) ON public.elynear_order_reference TO xijie_ops_reader;
\ir business-verify.sql
COMMIT;

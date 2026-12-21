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
\ir business-verify.sql
COMMIT;

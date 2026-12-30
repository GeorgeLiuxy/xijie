\set ON_ERROR_STOP on
-- Run as postgres after stopping the console. Do not drop owned objects or
-- revoke any grant that was not issued by business-grants.sql.
\ir business-check.sql
ALTER ROLE xijie_ops_reader NOLOGIN;
\connect xijie_identity
BEGIN;
\ir business-check.sql
REVOKE SELECT (id,status,registered_at) ON public.accounts FROM xijie_ops_reader;
REVOKE USAGE ON SCHEMA public FROM xijie_ops_reader;
REVOKE CONNECT ON DATABASE xijie_identity FROM xijie_ops_reader;
COMMIT;
\connect xijie_gifts
BEGIN;
\ir business-check.sql
SELECT to_regclass('public.elynear_order_reference') IS NOT NULL AS has_reference_view \gset
\if :has_reference_view
REVOKE SELECT (id) ON public.elynear_order_reference FROM xijie_ops_reader;
\endif
REVOKE SELECT (id,version,snapshot) ON public.gift_catalog_items FROM xijie_ops_reader;
REVOKE SELECT (id,account_id,quote_id,payment_state,fulfillment_state,created_at)
  ON public.commerce_orders FROM xijie_ops_reader;
REVOKE SELECT (id,price_amount,currency) ON public.commerce_quotes FROM xijie_ops_reader;
REVOKE USAGE ON SCHEMA public FROM xijie_ops_reader;
REVOKE CONNECT ON DATABASE xijie_gifts FROM xijie_ops_reader;
COMMIT;
DROP ROLE xijie_ops_reader;

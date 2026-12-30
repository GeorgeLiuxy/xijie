-- Test effective access (including PUBLIC), not only explicitly issued GRANTs.
DO $$
DECLARE
  reader CONSTANT name := 'xijie_ops_reader';
  allowed CONSTANT text[] := CASE current_database()
    WHEN 'xijie_identity' THEN ARRAY['accounts.id','accounts.status','accounts.registered_at']
    WHEN 'xijie_gifts' THEN ARRAY['commerce_orders.id','commerce_orders.account_id','commerce_orders.quote_id',
      'commerce_orders.payment_state','commerce_orders.fulfillment_state','commerce_orders.created_at',
      'commerce_quotes.id','commerce_quotes.price_amount','commerce_quotes.currency',
      'gift_catalog_items.id','gift_catalog_items.version','gift_catalog_items.snapshot']
  END;
BEGIN
  IF allowed IS NULL OR has_database_privilege(reader,current_database(),'CREATE')
    OR has_schema_privilege(reader,'public','CREATE')
    OR EXISTS (
      SELECT 1 FROM pg_class c WHERE c.relnamespace='public'::regnamespace AND (
        (c.relkind IN ('r','p','v','f','m') AND (
          has_table_privilege(reader,c.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
          OR has_any_column_privilege(reader,c.oid,'INSERT,UPDATE,REFERENCES')
          OR EXISTS (
            SELECT 1 FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped
              AND has_column_privilege(reader,c.oid,a.attnum,'SELECT') IS DISTINCT FROM
                ((c.relname||'.'||a.attname)=ANY(allowed)
                  OR (current_database()='xijie_gifts' AND c.relkind='v' AND c.relname='elynear_order_reference'
                      AND a.attname='id' AND 'security_barrier=true'=ANY(coalesce(c.reloptions,ARRAY[]::text[]))))
          )
        )) OR (c.relkind='S' AND has_sequence_privilege(reader,c.oid,'USAGE,SELECT,UPDATE'))
      )
    ) THEN
    RAISE EXCEPTION 'Unexpected business reader privileges in %',current_database();
  END IF;
END $$;

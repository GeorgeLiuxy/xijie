-- Only a role created for this integration can be changed or removed.
SET search_path=pg_catalog;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_roles r
    WHERE r.rolname='xijie_ops_reader'
      AND shobj_description(r.oid,'pg_authid')='elynear:operations:reader:v1'
      AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls OR r.rolinherit)
      AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE r.oid IN (member,roleid))
  ) THEN
    RAISE EXCEPTION 'Reader role missing, unrelated or elevated';
  END IF;
END $$;

// Match People.snapshotInput and the canonical lowercase identifiers it stores.
// Validation and filtering run inside PostgreSQL. Never return a label, date,
// person ID, memory ID or request token to the checkpoint or restore process.
const id = '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
const monthDay = '^((01|03|05|07|08|10|12)-(0[1-9]|[12][0-9]|3[01])|(04|06|09|11)-(0[1-9]|[12][0-9]|30)|02-(0[1-9]|[12][0-9]))$'
const validity = (strict) => `SELECT 1 AS invalid_keepsakes FROM public.person_keepsakes k
  WHERE (k.request_hash IS NOT NULL AND k.request_hash !~ '^[a-f0-9]{64}$')
    OR jsonb_array_length(k.custom) <> (SELECT count(DISTINCT item->>'id') FROM jsonb_array_elements(k.custom) item)
    OR jsonb_array_length(k.bookmarks) <> (SELECT count(DISTINCT item) FROM jsonb_array_elements(k.bookmarks) item)
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(k.custom) item
      WHERE (CASE WHEN jsonb_typeof(item)='object' THEN
        item-ARRAY['id','person','label','monthDay'] = '{}'::jsonb
        AND item->>'id' ~ '${id}' AND item->>'person' ~ '${id}'
        AND item->>'monthDay' ~ '${monthDay}' AND jsonb_typeof(item->'label')='string'
        AND item->>'label' ~ '[^[:space:]]' AND item->>'label' !~ '[[:cntrl:]]'
        AND length(item->>'label') + length(regexp_replace(item->>'label', U&'[^\\+010000-\\+10FFFF]', '', 'g')) <= 32
        END) IS NOT TRUE)
    OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(k.bookmarks) item
      WHERE (CASE WHEN jsonb_typeof(item)='array' THEN jsonb_array_length(item)=2
        AND item->>0 ~ '${id}' AND item->>1 ~ '${id}' END) IS NOT TRUE)
    OR EXISTS (
      SELECT 1 FROM (
        SELECT item->>'person' AS ref FROM jsonb_array_elements(k.custom) item
        UNION ALL SELECT item->>0 FROM jsonb_array_elements(k.bookmarks) item
      ) refs LEFT JOIN public.persons p ON p.id=CASE WHEN ref ~ '${id}' THEN ref::uuid END
      WHERE p.account_id<>k.account_id ${strict ? "OR p.status IS DISTINCT FROM 'active'" : ''}
    ) LIMIT 1`

export async function checkKeepsakes(runtime,target,strict=false) {
  if ((await runtime.query(target,validity(strict))).length)
    throw Error('Invalid or misowned People keepsake references')
}

// Check ownership before removed or changed persons disappear. The second
// check runs after ordinary FK pruning, with no missing references permitted.
export const guardKeepsakes = strict => `DO $keepsakes$ BEGIN
  IF EXISTS (${validity(strict)}) THEN RAISE EXCEPTION 'Invalid or misowned People keepsake references'; END IF;
END $keepsakes$`

// Only an exact, surviving row may be reduced. Preserve array order and use
// the same revision and idempotency rules as remove_person_keepsakes (013).
// Return the original and independently computed expected row digests. The
// caller checks the former against the checkpoint and the latter after commit.
export const pruneKeepsakes = `WITH filtered AS MATERIALIZED (
  SELECT k.account_id, to_jsonb(k) AS original,
    COALESCE((SELECT jsonb_agg(d.item ORDER BY d.pos)
      FROM jsonb_array_elements(k.custom) WITH ORDINALITY d(item,pos)
      JOIN public.persons p ON p.id=(d.item->>'person')::uuid
      WHERE p.account_id=k.account_id AND p.status='active'), '[]'::jsonb) AS days,
    COALESCE((SELECT jsonb_agg(b.item ORDER BY b.pos)
      FROM jsonb_array_elements(k.bookmarks) WITH ORDINALITY b(item,pos)
      JOIN public.persons p ON p.id=(b.item->>0)::uuid
      WHERE p.account_id=k.account_id AND p.status='active'), '[]'::jsonb) AS marks
  FROM public.person_keepsakes k
), updated AS (
  UPDATE public.person_keepsakes k
  SET custom=f.days, bookmarks=f.marks, version=k.version+1, last_request=NULL, request_hash=NULL
  FROM filtered f WHERE k.account_id=f.account_id AND (f.days<>k.custom OR f.marks<>k.bookmarks)
  RETURNING k.account_id AS account,
    encode(sha256(convert_to(f.original::text,'UTF8')),'hex') AS previous,
    encode(sha256(convert_to((f.original || jsonb_build_object('custom',f.days,'bookmarks',f.marks,
      'version',(f.original->>'version')::int+1,'last_request',NULL,'request_hash',NULL))::text,'UTF8')),'hex') AS expected
)
SELECT COALESCE(json_agg(updated),'[]'::json) AS reductions FROM updated`

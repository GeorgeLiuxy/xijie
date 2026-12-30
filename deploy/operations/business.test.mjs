import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readBusiness } from './business.mjs'

test('business query rejects arbitrary sources and unsafe identifiers before connecting', async () => {
  for (const [kind,id] of [['orders',''],['users',undefined],['users',{}],['users',randomUUID()+"' OR TRUE"],['users',randomUUID()+'\n'],['auth_identities',null]]) {
    await assert.rejects(readBusiness(kind,id),TypeError)
  }
})

test('reference lookup requires the order scope and a single complete reference', async () => {
  for (const [kind,id,source] of [['users',randomUUID(),'reference'], ['orders',null,'reference'],
    ['orders','ELY-12345678','reference'],['orders','ELY-012345678901','reference'],
    ['orders','ELY-123456789012 ','reference'],['orders','ELY-123456789012','id'],['orders',randomUUID(),'other']]) {
    await assert.rejects(readBusiness(kind,id,source),TypeError)
  }
})

test('business reader requires an explicitly configured password file', async () => {
  const before = process.env.PGPASSFILE
  try {
    delete process.env.PGPASSFILE
    await assert.rejects(readBusiness('users',null),/^Error: Business reader unavailable$/)
    process.env.PGPASSFILE = 'relative.pgpass'
    await assert.rejects(readBusiness('orders',randomUUID()),/^Error: Business reader unavailable$/)
  } finally {
    if (before === undefined) delete process.env.PGPASSFILE
    else process.env.PGPASSFILE = before
  }
})

// Opt in with ELYNEAR_TEST_PG_DOCKER=1 and local node:22-alpine and postgres:16-alpine
// images. No production DSNs, network, published ports, or existing databases are used.
test('PostgreSQL 16 migrations, SCRAM, grants, real query projection and safe rollback',
  { skip:process.env.ELYNEAR_TEST_PG_DOCKER !== '1', timeout:120000 }, t => {
  const dir = mkdtempSync(join(tmpdir(),'elynear-ops-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const docker = (args,input) => execFileSync('docker',args,{
    encoding:'utf8',timeout:30000,windowsHide:true,input,stdio:['pipe','pipe','pipe'],
  }).trim()
  const node = docker(['create','--pull=never','--network=none','node:22-alpine'])
  t.after(()=>docker(['rm',node]))
  const pg = docker(['run','--pull=never','--network=none','--rm','-d','--tmpfs','/var/lib/postgresql/data',
    '-e','POSTGRES_PASSWORD='+randomUUID(),'-e','POSTGRES_HOST_AUTH_METHOD=scram-sha-256','postgres:16-alpine'])
  t.after(()=>docker(['rm','-f',pg]))
  const container = (args,input) => docker(['exec','-i','-u','postgres',pg,...args],input)
  docker(['cp',node+':/usr/local/bin/node',join(dir,'node')])
  docker(['cp',join(dir,'node'),pg+':/usr/local/bin/node'])
  docker(['exec',pg,'chmod','755','/usr/local/bin/node'])
  container(['sh','-ec','mkdir -m 700 /tmp/ops; for i in $(seq 1 60); do if pg_isready -h 127.0.0.1 -U postgres >/dev/null; then exit 0; fi; sleep 0.5; done; exit 1'])
  for (const name of ['business.mjs','business-setup.sh','business-grants.sql','business-check.sql','business-verify.sql','business-revoke.sql']) {
    container(['sh','-ec','cat > /tmp/ops/'+name],readFileSync(new URL(name,import.meta.url),'utf8').replaceAll('\r\n','\n'))
  }
  const sql = (dbname,statement) => container(['psql','-X','-qAt','-v','ON_ERROR_STOP=1','-d',dbname],statement)
  const role = 'xijie_ops_reader'
  const init = () => container(['bash','/tmp/ops/business-setup.sh','/tmp/ops/pgpass'])
  const revoke = () => container(['psql','-X','-qAt','-v','ON_ERROR_STOP=1','-d','postgres','-f','/tmp/ops/business-revoke.sql'])
  for (const service of ['identity','gifts']) {
    sql('postgres','CREATE DATABASE xijie_'+service+';')
    const source = new URL('../../backend/services/'+service+'/db/',import.meta.url)
    const migrations = readdirSync(source).filter(name=>name.endsWith('.sql')).sort()
    sql('xijie_'+service,migrations.map(name=>readFileSync(new URL(name,source),'utf8')).join('\n'))
  }
  sql('postgres','CREATE ROLE '+role+' NOLOGIN;')
  assert.throws(init)
  assert.throws(revoke)
  assert.equal(sql('postgres',"SELECT rolcanlogin FROM pg_roles WHERE rolname='xijie_ops_reader'"),'f')
  sql('postgres','DROP ROLE '+role+';')
  init()
  const hash = () => container(['sha256sum','/tmp/ops/pgpass'])
  const initial = hash()
  init()
  assert.equal(hash(),initial)
  const asReader = (db,query) => container(['env','PGPASSFILE=/tmp/ops/pgpass','psql','-X','-w','-qAt',
    '-h','127.0.0.1','-U',role,'-d','xijie_'+db,'-v','ON_ERROR_STOP=1','-c','SET transaction_read_only=off; '+query])
  for (const [db,query] of [
    ['identity','SELECT display_name FROM public.accounts'],
    ['identity','SELECT * FROM public.auth_identities'],
    ['identity','UPDATE public.accounts SET status=\'restricted\''],
    ['identity','CREATE TABLE public.rogue(id int)'],
    ['gifts','SELECT product_snapshot FROM public.commerce_quotes'],
    ['gifts','SELECT * FROM public.play_purchases'],
    ['gifts','SELECT ticket FROM public.play_support_cases'],
    ['gifts','SELECT encrypted_token FROM public.play_purchases'],
    ['gifts','SELECT * FROM public.gift_deliveries'],
    ['gifts','SELECT created_at FROM public.gift_catalog_items'],
    ['gifts','UPDATE public.gift_catalog_items SET version=2'],
    ['gifts','DELETE FROM public.commerce_orders'],
  ]) assert.throws(()=>asReader(db,query),/permission denied/)
  const account = randomUUID(), order = randomUUID(), quote = randomUUID(), purchase = randomUUID(), pending = randomUUID()
  sql('xijie_identity', `
    INSERT INTO accounts(id,display_name,registered_at,updated_at)
      VALUES ('${account}','never return me','2000-01-01 02:00+02',now());
    INSERT INTO accounts(registered_at,updated_at)
      SELECT '2026-01-01 00:00:00+00'::timestamptz + n * interval '1 day',now() FROM generate_series(1,25) n;`)
  const payment=randomUUID(), credit=randomUUID(), lot=randomUUID()
  sql('xijie_gifts', `
    BEGIN;
    INSERT INTO gift_catalog_items(id,version,snapshot) VALUES('paper-crane',1,'{"id":"paper-crane","name":"纸鹤","private":"never expose"}');
    INSERT INTO gifts_account_write_gates(account_id) VALUES ('${account}');
    INSERT INTO commerce_quotes(id,account_id,acceptance_key,request_hash,product_snapshot,channel,price_amount,currency,expires_at)
      VALUES ('${quote}','${account}',gen_random_uuid(),repeat('0',64),'{"private":true,"units":40}','google-play',199,'SGD',now()+interval '1 hour');
    INSERT INTO commerce_orders(id,account_id,quote_id,acceptance_key,request_hash,created_at)
      VALUES ('${order}','${account}','${quote}',gen_random_uuid(),repeat('1',64),'2026-12-09 20:00:00+08');
    INSERT INTO commerce_payment_attempts(id,account_id,order_id,acceptance_key,request_hash,provider,state,finished_at)
      VALUES ('${payment}','${account}','${order}',gen_random_uuid(),repeat('5',64),'google-play','succeeded',now());
    INSERT INTO commerce_verified_evidence(id,account_id,order_id,payment_attempt_id,provider,event_id,transaction_id,outcome,amount,currency,evidence_hash,occurred_at)
      VALUES (gen_random_uuid(),'${account}','${order}','${payment}','google-play','test-event','test-order','paid',199,'SGD',repeat('6',64),now());
    INSERT INTO ledger_transactions(id,account_id,reason,source_id,request_hash,policy_version)
      VALUES ('${credit}','${account}','purchase_credit','${order}',repeat('6',64),'commerce-core-v1');
    INSERT INTO asset_lots(id,account_id,asset_type,asset_id,source,balance_units,policy_version,issuance_transaction_id)
      VALUES ('${lot}','${account}','postage','postage','paid',40,'commerce-core-v1','${credit}');
    INSERT INTO ledger_entries(account_id,transaction_id,line_no,lot_id,direction,units)
      VALUES ('${account}','${credit}',1,'${lot}','credit',40);
    UPDATE commerce_orders SET payment_state='paid',fulfillment_state='fulfilled',paid_at=now(),
      credit_transaction_id='${credit}',version=version+1 WHERE id='${order}';
    INSERT INTO play_environment(mode,package_name,key_id) VALUES('test','local.test',repeat('0',64));
    INSERT INTO play_accounts(account_id,binding) VALUES('${account}',repeat('x',43));
    INSERT INTO play_purchases(id,account_id,mode,package_name,product_id,fingerprint,encrypted_token,order_id,store_order_id,price_minor,status)
      VALUES ('${purchase}','${account}','test','local.test','postage_40',repeat('1',64),'private','${order}','test-order',199,'credited'),
             ('${pending}','${account}','test','local.test','postage_40',repeat('2',64),'private',NULL,NULL,NULL,'pending');
    INSERT INTO play_support_cases(purchase_id,account_id,ticket) VALUES
      ('${purchase}','${account}','ELY-123456789012'),('${pending}','${account}','ELY-123456789013');
    COMMIT;`)
  const check = `
    import { readBusiness, readGiftCatalog } from '/tmp/ops/business.mjs'
    import assert from 'node:assert/strict'
    const gifts=await readGiftCatalog()
    assert.equal(gifts.length,1)
    assert.equal(gifts[0].id,'paper-crane')
    assert.equal(gifts[0].snapshot.name,'纸鹤')
    assert.equal('private' in gifts[0].snapshot,false)
    const latest = await readBusiness('users',null)
    assert.equal(latest.rows.length,20)
    assert.equal(latest.rows[0].createdAt,'2026-01-26T00:00:00.000Z')
    assert.deepEqual(await readBusiness('users','${account.toUpperCase()}'),{rows:[
      {id:'${account}',status:'active',createdAt:'2000-01-01T00:00:00.000Z'}]})
    const expected = {rows:[{id:'${order}',accountId:'${account}',amountMinor:199,currency:'SGD',
      status:'paid',fulfillment:'fulfilled',createdAt:'2026-12-09T12:00:00.000Z'}]}
    assert.deepEqual(await readBusiness('orders',null),expected)
    assert.deepEqual(await readBusiness('orders','${order}'),expected)
    for(const id of ['${purchase}','ELY-123456789012'])assert.deepEqual(await readBusiness('orders',id,'reference'),expected)
    for(const id of ['${pending}','ELY-123456789013','ELY-123456789014','${account}','${order}'])
      assert.deepEqual(await readBusiness('orders',id,'reference'),{rows:[]})
    assert.deepEqual(await readBusiness('orders','${account}'),{rows:[]})
    const parallel = [readBusiness('users',null),readBusiness('orders',null)]
    await assert.rejects(readBusiness('users',null),/unavailable/)
    await Promise.all(parallel)
  `
  container(['env','PGPASSFILE=/tmp/ops/pgpass','node','--input-type=module','-'],check)
  sql('xijie_identity','GRANT SELECT (display_name) ON accounts TO xijie_ops_reader')
  assert.throws(init,/Unexpected business reader privileges/)
  sql('xijie_identity','REVOKE SELECT (display_name) ON accounts FROM xijie_ops_reader')
  revoke()
  assert.equal(sql('postgres',"SELECT count(*) FROM pg_roles WHERE rolname='xijie_ops_reader'"),'0')
  assert.equal(sql('xijie_identity','SELECT count(*) FROM accounts'),'26')
  assert.equal(sql('xijie_gifts','SELECT count(*) FROM commerce_orders'),'1')
  assert.throws(init,/credential exists/)
})

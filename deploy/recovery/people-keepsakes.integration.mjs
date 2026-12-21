// Run with the People dependencies and an isolated XIJIE_TEST_DATABASE_URL.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { createRequire } from 'node:module'
import test from 'node:test'
import { captureSecurityReplay, replaySecurity } from './security-replay.mjs'
import { quarantine } from './policy.mjs'

const target={domain:'people',kind:'target',runId:randomUUID()}
const marker='PRIVATE-KEEPSAKE-TEST'
async function fixture(t) {
  const url=process.env.XIJIE_TEST_DATABASE_URL
  assert.ok(url,'Set XIJIE_TEST_DATABASE_URL to an isolated PostgreSQL database')
  const people=new URL('../../backend/services/people/',import.meta.url)
  const pg=createRequire(new URL('package.json',people))('pg')
  const schema='restore_keepsakes_'+randomUUID().replaceAll('-','')
  const db=new pg.Client({connectionString:url})
  await db.connect()
  await db.query('CREATE SCHEMA '+schema)
  t.after(async()=>{
    await db.query('ROLLBACK')
    await db.query('DROP SCHEMA '+schema+' CASCADE')
    await db.end()
  })
  await db.query('SET search_path='+schema)
  for(const name of (await readdir(new URL('db/',people))).filter(name=>/^\d+.*\.sql$/.test(name)).sort())
    await db.query(await readFile(new URL('db/'+name,people),'utf8'))
  const scoped=sql=>sql.replaceAll('"public".','"'+schema+'".')
    .replaceAll(/\bpublic\.(?=[a-z_])/g,schema+'.').replaceAll("'public'","'"+schema+"'")
  const hidden=new Set([marker])
  const privateCheck=rows=>{
    const text=JSON.stringify(rows)
    for(const value of hidden)assert.ok(!text.includes(value),'Private keepsake value left PostgreSQL')
  }
  const runtime={
    async assertIsolatedTarget(which){
      assert.equal(which,target)
      assert.equal((await db.query('SELECT current_schema() AS name')).rows[0].name,schema)
    },
    async query(which,sql){
      assert.equal(which,target)
      const {rows}=await db.query(scoped(sql))
      privateCheck(rows)
      for(const row of rows){
        if(row.schema===schema)row.schema='public'
        if(row.name?.startsWith(schema+'.'))row.name='public.'+row.name.slice(schema.length+1)
        for(const key of row.foreignKeys??[])if(key.parentSchema===schema)key.parentSchema='public'
      }
      return rows
    },
    async json(which,sql){
      await this.assertIsolatedTarget(which)
      if(!sql.includes('AS reductions FROM updated'))return (await this.query(which,sql))[0]['QUERY PLAN']
      try{
        const rows=(await db.query(scoped(sql))).flatMap(result=>result.rows)
        privateCheck(rows)
        assert.equal(rows.length,1)
        return rows[0].reductions
      }catch(error){await db.query('ROLLBACK');throw error}
    },
    async sql(which,sql){await this.assertIsolatedTarget(which);await db.query(scoped(sql))},
  }
  const person=async account=>{
    const id=randomUUID(),draft=randomUUID(),preview=randomUUID()
    await db.query(`INSERT INTO person_drafts(id,account_id,display_name,relationship,story,authorization_version,created_at,updated_at,expires_at)
      VALUES($1,$2,'synthetic','friend','story',1,now(),now(),now()+interval '1 day')`,[draft,account])
    await db.query(`INSERT INTO person_previews(id,account_id,draft_id,draft_version,authorization_version,suggested_world_id,created_at,expires_at)
      SELECT $1,$2,$3,1,1,id,now(),now()+interval '1 hour' FROM worlds WHERE code='courtyard'`,[preview,account,draft])
    await db.query(`INSERT INTO persons(id,account_id,source_draft_id,source_preview_id,display_name,relationship,story,world_id,created_at,updated_at)
      SELECT $1,$2,$3,$4,'synthetic','friend','story',id,now(),now() FROM worlds WHERE code='courtyard'`,[id,account,draft,preview])
    return {id,draft}
  }
  const save=async (account,ids)=>{
    const custom=ids.map(person=>({id:randomUUID(),person,label:marker,monthDay:'02-29'}))
    const bookmarks=ids.map(person=>[person,randomUUID()])
    const token=randomUUID()
    hidden.add(token)
    for(const day of custom)hidden.add(day.id)
    for(const pair of bookmarks)hidden.add(pair[1])
    await db.query(`INSERT INTO person_keepsakes(account_id,version,custom,bookmarks,last_request,request_hash)
      VALUES($1,7,$2,$3,$4,$5)`,[account,JSON.stringify(custom),JSON.stringify(bookmarks),token,'a'.repeat(64)])
    return {custom,bookmarks}
  }
  const read=async account=>(await db.query('SELECT * FROM person_keepsakes WHERE account_id=$1',[account])).rows[0]
  return {runtime,db,person,save,read}
}

test('People replay removes only invalid references after person or draft changes, preserving order and revision fences',async t=>{
  const {runtime,db,person,save,read}=await fixture(t)
  const owner=randomUUID(),peer=randomUUID(),empty=randomUUID()
  const left=await person(owner),renamed=await person(owner),edited=await person(owner),right=await person(owner)
  const last=await person(empty)
  const original=await save(owner,[left.id,renamed.id,edited.id,right.id])
  await save(peer,[(await person(peer)).id])
  await save(empty,[last.id])
  const intact=await read(peer)
  const baseline=await captureSecurityReplay(runtime,target)
  await db.query('BEGIN')
  await db.query("UPDATE persons SET display_name='changed' WHERE id IN ($1,$2)",[renamed.id,last.id])
  await db.query("UPDATE person_drafts SET story='new' WHERE id=$1",[edited.draft])
  const latest=await captureSecurityReplay(runtime,target)
  await db.query('ROLLBACK')
  const originalPoint=structuredClone(latest)
  const proof=await replaySecurity(runtime,target,latest,{baseline})
  assert.equal(proof.foreignReferencesClosed,true)
  assert.deepEqual(latest,originalPoint)
  const filtered=await read(owner)
  assert.deepEqual(filtered.custom,[original.custom[0],original.custom[3]])
  assert.deepEqual(filtered.bookmarks,[original.bookmarks[0],original.bookmarks[3]])
  for(const row of [filtered,await read(empty)]){
    assert.equal(row.version,8)
    assert.equal(row.last_request,null)
    assert.equal(row.request_hash,null)
  }
  assert.deepEqual((await read(empty)).custom,[])
  assert.deepEqual((await read(empty)).bookmarks,[])
  assert.deepEqual(await read(peer),intact)
  const point=await captureSecurityReplay(runtime,target)
  await replaySecurity(runtime,target,point)
  assert.deepEqual(await read(owner),filtered)
  assert.equal((await quarantine(runtime,target)).releaseReady,false)
})

test('People rejects malformed or cross-account keepsakes before removing a changed person',async t=>{
  const {runtime,db,person,save,read}=await fixture(t)
  const owner=randomUUID(),mine=await person(owner),other=await person(randomUUID())
  const {custom:[day],bookmarks:[pair]}=await save(owner,[mine.id])
  const baseline=await captureSecurityReplay(runtime,target)
  const latest=structuredClone(baseline)
  for(const row of latest.tables.find(t=>t.name==='persons').rows)row.hash='f'.repeat(64)
  const corrupt=[
    [[{...day,person:other.id}],[]], [[],[[other.id,pair[1]]]],
    [[null],[]],[[day,day],[]],[[{...day,monthDay:'02-30'}],[]],
    [[{...day,label:'🌙'.repeat(17)}],[]],[[{...day,unexpected:'field'}],[]],
    [[],[pair,pair]], [[],[[mine.id,'invalid']]], [[],[{}]], [[],[[mine.id]]],
  ]
  for(const [days,marks] of corrupt){
    await db.query('UPDATE person_keepsakes SET custom=$1,bookmarks=$2 WHERE account_id=$3',
      [JSON.stringify(days),JSON.stringify(marks),owner])
    await assert.rejects(captureSecurityReplay(runtime,target),/Invalid or misowned/)
    await assert.rejects(replaySecurity(runtime,target,latest,{baseline}),/Invalid or misowned/)
    assert.equal((await db.query('SELECT count(*) FROM persons')).rows[0].count,'2')
    assert.equal((await read(owner)).version,7)
  }
  await db.query('UPDATE person_keepsakes SET custom=$1,bookmarks=$2',[JSON.stringify([day]),JSON.stringify([[randomUUID(),pair[1]]])])
  await assert.rejects(quarantine(runtime,target),/Invalid or misowned/)
})

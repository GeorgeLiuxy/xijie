import {createHash,randomInt} from 'node:crypto'
import type {Pool,PoolClient} from 'pg'
import {schedulingAvailable} from './worker-presence.js'
import {ConversationError,dependencyUnavailable,invalid,notFound} from './contracts.js'
import type {ContextProvider,EncounterPerson} from './dependencies.js'
import {chooseEncounterScene,chooseOuting,nextWalkHours,pursuits,type Activity,type Opening,type Outcome,type Pursuit,type Exchange,type Role,type PastOuting,type PracticeStep} from './encounter-scenes.js'

type Plan={account_id:string;person_id:string;world_id:string;world_version:number;world_code:EncounterPerson['worldCode'];account_version:number;person_access_version:number;storage_version:number;enabled:boolean;version:number;interest:Pursuit|null}
type Event={id:string;a_account:string;a_person:string;b_account:string;b_person:string;activity:Activity;world_code:Plan['world_code'];occurred_at:Date;previous_activity:Activity|null;previous_id:string|null;scene_version:1|null;opening:Opening|null;outcome:Outcome|null;resumed:boolean;pursuit:Pursuit|null;exchange:Exchange|null;initiative:Role|null;practice_step:PracticeStep|null;influence:'changed_turn'|'kept_practice'|null}
type Authority={person:EncounterPerson;accountVersion:number;storageVersion:number;allowed:boolean}
const belongs='((a_account=$1 AND a_person=$2) OR (b_account=$1 AND b_person=$2))'
const historyWindow="occurred_at>clock_timestamp()-interval '30 days'"
const pairPredicate=`((earlier.a_account=e.a_account AND earlier.a_person=e.a_person AND earlier.b_account=e.b_account AND earlier.b_person=e.b_person)
  OR (earlier.a_account=e.b_account AND earlier.a_person=e.b_person AND earlier.b_account=e.a_account AND earlier.b_person=e.a_person))`
const sameRights=(p:Plan,s:Authority)=>s.allowed&&p.account_version===s.accountVersion&&p.storage_version===s.storageVersion&&p.person_access_version===s.person.accessVersion
// A pending enable form is valid only for the account, person and storage
// permissions the owner saw. Versions on these three authorities are monotonic.
const settingsVersion=(p:Plan|undefined,s:Authority)=>p
  ? p.version+Math.max(0,s.accountVersion-p.account_version)+Math.max(0,s.person.accessVersion-p.person_access_version)+Math.max(0,s.storageVersion-p.storage_version)
  : Math.max(1,s.accountVersion+s.person.accessVersion+s.storageVersion-2)
const samePlace=(p:Plan,s:Authority)=>s.person.worldEnabled&&s.person.worldId===p.world_id&&s.person.worldVersion===p.world_version
const unavailable=(error:unknown)=>error instanceof ConversationError&&[403,404].includes(error.status)
export function encounterInput(value:unknown){
  if(!value||typeof value!=='object'||!('enabled' in value)||typeof value.enabled!=='boolean')throw invalid()
  const worldVersion='worldVersion' in value?value.worldVersion:undefined
  const interest='interest' in value?value.interest:undefined
  if(Object.keys(value).some(k=>!['enabled','worldVersion','interest'].includes(k))||value.enabled&&(!Number.isSafeInteger(worldVersion)||Number(worldVersion)<1)
    ||!value.enabled&&(worldVersion!==undefined||interest!==undefined)||interest!==undefined&&interest!=='auto'&&!pursuits.some(p=>p===interest))throw invalid()
  return {enabled:value.enabled,worldVersion:worldVersion as number|undefined,interest:interest as Pursuit|'auto'|undefined}
}
function project(personId:string,row:Event){
  const scene=row.scene_version===1&&row.opening&&row.outcome?{version:row.scene_version,opening:row.opening,outcome:row.outcome}:undefined
  return {id:row.id,activity:row.activity,world:row.world_code,role:row.a_person===personId?'first' as const:'second' as const,
    occurredAt:row.occurred_at.toISOString(),repeat:!!row.previous_activity,...(row.previous_activity?{previousActivity:row.previous_activity}:{}),
    ...(row.previous_id?{previousEncounterId:row.previous_id}:{}),
    ...(row.pursuit&&row.exchange&&row.initiative?{social:{pursuit:row.pursuit,exchange:row.exchange,initiative:row.initiative,...(row.influence?{influence:row.influence}:{}),...(row.practice_step?{step:row.practice_step}:{})}}:{}),
    ...(scene?{scene}:{}),...(row.resumed?{resumed:true as const}:{})}
}

export class EncounterStore{
  constructor(private pool:Pool,private deps:ContextProvider,private draw:(max:number)=>number=randomInt){}
  private async authority(accountId:string,personId:string):Promise<Authority>{
    if(!this.deps.encounterPerson)throw dependencyUnavailable()
    const [account,person]=await Promise.all([this.deps.account(accountId),this.deps.encounterPerson(accountId,personId)])
    return {accountVersion:account.accessVersion,storageVersion:account.storyStorage.authorizationVersion,allowed:account.storyStorage.allowed,person}
  }
  private async transaction<T>(accounts:string[],run:(db:PoolClient)=>Promise<T>){
    const db=await this.pool.connect()
    try{
      await db.query('BEGIN')
      for(const account of [...new Set(accounts)].sort()){
        await db.query("SELECT pg_advisory_xact_lock(hashtextextended('xijie:conversations:erasure:' || $1,0))",[account])
        if((await db.query('SELECT 1 FROM account_erasure_fences WHERE account_id=$1 AND erased_at IS NOT NULL',[account])).rowCount)throw notFound()
      }
      const result=await run(db)
      await db.query('COMMIT');return result
    }catch(e){await db.query('ROLLBACK');throw e}finally{db.release()}
  }
  private async plan(account:string,person:string,db:Pool|PoolClient=this.pool){
    return (await db.query<Plan>('SELECT * FROM encounter_plans WHERE account_id=$1 AND person_id=$2',[account,person])).rows[0]
  }
  private settings(personId:string,p:Plan|undefined,s:Authority,available:boolean){
    return {personId,schedulingAvailable:available,enabled:!!p?.enabled&&sameRights(p,s)&&samePlace(p,s),version:settingsVersion(p,s),worldVersion:s.person.worldVersion,
      ...(p?.interest&&sameRights(p,s)?{interest:p.interest}:{})}
  }
  async state(account:string,person:string){
    const [p,s,available]=await Promise.all([this.plan(account,person),this.authority(account,person),schedulingAvailable(this.pool)])
    return this.settings(person,p,s,available)
  }
  async set(account:string,person:string,key:string,version:number,input:ReturnType<typeof encounterInput>){
    const {enabled,worldVersion}=input,s=await this.authority(account,person)
    return this.transaction([account],async db=>{
      const p=await this.plan(account,person,db)
      const available=await schedulingAvailable(db)
      const expected=input.interest===undefined?JSON.stringify([version,enabled,worldVersion]):
        createHash('sha256').update(JSON.stringify([version,enabled,worldVersion,input.interest])).digest('hex')
      const prev=(await db.query('SELECT request_hash FROM conversation_commands WHERE account_id=$1 AND operation=$2 AND target=$3 AND idempotency_key=$4',[account,'encounter-plan',person,key])).rows[0]
      if(prev){if(prev.request_hash!==expected)throw new ConversationError(409,'IDEMPOTENCY_CONFLICT','This request key has already been used.');return this.settings(person,p,s,available)}
      if(version!==settingsVersion(p,s))throw new ConversationError(412,'VERSION_CONFLICT','The encounter settings changed.')
      if(enabled&&!s.allowed)throw new ConversationError(403,'STORAGE_PERMISSION_REQUIRED','Story storage permission is required.')
      if(enabled&&(!s.person.worldEnabled||s.person.worldVersion!==worldVersion))throw new ConversationError(409,'WORLD_CONTEXT_CHANGED','The current world changed.')
      if(enabled&&!available)throw new ConversationError(409,'ENCOUNTER_SCHEDULER_UNAVAILABLE','New encounters are temporarily unavailable.')
      if(p&&!sameRights(p,s))await db.query('DELETE FROM encounter_events WHERE '+belongs,[account,person])
      const interest=input.interest===undefined?(p&&sameRights(p,s)?p.interest:null):input.interest==='auto'?null:input.interest
      const updated=(await db.query<Plan>(`INSERT INTO encounter_plans(account_id,person_id,enabled,version,world_id,world_version,world_code,account_version,person_access_version,storage_version,interest)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(account_id,person_id) DO UPDATE SET
        enabled=EXCLUDED.enabled,version=EXCLUDED.version,world_id=EXCLUDED.world_id,world_version=EXCLUDED.world_version,world_code=EXCLUDED.world_code,
        account_version=EXCLUDED.account_version,person_access_version=EXCLUDED.person_access_version,storage_version=EXCLUDED.storage_version,interest=EXCLUDED.interest RETURNING *`,
        [account,person,enabled,version+1,s.person.worldId,s.person.worldVersion,s.person.worldCode,s.accountVersion,s.person.accessVersion,s.storageVersion,interest])).rows[0]
      await db.query("INSERT INTO conversation_commands(account_id,operation,target,idempotency_key,request_hash,response) VALUES($1,'encounter-plan',$2,$3,$4,'{}')",[account,person,key,expected])
      return this.settings(person,updated,s,available)
    })
  }
  async history(account:string,person:string){
    const [p,s]=await Promise.all([this.plan(account,person),this.authority(account,person)])
    if(!p||!sameRights(p,s))return []
    // Determine recipients only from committed participant rows. Never accept
    // a peer ID from a caller or feed public encounters into private AI memory.
    const events=(await this.pool.query<Event>('SELECT * FROM encounter_events WHERE '+belongs+' AND '+historyWindow+' ORDER BY occurred_at DESC,id DESC LIMIT 30',[account,person])).rows
    const visible:string[]=[]
    const checks=new Map<string,boolean>()
    for(const event of events){
      const a=event.a_account===account
      const peer=a?event.b_account:event.a_account,id=a?event.b_person:event.a_person
      if(!checks.has(id)){
        try{
          const [peerPlan,rights]=await Promise.all([this.plan(peer,id),this.authority(peer,id)])
          checks.set(id,!!peerPlan&&sameRights(peerPlan,rights))
        }catch(e){if(!unavailable(e))throw e;checks.set(id,false)}
      }
      if(checks.get(id))visible.push(event.id)
    }
    if(!visible.length)return []
    const latest=await this.authority(account,person)
    if(!sameRights(p,latest))return []
    // A withdrawal or erasure while checking peers wins.
    const query=`SELECT e.*,previous.activity AS previous_activity,
      CASE WHEN previous.id=ANY($3::uuid[]) THEN previous.id END AS previous_id,
      CASE WHEN previous.id=e.social_source THEN CASE WHEN previous.exchange='declined' THEN 'changed_turn' ELSE 'kept_practice' END END AS influence,
      COALESCE(previous.id=e.resumed_from AND previous.outcome='deferred',false) AS resumed
      FROM encounter_events e LEFT JOIN LATERAL
      (SELECT earlier.id,earlier.activity,earlier.outcome,earlier.exchange FROM encounter_events earlier WHERE earlier.world_code=e.world_code
      AND earlier.occurred_at>clock_timestamp()-interval '30 days' AND (earlier.occurred_at,earlier.id)<(e.occurred_at,e.id)
      AND `+pairPredicate+` ORDER BY earlier.occurred_at DESC,earlier.id DESC LIMIT 1) previous ON true
      WHERE `+belongs+' AND e.id=ANY($3::uuid[]) AND '+historyWindow+' ORDER BY e.occurred_at DESC,e.id DESC'
    return (await this.pool.query<Event>(query,[account,person,visible])).rows.map(e=>project(person,e))
  }
  async withdraw(account:string,person:string,eventId:string){
    await this.authority(account,person)
    // DELETE is naturally retryable. Foreign and unknown IDs have the same
    // empty result and cannot disclose event membership.
    await this.pool.query('DELETE FROM encounter_events WHERE '+belongs+' AND id=$3',[account,person,eventId])
    return {withdrawn:true}
  }
  private async refresh(p:Plan){
    let s:Authority|undefined
    try{s=await this.authority(p.account_id,p.person_id)}catch(e){if(!unavailable(e))throw e}
    await this.transaction([p.account_id],async db=>{
      if(!s){
        await db.query('DELETE FROM encounter_plans WHERE account_id=$1 AND person_id=$2 AND version=$3',[p.account_id,p.person_id,p.version])
      }else if(!sameRights(p,s)){
        const nextVersion=settingsVersion(p,s)+(p.enabled?1:0)
        const updated=await db.query(`UPDATE encounter_plans SET enabled=false,interest=NULL,version=$4,account_version=$5,
          person_access_version=$6,storage_version=$7,check_at=clock_timestamp()+interval '2 hours'
          WHERE account_id=$1 AND person_id=$2 AND version=$3`,[p.account_id,p.person_id,p.version,nextVersion,s.accountVersion,s.person.accessVersion,s.storageVersion])
        if(updated.rowCount)await db.query('DELETE FROM encounter_events WHERE '+belongs,[p.account_id,p.person_id])
      }else{
        const disable=p.enabled&&!samePlace(p,s)
        await db.query("UPDATE encounter_plans SET check_at=clock_timestamp()+interval '2 hours',enabled=enabled AND NOT $4,version=version+CASE WHEN $4 THEN 1 ELSE 0 END WHERE account_id=$1 AND person_id=$2 AND version=$3",[p.account_id,p.person_id,p.version,disable])
      }
    })
  }
  private async sweep(){
    await this.pool.query("DELETE FROM encounter_events WHERE occurred_at<=clock_timestamp()-interval '30 days'")
    const stale=(await this.pool.query<Plan>('SELECT * FROM encounter_plans WHERE check_at<=clock_timestamp() ORDER BY check_at LIMIT 1')).rows[0]
    if(stale){
      try{await this.refresh(stale)}catch(error){
        if(!unavailable(error))await this.transaction([stale.account_id],async db=>{
          await db.query("UPDATE encounter_plans SET check_at=clock_timestamp()+interval '10 minutes' WHERE account_id=$1 AND person_id=$2 AND version=$3",[stale.account_id,stale.person_id,stale.version])
        })
      }
    }
  }
  async runCycle(limit=8){
    if(!Number.isSafeInteger(limit)||limit<1||limit>32)throw invalid()
    await this.sweep()
    let matched=0,attempted=0
    for(;attempted<limit;attempted++){
      const result=await this.matchOne()
      if(result===null)break
      if(result)matched++
    }
    return {attempted,matched,full:attempted===limit}
  }
  private async matchOne():Promise<boolean|null>{
    const a=(await this.pool.query<Plan>(`SELECT p.* FROM encounter_plans p WHERE enabled AND next_at<=clock_timestamp() AND EXISTS
      (SELECT 1 FROM encounter_plans q WHERE q.enabled AND q.world_id=p.world_id AND q.account_id<>p.account_id AND q.next_at<=clock_timestamp())
      ORDER BY p.next_at,p.person_id LIMIT 1`)).rows[0]
    if(!a)return null
    const b=(await this.pool.query<Plan>(`SELECT q.* FROM (SELECT * FROM encounter_plans WHERE enabled AND world_id=$1 AND account_id<>$2 AND next_at<=clock_timestamp()
      ORDER BY next_at,person_id LIMIT 32) q LEFT JOIN LATERAL (
        SELECT exchange FROM encounter_events WHERE world_code=$4 AND `+historyWindow+`
        AND (((a_account,a_person)=($2,$3) AND (b_account,b_person)=(q.account_id,q.person_id))
          OR ((b_account,b_person)=($2,$3) AND (a_account,a_person)=(q.account_id,q.person_id)))
        ORDER BY occurred_at DESC,id DESC LIMIT 1) last_walk ON true
      ORDER BY -ln(1-random()) / CASE last_walk.exchange WHEN 'collaborated' THEN 3 WHEN 'joined' THEN 2
        WHEN 'traded' THEN 2 WHEN 'declined' THEN 0.65 ELSE 1 END LIMIT 1`,[a.world_id,a.account_id,a.person_id,a.world_code])).rows[0]
    if(!b)return null
    // Check both live sources before acquiring local row locks. Local opt-outs
    // and erasures are serialized again inside the transaction.
    for(let pass=0;pass<2;pass++){
      const checks=await Promise.all([a,b].map(async p=>{
        try{return await this.authority(p.account_id,p.person_id)}
        catch(error){
          if(unavailable(error))return undefined
          await this.transaction([p.account_id],async db=>{
            await db.query("UPDATE encounter_plans SET next_at=GREATEST(next_at,clock_timestamp()+interval '5 minutes') WHERE account_id=$1 AND person_id=$2 AND version=$3",[p.account_id,p.person_id,p.version])
          })
          throw error
        }
      }))
      const invalidIndex=checks.findIndex((s,i)=>!s||!sameRights([a,b][i],s)||!samePlace([a,b][i],s))
      if(invalidIndex>=0){await this.refresh([a,b][invalidIndex]);return false}
    }
    return this.transaction([a.account_id,b.account_id],async db=>{
      const eligible=(await db.query<Plan>(`SELECT * FROM encounter_plans WHERE enabled AND next_at<=clock_timestamp()
        AND ((account_id=$1 AND person_id=$2 AND version=$3) OR (account_id=$4 AND person_id=$5 AND version=$6))
        ORDER BY account_id,person_id FOR UPDATE`,[a.account_id,a.person_id,a.version,b.account_id,b.person_id,b.version])).rows
      if(eligible.length!==2)return false
      const participants=[a.account_id,a.person_id,b.account_id,b.person_id,a.world_code]
      const recent=(await db.query<PastOuting & {within_week:boolean}>(`SELECT earlier.id,earlier.activity,earlier.opening,earlier.outcome,earlier.pursuit,earlier.exchange,earlier.practice_step,
        earlier.occurred_at>clock_timestamp()-interval '7 days' AS within_week,
        CASE earlier.initiative WHEN 'first' THEN earlier.a_person WHEN 'second' THEN earlier.b_person END AS lead_person FROM encounter_events earlier CROSS JOIN
        (SELECT $1::uuid AS a_account,$2::uuid AS a_person,$3::uuid AS b_account,$4::uuid AS b_person) e
        WHERE earlier.world_code=$5 AND `+historyWindow+' AND '+pairPredicate+' ORDER BY earlier.occurred_at DESC,earlier.id DESC LIMIT 3 FOR KEY SHARE OF earlier',participants)).rows
      // Even in a two-resident world, frequent companions sometimes go their
      // separate ways. No partner is excluded and no first meeting is delayed.
      const meet=this.draw(4)>=(recent[1]?.within_week?2:1)
      if(meet){
        const scene=chooseEncounterScene(recent,this.draw)
        const outing=chooseOuting([a,b],recent,this.draw)
        await db.query(`INSERT INTO encounter_events(a_account,a_person,b_account,b_person,world_code,activity,scene_version,opening,outcome,resumed_from,pursuit,initiative,exchange,social_source,practice_step)
          VALUES($1,$2,$3,$4,$5,$6,1,$7,$8,$9,$10,$11,$12,$13,$14)`,[...participants,scene.activity,scene.opening,scene.outcome,scene.resumedFrom,outing.pursuit,outing.initiative,outing.exchange,outing.source,outing.step??null])
      }
      for(const p of eligible){
        const hours=nextWalkHours(p.person_id,meet,this.draw)
        await db.query("UPDATE encounter_plans SET next_at=clock_timestamp()+$3*interval '1 hour' WHERE account_id=$1 AND person_id=$2",[p.account_id,p.person_id,hours])
      }
      return meet
    })
  }
}

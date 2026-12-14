import {createHash,randomUUID} from 'node:crypto'
import {check} from './errors.mjs'

const hash = token => createHash('sha256').update('privacy-case-v1/'+token).digest('hex')
const exact = (v, keys) => v && typeof v==='object' && !Array.isArray(v) &&
  Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k))
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const age = 30*86400000
function message(value) {
  check(typeof value==='string' && value.trim().length>0 && value.length<=600 &&
    !/[\x00-\x09\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(value),'请检查留言长度和格式。')
  check(!/(?:[\da-f]{4}-){7}[\da-f]{4}|\b[A-Za-z0-9_-]{43}\b|(?:密码|验证码|恢复码|password|verification code)\s*[:：=]\s*\S+/i.test(value),'请移除密码和验证码。')
  return value.trim()
}
// No account or session identifiers. A case never authorizes an account action.
export function privacyCases(db, clock, transaction) {
  db.exec(`CREATE TABLE IF NOT EXISTS privacy_cases (
    id TEXT PRIMARY KEY, proof TEXT UNIQUE NOT NULL, topic TEXT NOT NULL,
    locale TEXT NOT NULL, state TEXT NOT NULL, version INTEGER NOT NULL,
    thread TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS privacy_removed (proof TEXT PRIMARY KEY, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS privacy_expiry ON privacy_cases(expires);
    CREATE INDEX IF NOT EXISTS privacy_queue ON privacy_cases(updated DESC,id);`)
  const sweep=()=>transaction(()=>{
    const now=clock()
    db.prepare('DELETE FROM privacy_removed WHERE expires<=?').run(now)
    db.prepare('INSERT OR IGNORE INTO privacy_removed SELECT proof,expires+86400000 FROM privacy_cases WHERE expires<=? AND expires>?').run(now,now-86400000)
    return db.prepare('DELETE FROM privacy_cases WHERE expires<=?').run(now)
  })
  sweep()
  const view = r => ({id:r.id,topic:r.topic,locale:r.locale,state:r.state,version:r.version,
    messages:JSON.parse(r.thread),created:r.created,updated:r.updated,expires:r.expires})
  function append(r,v,staff) {
    check(r && Number.isSafeInteger(v.version) && r.version===v.version,'工单有更新，请先刷新。',409)
    check(r.state!=='closed','工单已结束。',409)
    const thread=JSON.parse(r.thread)
    check(thread.length<(staff?30:29) && (staff || r.state==='answered'),'请等待回复或另开工单。',409)
    const at=clock(), state=staff?v.state:'open'
    check(!staff || ['answered','closed'].includes(state),'状态无效。')
    check(thread.length<29 || state==='closed','请回复并结束此工单。',409)
    thread.push({from:staff?'staff':'user',text:message(v.text),at})
    db.prepare('UPDATE privacy_cases SET state=?,thread=?,version=version+1,updated=? WHERE id=?')
      .run(state,JSON.stringify(thread),at,r.id)
    return view(db.prepare('SELECT * FROM privacy_cases WHERE id=?').get(r.id))
  }
  function customer(v) {
    check(typeof v?.code==='string' && /^[a-zA-Z0-9_-]{43}$/.test(v.code),'查询码无效。')
    const proof=hash(v.code)
    sweep()
    return transaction(()=>{
      const read=()=>db.prepare('SELECT * FROM privacy_cases WHERE proof=?').get(proof)
      const r=read()
      if(v.action==='create'){
        check(!db.prepare('SELECT 1 FROM privacy_removed WHERE proof=?').get(proof),'该工单已删除。',409)
        check(exact(v,['action','code','topic','locale','text']) && ['privacy','access','deletion'].includes(v.topic)
          && ['zh-CN','en'].includes(v.locale),'请选择问题类型。')
        const text=message(v.text)
        if(r) {
          check(r.topic===v.topic && r.locale===v.locale && JSON.parse(r.thread)[0].text===text,'提交内容有变化，请凭码查询。',409)
          return view(r)
        }
        const now=clock()
        check(db.prepare('SELECT count(*) n FROM privacy_cases WHERE created>?').get(now-3600000).n<150,'请稍后再试。',429)
        db.prepare('INSERT INTO privacy_cases VALUES(?,?,?,?,?,?,?,?,?,?)').run(randomUUID(),proof,v.topic,v.locale,'open',1,
          JSON.stringify([{from:'user',text,at:now}]),now,now,now+age)
        return view(read())
      }
      check(r,'查询码无效或已过期。',404)
      if(v.action==='read' && exact(v,['action','code']))return view(r)
      if(v.action==='forget' && exact(v,['action','code','version'])){
        check(v.version===r.version,'工单有更新，请先刷新。',409)
        db.prepare('INSERT INTO privacy_removed VALUES(?,?)').run(proof,clock()+86400000)
        db.prepare('DELETE FROM privacy_cases WHERE id=?').run(r.id)
        return {removed:true}
      }
      check(v.action==='reply' && exact(v,['action','code','version','text']),'请求格式无效。')
      return append(r,v,false)
    })
  }
  function staff(v) {
    sweep()
    return transaction(()=>{
      if(exact(v,['offset']) && Number.isSafeInteger(v.offset) && v.offset>=0 && v.offset<200000){
        const rows=db.prepare("SELECT id,topic,locale,state,version,updated,expires FROM privacy_cases ORDER BY CASE state WHEN 'open' THEN 0 WHEN 'answered' THEN 1 ELSE 2 END, updated DESC,id LIMIT 26 OFFSET ?").all(v.offset)
        return {cases:rows.slice(0,25),more:rows.length>25}
      }
      check(typeof v?.id==='string' && uuid.test(v.id),'工单编号无效。')
      const r=db.prepare('SELECT * FROM privacy_cases WHERE id=?').get(v.id)
      check(r,'工单已删除或已过期。',404)
      if(exact(v,['id']))return view(r)
      check(exact(v,['id','version','text','state']),'请检查回复内容。')
      return append(r,v,true)
    })
  }
  return {customer,staff,sweep}
}

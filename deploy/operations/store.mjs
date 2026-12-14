import { DatabaseSync } from 'node:sqlite'
import { privacyCases } from './privacy-cases.mjs'
import { analytics, validActivity } from './analytics.mjs'
import { randomBytes, randomUUID, createHash } from 'node:crypto'

export const platforms = ['android', 'ios', 'web']
export const images = ['tide-sunset', 'courtyard-day', 'isles-night', 'cabin-sunset']
import { check } from './errors.mjs'
export { check, OperationError } from './errors.mjs'
function keys(data, expected) {
  check(data && typeof data === 'object' && !Array.isArray(data)
    && Object.keys(data).length === expected.length && expected.every(k => Object.hasOwn(data, k)),
    '请求字段无效')
}
function plain(value, max, multiline = false) {
  check(typeof value === 'string' && value.trim() && value.length <= max
    && !/[<>\p{Cc}\p{Cf}]/u.test(multiline ? value.replaceAll('\n', '') : value),
    '请检查文案长度和特殊字符')
  return value.trim()
}
const digest = value => createHash('sha256').update(value).digest('hex')
const locales = ['zh', 'en']
const nativePlatforms = ['android','ios']
function validBuild(platform, build) {
  if (typeof build !== 'string') return false
  // iOS CFBundleVersion can have one, two, or three numeric components.
  // The operator's integer threshold applies to the leading component.
  const pattern = platform==='ios' ? /^\d{1,12}(?:\.\d{1,8}){0,2}$/ : /^\d{1,10}$/
  if (!nativePlatforms.includes(platform) || !pattern.test(build)) return false
  const major = Number(build.split('.')[0])
  return major>0 && (platform==='ios' || major<=2147483647)
}

export function openStore(file, clock = Date.now, identityConfigured = false) {
  const db = new DatabaseSync(file)
  db.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL;" +
    "CREATE TABLE IF NOT EXISTS slot (id INTEGER PRIMARY KEY CHECK(id=1), content TEXT NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS history (revision INTEGER PRIMARY KEY, action TEXT NOT NULL, at TEXT NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS counters (revision INTEGER, platform TEXT, delivered INTEGER DEFAULT 0, displayed INTEGER DEFAULT 0, PRIMARY KEY(revision,platform));" +
    "CREATE TABLE IF NOT EXISTS receipts (hash TEXT PRIMARY KEY, revision INTEGER, platform TEXT, expires INTEGER, seen INTEGER DEFAULT 0);" +
    "CREATE INDEX IF NOT EXISTS receipts_expiry ON receipts(expires);")
  db.prepare('INSERT OR IGNORE INTO slot VALUES(1,?)').run(JSON.stringify({revision:0,draft:null,live:null,previous:null}))
  const stats = analytics(db, clock, identityConfigured)
  const read = () => JSON.parse(db.prepare('SELECT content FROM slot WHERE id=1').get().content)
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      db.exec('COMMIT')
      return result
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  function snapshot(s) {
    const metrics = db.prepare('SELECT platform, delivered, displayed FROM counters WHERE revision=?')
      .all(s.live && s.live.endsAt > clock() ? s.live.revision : -1)
    return {...s, metrics:platforms.map(platform=>metrics.find(m=>m.platform===platform)
      || {platform,delivered:0,displayed:0}),
      history: db.prepare('SELECT revision,action,at FROM history ORDER BY revision DESC LIMIT 30').all()}
  }
  function change(action, body) {
    check(['save','publish','stop','rollback'].includes(action),'未知操作',404)
    const fields = action==='save' ? ['revision','title','message','locale','image','targets','endsAt'] : ['revision']
    if (action==='save' && Object.hasOwn(body??{},'minBuilds')) fields.push('minBuilds')
    keys(body,fields)
    return transaction(()=>{
      const s = read(), now=clock()
      check(s.revision===body.revision,'内容已更新，请刷新后核对',409)
      const revision = ++s.revision
      if (action==='save') {
        const {title,message,locale,image,targets,endsAt}=body
        check(locales.includes(locale) && images.includes(image),'语言或场景无效')
        check(Array.isArray(targets) && targets.length && targets.length===new Set(targets).size
          && targets.every(t=>platforms.includes(t)),'请检查投放客户端')
        const minBuilds=Object.hasOwn(body,'minBuilds') ? body.minBuilds : s.draft?.minBuilds ?? {android:null,ios:null}
        keys(minBuilds,nativePlatforms)
        check(nativePlatforms.every(name=>minBuilds[name]===null || (targets.includes(name)
          && Number.isInteger(minBuilds[name]) && minBuilds[name]>0 && minBuilds[name]<=2147483647)),'请检查各端最低构建号')
        check(Number.isSafeInteger(endsAt) && endsAt > now && Number.isFinite(new Date(endsAt).getTime()),'请选择有效的结束时间')
        s.draft = {id:s.draft?.id ?? randomUUID(),revision,title:plain(title,30),message:plain(message,120,true),
          locale,image,targets,endsAt,minBuilds}
      } else if (action==='stop') {
        check(s.live && s.live.endsAt>now,'当前没有投放')
        s.previous=s.live
        s.live=null
      } else {
        const candidate=action==='publish'?s.draft:s.previous
        check(candidate && candidate.endsAt>now,'没有可发布的有效版本')
        s.previous=s.live
        s.live={...candidate,revision}
        if (action==='publish') s.draft=null
      }
      db.prepare('UPDATE slot SET content=? WHERE id=1').run(JSON.stringify(s))
      db.prepare('INSERT INTO history VALUES(?,?,?)').run(revision,action,new Date(now).toISOString())
      if(action!=='save')db.exec('DELETE FROM receipts')
      return snapshot(s)
    })
  }
  function resolve(body) {
    const fields=['platform','webRevision','slot','locale']
    if (Object.hasOwn(body??{},'build')) fields.push('build')
    keys(body,fields)
    const {platform,webRevision,slot,locale,build}=body
    check(build==null || validBuild(platform,build),'构建号无效')
    return transaction(()=>{
      const {live}=read(), now=clock()
      db.prepare('DELETE FROM receipts WHERE expires<=?').run(now)
      if (!live || live.endsAt<=now || slot!=='home.recommendation' || webRevision!=='home-1'
        || live.locale!==locale || !live.targets.includes(platform)) return {campaign:null}
      const minimum=live.minBuilds?.[platform]
      if (minimum!=null && (build==null || Number(build.split('.')[0])<minimum)) return {campaign:null}
      const {id,revision,title,message,image,endsAt}=live
      const receipt=randomBytes(32).toString('hex')
      db.prepare('INSERT INTO receipts(hash,revision,platform,expires) VALUES(?,?,?,?)')
        .run(digest(receipt),revision,platform,Math.min(now+120000,endsAt))
      db.prepare('INSERT INTO counters(revision,platform,delivered) VALUES(?,?,1) ON CONFLICT(revision,platform) DO UPDATE SET delivered=delivered+1')
        .run(revision,platform)
      stats.content(platform,false,now)
      return {campaign:{id,revision,title,message,image,receipt,expiresAt:endsAt}}
    })
  }
  function impression(body) {
    keys(body,['receipt'])
    check(typeof body.receipt==='string' && /^[a-f0-9]{64}$/.test(body.receipt),'回执格式无效')
    const hash=digest(body.receipt)
    return transaction(()=>{
      const entry=db.prepare('SELECT * FROM receipts WHERE hash=?').get(hash), now=clock()
      check(entry && entry.expires>now && read().live?.revision===entry.revision,'回执无效或已过期',410)
      if(!entry.seen) {
        db.prepare('UPDATE receipts SET seen=1 WHERE hash=?').run(hash)
        db.prepare('UPDATE counters SET displayed=displayed+1 WHERE revision=? AND platform=?')
          .run(entry.revision,entry.platform)
        stats.content(entry.platform,true,now)
      }
      return {ok:true}
    })
  }
  function activity(event, verified) {
    check(validActivity(event),'上报字段无效')
    return transaction(()=>stats.activity(event,identityConfigured ? verified : null))
  }
  function report(days) {
    check([7,30].includes(days),'仅支持 7 天或 30 天')
    return transaction(()=>stats.report(days))
  }
  const cases=privacyCases(db,clock,transaction)
  return {state:()=>transaction(()=>snapshot(read())),change,resolve,impression,activity,report,cases,close:()=>db.close()}
}

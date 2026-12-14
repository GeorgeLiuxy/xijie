import { createHmac, randomBytes } from 'node:crypto'

const clients = ['android', 'ios', 'web']
const channels = {
  android: ['unknown', 'debug', 'google-play'],
  ios: ['unknown', 'debug', 'app-store', 'testflight'],
  web: ['browser'],
}
const issues = ['campaign_fetch', 'campaign_image', 'theme_fetch', 'panorama_load', 'runtime', 'promise']
const fields = ['eventId', 'instance', 'platform', 'channel', 'appVersion', 'build', 'webRevision', 'issue']
const id = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const label = /^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}$/
const DAY = 86400000
// Asia/Shanghai has no seasonal clock changes during the retained reporting window.
const dayOf = ms => new Date(ms + 8 * 3600000).toISOString().slice(0,10)
const valid = (re, value) => typeof value === 'string' && re.test(value)
export function validActivity(event) {
  if (!event || typeof event !== 'object' || Object.keys(event).length !== fields.length ||
      !fields.every(k=>Object.hasOwn(event,k))) return false
  const {eventId, instance, platform, channel, appVersion, build, webRevision, issue} = event
  if (!valid(id,eventId) || !valid(id,instance) || !clients.includes(platform) ||
      !channels[platform].includes(channel) || !valid(label,webRevision) ||
      !(issue === null || issues.includes(issue))) return false
  if (platform === 'web') return appVersion === null && build === null
  if (appVersion === null || build === null) return appVersion === null && build === null && channel === 'unknown'
  return valid(label,appVersion) && valid(/^\d{1,12}(?:\.\d{1,8}){0,2}$/,build)
}

// All functions run within the operation store's SQLite transaction. No raw
// cookies, account/session IDs, device fingerprints or error text are stored.
export function analytics(db, clock, identityConfigured) {
  db.exec('CREATE TABLE IF NOT EXISTS stats_key (id INTEGER PRIMARY KEY CHECK(id=1), secret BLOB NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS stats_events (seq INTEGER PRIMARY KEY, event TEXT UNIQUE NOT NULL, day TEXT NOT NULL,' +
    ' seen INTEGER NOT NULL, platform TEXT NOT NULL, instance TEXT NOT NULL, channel TEXT NOT NULL,' +
    ' appVersion TEXT, build TEXT, webRevision TEXT NOT NULL, account TEXT, login TEXT, issue TEXT);' +
    'CREATE INDEX IF NOT EXISTS stats_day ON stats_events(day,platform);' +
    'CREATE TABLE IF NOT EXISTS stats_content (day TEXT, platform TEXT, delivered INTEGER DEFAULT 0, displayed INTEGER DEFAULT 0, PRIMARY KEY(day,platform));')
  db.prepare('INSERT OR IGNORE INTO stats_key VALUES(1,?)').run(randomBytes(32))
  const key = db.prepare('SELECT secret FROM stats_key').get().secret
  const mac = value => createHmac('sha256',key).update(value).digest('hex')
  const prune = now => {
    const oldest = dayOf(now - 29*DAY)
    db.prepare('DELETE FROM stats_events WHERE day<?').run(oldest)
    db.prepare('DELETE FROM stats_content WHERE day<?').run(oldest)
  }
  prune(clock())
  function activity(event, verified) {
    const now = clock(), day = dayOf(now)
    const {platform,instance,channel,appVersion,build,webRevision,eventId,issue} = event
    const hash = (kind,value) => mac(day+'|'+kind+'|'+value)
    prune(now)
    db.prepare('INSERT INTO stats_events(event,day,seen,platform,instance,channel,appVersion,build,webRevision,account,login,issue)' +
      ' VALUES(?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(event) DO NOTHING').run(
      mac('event|'+eventId),day,now,platform,hash(platform,instance),channel,appVersion,build,webRevision,
      verified ? hash('account',verified.accountId) : null,
      verified && dayOf(verified.authenticatedAt)===day ? hash('login',verified.sessionId) : null,issue)
    return {ok:true}
  }
  function content(platform,displayed,now) {
    prune(now)
    db.prepare('INSERT INTO stats_content VALUES(?,?,?,?) ON CONFLICT(day,platform) DO UPDATE SET ' +
      'delivered=delivered+excluded.delivered,displayed=displayed+excluded.displayed')
      .run(dayOf(now),platform,displayed?0:1,displayed?1:0)
  }
  function report(days) {
    const now=clock(), day=dayOf(now), first=dayOf(now-(days-1)*DAY)
    prune(now)
    const counts='count(DISTINCT instance) instances, count(DISTINCT account) users, count(DISTINCT login) logins, count(issue) errors, max(seen) lastSeen'
    const metrics=(row,posts)=>({
      instances:row?.instances??0, users:identityConfigured ? row?.users??0 : null,
      logins:identityConfigured ? row?.logins??0 : null, errors:row?.errors??0,
      delivered:posts?.delivered??0, displayed:posts?.displayed??0,
    })
    const events=db.prepare('SELECT day,'+counts+' FROM stats_events WHERE day BETWEEN ? AND ? GROUP BY day').all(first,day)
    const articles=db.prepare('SELECT day,sum(delivered) delivered,sum(displayed) displayed FROM stats_content WHERE day BETWEEN ? AND ? GROUP BY day').all(first,day)
    const daily=Array.from({length:days},(_,i)=>{
      const d=dayOf(now-(days-1-i)*DAY)
      return {day:d,...metrics(events.find(x=>x.day===d),articles.find(x=>x.day===d))}
    })
    const breakdown=db.prepare('SELECT platform,'+counts+' FROM stats_events WHERE day=? GROUP BY platform').all(day)
    const campaigns=db.prepare('SELECT * FROM stats_content WHERE day=?').all(day)
    const platforms=clients.map(platform=>{
      const row=breakdown.find(x=>x.platform===platform)
      return {platform,...metrics(row,campaigns.find(x=>x.platform===platform)),lastSeen:row ? new Date(row.lastSeen).toISOString() : null}
    })
    const versions=db.prepare('WITH ranked AS (SELECT *,row_number() OVER (PARTITION BY instance ORDER BY seen DESC,seq DESC) AS rn FROM stats_events WHERE day=?) '+
      'SELECT platform,channel,appVersion,build,webRevision,count(*) instances FROM ranked WHERE rn=1 '+
      'GROUP BY platform,channel,appVersion,build,webRevision ORDER BY instances DESC,platform,channel,appVersion,build,webRevision').all(day)
    const issues=db.prepare('SELECT platform,issue code,count(*) count FROM stats_events WHERE day=? AND issue IS NOT NULL '+
      'GROUP BY platform,issue ORDER BY count DESC,platform,issue').all(day)
    return {asOf:new Date(now).toISOString(),timeZone:'Asia/Shanghai',identityConfigured,today:daily.at(-1),daily,platforms,versions,issues}
  }
  return {activity,content,report}
}

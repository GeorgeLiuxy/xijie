import { DatabaseSync } from 'node:sqlite'
import { createHash, createHmac, randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'
import { check, OperationError } from './errors.mjs'

const minute = 60_000
const lifetime = 8 * 60 * minute
const idle = 30 * minute
const windowMs = 15 * minute
const digest = data => createHash('sha256').update(data).digest('hex')
const randomToken = () => randomBytes(32).toString('base64url')
const tokenPattern = /^[a-zA-Z0-9_-]{43}$/
const csrf = token => createHmac('sha256', token).update('elynear-admin-csrf-v1').digest('base64url')
const nameOf = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{2,39}$/.test(value)
  ? value.toLowerCase() : null
const passwordOK = value => typeof value === 'string' && value.length <= 256 && !!value.trim()
  && !/[\p{Cc}\p{Cs}]/u.test(value) && [...value].length >= 14 && [...value].length <= 128
const passwordHint = '密码需要 14 至 128 个字符，不能全为空格或包含控制字符。'
const invalidSession = '登录已失效，请重新登录。'
const limited = '尝试过于频繁，请稍后重试。'
const derive = promisify(scrypt)
// Version 1 uses 32 MiB per job. Keep a bound on the native worker pool's
// memory use even if requests arrive from many different addresses.
const hashPassword = (password, salt) => derive(password, salt, 32, {
  N: 32768, r: 8, p: 3, maxmem: 48 * 1024 * 1024,
})

export function openAdminStore(file, clock = Date.now) {
  const db = new DatabaseSync(file)
  db.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;" +
    "CREATE TABLE IF NOT EXISTS staff (" +
    " username TEXT PRIMARY KEY, role TEXT NOT NULL CHECK(role IN ('owner','viewer'))," +
    " salt BLOB NOT NULL, verifier BLOB NOT NULL, generation INTEGER NOT NULL, enabled INTEGER NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS staff_sessions (" +
    " hash TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES staff(username), issued INTEGER NOT NULL, seen INTEGER NOT NULL);" +
    "CREATE INDEX IF NOT EXISTS staff_session_owner ON staff_sessions(username);" +
    "CREATE TABLE IF NOT EXISTS staff_audit (" +
    " seq INTEGER PRIMARY KEY, at TEXT NOT NULL, username TEXT NOT NULL, action TEXT NOT NULL, result TEXT NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS staff_attempts (" +
    " id TEXT PRIMARY KEY, name_hash TEXT NOT NULL, source_hash TEXT, at INTEGER NOT NULL);" +
    "CREATE INDEX IF NOT EXISTS staff_attempt_expiry ON staff_attempts(at);" +
    "CREATE INDEX IF NOT EXISTS staff_attempt_name ON staff_attempts(name_hash);" +
    "CREATE INDEX IF NOT EXISTS staff_attempt_source ON staff_attempts(source_hash);" +
    "CREATE TABLE IF NOT EXISTS login_draft (" +
    " singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER NOT NULL," +
    " base INTEGER, policy TEXT, actor TEXT, updated TEXT);" +
    "INSERT OR IGNORE INTO login_draft(singleton,version) VALUES(1,0);" +
    "CREATE TABLE IF NOT EXISTS staff_limited (scope TEXT PRIMARY KEY, at INTEGER NOT NULL);")

  if (!db.prepare('PRAGMA table_info(staff_audit)').all().some(column=>column.name==='report_ref'))
    db.exec('ALTER TABLE staff_audit ADD COLUMN report_ref TEXT')
  // Return an OperationError from work() when the rejection itself must be
  // committed to the audit log. Unexpected exceptions roll back everything.
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE')
    let result
    try {
      result = work()
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
    if (result instanceof OperationError) throw result
    return result
  }
  const write = (username, action, result, ref=null) => {
    db.prepare('INSERT INTO staff_audit(at,username,action,result,report_ref) VALUES(?,?,?,?,?)')
      .run(new Date(clock()).toISOString(), username, action, result, ref)
  }
  const account = name => db.prepare('SELECT * FROM staff WHERE username=?').get(name)
  const revoke = name => db.prepare('DELETE FROM staff_sessions WHERE username=?').run(name)
  const noOtherOwner = name =>
    !db.prepare("SELECT 1 FROM staff WHERE enabled=1 AND role='owner' AND username<>?").get(name)
  const nameHash = name => digest('name|' + name)
  const clearFailures = name => db.prepare('DELETE FROM staff_attempts WHERE name_hash=?').run(nameHash(name))
  const operator = name => '服务器 → ' + name
  const ownerRequired = () => new OperationError('请至少保留一名可用的主管理员。', 409)
  let busy = 0
  async function workSlot(work) {
    check(busy < 2, limited, 429)
    busy++
    try { return await work() }
    finally { busy-- }
  }

  // These mutations are used only by the local system administrator's CLI.
  async function putAccount(username, role, password, initial) {
    const name = nameOf(username)
    check(name, '账号需以字母或数字开头，使用 3 至 40 位英文字母、数字、点、横线或下划线。')
    check(role === 'owner' || role === 'viewer', '账号权限无效。')
    check(passwordOK(password), passwordHint)
    const salt = randomBytes(16)
    const verifier = await workSlot(() => hashPassword(password, salt))
    return transaction(() => {
      if (initial && db.prepare('SELECT 1 FROM staff LIMIT 1').get()) {
        write(operator(name), 'provision', 'denied')
        return new OperationError('已初始化，不会重置现有账号。', 409)
      }
      if (role !== 'owner' && noOtherOwner(name)) {
        write(operator(name), 'provision', 'denied')
        return ownerRequired()
      }
      db.prepare('INSERT INTO staff VALUES(?,?,?,?,1,1) ON CONFLICT(username) DO UPDATE SET ' +
        'role=excluded.role,salt=excluded.salt,verifier=excluded.verifier,generation=generation+1,enabled=1')
        .run(name, role, salt, verifier)
      revoke(name)
      clearFailures(name)
      write(operator(name), 'provision', 'success')
      return { username: name, role }
    })
  }
  const bootstrap = (username, password) => putAccount(username, 'owner', password, true)
  const provision = (username, role, password) => putAccount(username, role, password, false)
  function disable(username) {
    const name = nameOf(username)
    check(name, '账号格式无效。')
    return transaction(() => {
      if (!account(name)) {
        write(operator(name), 'disable', 'failed')
        return new OperationError('账号不存在。', 404)
      }
      if (noOtherOwner(name)) {
        write(operator(name), 'disable', 'denied')
        return ownerRequired()
      }
      db.prepare('UPDATE staff SET enabled=0,generation=generation+1 WHERE username=?').run(name)
      revoke(name)
      write(operator(name), 'disable', 'success')
      return { ok: true }
    })
  }

  // Reserve a slot before starting expensive work. Failed attempts remain for
  // the rolling window, including across restarts and concurrent processes.
  function reserve(name, source, action) {
    const now = clock()
    db.prepare('DELETE FROM staff_attempts WHERE at<=?').run(now - windowMs)
    db.prepare('DELETE FROM staff_limited WHERE at<=?').run(now - windowMs)
    const nameKey = nameHash(name)
    const sourceKey = source === null ? null : digest('source|' + source)
    const byName = db.prepare('SELECT count(*) n FROM staff_attempts WHERE name_hash=?').get(nameKey).n
    const bySource = db.prepare('SELECT count(*) n FROM staff_attempts WHERE source_hash=?').get(sourceKey).n
    if (byName >= 8 || bySource >= 30) {
      // Log the first limit violation per bucket. A burst of rejected public
      // requests must not be able to bury the audit trail or fill the disk.
      const bucket = bySource >= 30 ? sourceKey : nameKey
      const added = db.prepare('INSERT OR IGNORE INTO staff_limited VALUES(?,?)').run(bucket, now)
      if (added.changes) write(account(name)?.username ?? '—', action, 'limited')
      return new OperationError(limited, 429)
    }
    const id = randomToken()
    db.prepare('INSERT INTO staff_attempts VALUES(?,?,?,?)').run(id, nameKey, sourceKey, now)
    return id
  }
  function issue(user, attempt) {
    const now = clock(), token = randomToken()
    db.prepare('DELETE FROM staff_attempts WHERE id=?').run(attempt)
    db.prepare('DELETE FROM staff_sessions WHERE issued<=? OR seen<=?').run(now - lifetime, now - idle)
    db.prepare('INSERT INTO staff_sessions VALUES(?,?,?,?)').run(digest(token), user.username, now, now)
    return { token, username: user.username, role: user.role, csrf: csrf(token) }
  }
  const dummySalt = randomBytes(16), dummyVerifier = randomBytes(32)
  async function login(username, password, source) {
    check(typeof source === 'string' && source.length > 0 && source.length <= 128, '登录来源无效。')
    const name = nameOf(username) ?? ''
    return workSlot(async () => {
      const attempt = transaction(() => reserve(name, source, 'login'))
      const user = account(name)
      // Unknown and disabled accounts consume the same expensive verification.
      const valid = passwordOK(password)
      const candidate = await hashPassword(valid ? password : '', user?.salt ?? dummySalt)
      const matches = timingSafeEqual(candidate, user?.verifier ?? dummyVerifier)
      return transaction(() => {
        const latest = account(name)
        if (!valid || !matches || !user?.enabled || !latest?.enabled || latest.generation !== user.generation) {
          write(user?.username ?? '—', 'login', 'failed')
          return new OperationError('账号或密码不正确。', 401)
        }
        write(name, 'login', 'success')
        return issue(latest, attempt)
      })
    })
  }
  function current(token) {
    check(typeof token === 'string' && tokenPattern.test(token), invalidSession, 401)
    const now = clock()
    const user = db.prepare('SELECT s.username,s.role FROM staff_sessions t JOIN staff s ON s.username=t.username ' +
      'WHERE t.hash=? AND s.enabled=1 AND t.issued>? AND t.seen>?').get(digest(token), now - lifetime, now - idle)
    check(user, invalidSession, 401)
    db.prepare('UPDATE staff_sessions SET seen=? WHERE hash=?').run(now, digest(token))
    return { ...user, csrf: csrf(token) }
  }
  const session = token => transaction(() => current(token))
  function requireCsrf(token, provided) {
    return transaction(() => {
      const user = current(token)
      check(typeof provided === 'string' && tokenPattern.test(provided) &&
        timingSafeEqual(Buffer.from(user.csrf), Buffer.from(provided)), '页面校验失败，请刷新后重试。', 403)
      return user
    })
  }
  function logout(token) {
    return transaction(() => {
      const user = current(token)
      db.prepare('DELETE FROM staff_sessions WHERE hash=?').run(digest(token))
      write(user.username, 'logout', 'success')
      return { ok: true }
    })
  }
  async function password(token, currentPassword, newPassword) {
    const { username } = session(token)
    check(passwordOK(newPassword), passwordHint)
    check(newPassword !== currentPassword, '新密码不能与原密码相同。')
    return workSlot(async () => {
      const attempt = transaction(() => reserve(username, null, 'password'))
      const user = account(username)
      const valid = passwordOK(currentPassword)
      const candidate = await hashPassword(valid ? currentPassword : '', user.salt)
      const matches = timingSafeEqual(candidate, user.verifier)
      if (!valid || !matches) {
        return transaction(() => {
          current(token)
          write(username, 'password', 'failed')
          return new OperationError('当前密码不正确。', 403)
        })
      }
      const salt = randomBytes(16)
      const verifier = await hashPassword(newPassword, salt)
      return transaction(() => {
        // A disable, logout, password reset or expiry during either await wins.
        const active = current(token)
        db.prepare('UPDATE staff SET salt=?,verifier=?,generation=generation+1 WHERE username=?')
          .run(salt, verifier, username)
        revoke(username)
        write(username, 'password', 'success')
        return issue(active, attempt)
      })
    })
  }
  function record(token, action, result) {
    check(['users','orders'].includes(action) && ['success','failed'].includes(result), '审计字段无效。')
    return transaction(() => {
      const user = current(token)
      write(user.username, action, result)
    })
  }
  // The world publisher is a separate process. Journal the intent before
  // dispatch and keep the original actor even if their session expires in flight.
  function contentAccess(token,action,reportId) {
    const ref=reportId && ['report_evidence','report_resolve','image_evidence','image_decide','image_restrict',
      'governance_issue','governance_resolve'].includes(action) ? digest(action.split('_')[0]+'/'+reportId) : null
    check(['queues_view','materials_view','analytics','recommend_view','recommend_save','recommend_publish','recommend_stop','recommend_rollback',
      'memory_status','memory_enable','memory_configure','memory_pause','memory_remove',
      'text_status','text_save','text_prepare','text_test','text_publish','text_pause','text_discard','text_remove',
      'theme_view','theme_save','theme_activate','login_policy_view','login_policy_publish','login_policy_rollback',
      'image_list','image_evidence','image_decide','image_restrict','governance_list','governance_issue','governance_resolve',
      'report_list','report_evidence','report_resolve','privacy_case_read','privacy_case_reply','login_draft_save','login_draft_discard'].includes(action),'审计字段无效。')
    const changing=!['queues_view','materials_view','analytics','recommend_view','theme_view','login_policy_view','privacy_case_read','report_list','image_list','governance_list','text_status','memory_status'].includes(action)
    const actor=transaction(()=>{
      const user=current(token)
      if (user.role!=='owner' && !['queues_view','materials_view','analytics','login_policy_view'].includes(action)) {
        write(user.username,action,'denied',ref)
        return new OperationError('仅主管理员可管理内容。',403)
      }
      if(changing) write(user.username,action,'started',ref)
      return user.username
    })
    return result=>transaction(()=>{
      check(['success','failed','unknown'].includes(result),'审计字段无效。')
      write(actor,action,result,ref)
    })
  }
  // One shared staff-only draft. Keep the version even when the draft is
  // removed, so stale editors cannot reuse an earlier empty snapshot.
  function loginDraft(token, expected, change) {
    return transaction(() => {
      const user = current(token)
      check(user.role === 'owner','仅主管理员可以管理登录草稿。',403)
      const row = db.prepare('SELECT * FROM login_draft WHERE singleton=1').get()
      if (expected !== undefined) {
        check(row.version === expected, '其他管理员已更新草稿，请刷新后核对。',409)
      }
      if (change !== undefined) {
        check(expected !== undefined,'缺少草稿版本。')
        const next = change ? {baseRevision:change.baseRevision,policy:change.policy,
          actor:user.username,updatedAt:new Date(clock()).toISOString()} : null
        db.prepare('UPDATE login_draft SET version=version+1,base=?,policy=?,actor=?,updated=? WHERE singleton=1')
          .run(next?.baseRevision ?? null,next ? JSON.stringify(next.policy) : null,next?.actor ?? null,next?.updatedAt ?? null)
        return {draftVersion:row.version+1,draft:next}
      }
      return {draftVersion:row.version,draft:row.policy ? {
        baseRevision:row.base,policy:JSON.parse(row.policy),actor:row.actor,updatedAt:row.updated,
      } : null}
    })
  }
  function audit(token) {
    return transaction(() => {
      const user = current(token)
      if (user.role !== 'owner') {
        write(user.username, 'audit', 'denied')
        return new OperationError('仅主管理员可以查看审计记录。', 403)
      }
      write(user.username, 'audit', 'success')
      return { rows: db.prepare('SELECT at,username,action,result FROM staff_audit ORDER BY seq DESC LIMIT 100').all() }
    })
  }
  return { bootstrap, provision, disable, login, session, requireCsrf, logout, password, record, contentAccess, loginDraft, audit, close: () => db.close() }
}

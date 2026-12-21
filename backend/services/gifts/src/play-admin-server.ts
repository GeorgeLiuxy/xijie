import { randomBytes, timingSafeEqual } from 'node:crypto'
import { lstatSync, readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import express, { type ErrorRequestHandler } from 'express'
import { parse as cookies } from 'cookie'
import { GiftsError, hash, identifier, invalid, object } from './contracts.js'
import { adminReasons, type Operator, type PlayAdminStore, validateCommand } from './play-admin-store.js'
import { adminPage, adminScript, adminStyle } from './play-admin-ui.js'

const random = () => randomBytes(32).toString('base64url')
const same = (a: string, b: unknown) => typeof b === 'string' &&
  timingSafeEqual(Buffer.from(hash(a),'hex'),Buffer.from(hash(b),'hex'))
const denied = () => new GiftsError(403,'OPERATOR_CREDENTIAL_REQUIRED')

export function readAdminSettings(independent: Array<string | undefined>, env: NodeJS.ProcessEnv = process.env) {
  const expected = env.XIJIE_FINANCIAL_OPERATOR_TOKEN
  const file = env.GIFTS_OPERATOR_CREDENTIAL_FILE
  if (env.GIFTS_OPERATOR_ENABLED !== 'true' || !expected || !/^[\da-f]{64}$/i.test(expected) || !file || !isAbsolute(file)) throw denied()
  try {
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 || process.platform !== 'win32' && (stat.mode & 0o077)) throw denied()
    const supplied = readFileSync(file,'utf8').trim()
    if (!/^[\da-f]{64}$/i.test(supplied) || !timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(supplied,'hex'))) throw denied()
  } catch { throw denied() }
  if (independent.some(value => value?.toLowerCase() === expected.toLowerCase())) throw new GiftsError(403,'OPERATOR_CREDENTIAL_MUST_BE_INDEPENDENT')
  const reviewer = env.GIFTS_PLAY_ADMIN_REVIEWER
  const role = env.GIFTS_PLAY_ADMIN_ROLE ?? 'viewer'
  const port = Number(env.GIFTS_PLAY_ADMIN_PORT ?? 3187)
  if (!reviewer || !/^[a-z0-9._-]{3,64}$/i.test(reviewer) || !Number.isInteger(port) || port < 1024 || port > 65535 ||
      role !== 'viewer' && role !== 'support' && role !== 'finance') throw new GiftsError(422,'INVALID_ADMIN_SETTINGS')
  const operator: Operator = { reviewer, role }
  return { port, operator }
}

type Audit = (event: Record<string,unknown>) => void
type Backend = Pick<PlayAdminStore, 'list' | 'detail' | 'delivery' | 'cases' | 'followup' | 'respond' | 'operate'>
const cookiePath = '/api/'
const lifetime = 60 * 60 * 1000
const idle = 15 * 60 * 1000
const cookieOptions = { httpOnly: true, sameSite: 'strict' as const, path: cookiePath }

// An isolated process, one operator and one browser session. No cookie or service
// credential from the customer-facing application can be used to authenticate.
export async function startPlayAdmin(store: Backend, operator: Operator, port: number,
  audit: Audit = event => process.stderr.write(JSON.stringify(event)+'\n'), now: () => number = Date.now) {
  const app = express()
  const server = createServer({ requestTimeout: 10_000, headersTimeout: 8_000, maxHeaderSize: 8192 }, app)
  const loginCode = random()
  let loginDigest: string | undefined = hash(loginCode)
  const loginExpiry = now() + 5 * 60 * 1000
  let failures = 0
  let session: { key: string; csrf: string; until: number; last: number } | undefined
  const cookieName = 'elynear_play_' + randomBytes(8).toString('hex')
  let origin = ''
  app.disable('x-powered-by')
  app.disable('etag')
  app.use((req,res,next) => {
    res.set({
      'Cache-Control':'no-store',
      'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
      'X-Content-Type-Options':'nosniff', 'X-Frame-Options':'DENY', 'Referrer-Policy':'no-referrer',
      'Cross-Origin-Resource-Policy':'same-origin', 'Cross-Origin-Opener-Policy':'same-origin',
    })
    if (req.socket.remoteAddress !== '127.0.0.1' || 'http://' + req.headers.host !== origin ||
      Object.keys(req.headers).some(h => h === 'forwarded' || h.startsWith('x-forwarded-')) ||
      req.url.includes('?') || req.get('origin') && req.get('origin') !== origin) {
      return next(new GiftsError(403,'LOCAL_ACCESS_REQUIRED'))
    }
    next()
  })
  app.get('/',(_req,res) => res.type('html').send(adminPage))
  app.get('/admin.css',(_req,res) => res.type('css').send(adminStyle))
  app.get('/admin.js',(_req,res) => res.type('js').send(adminScript))
  app.use('/api', (req,res,next) => {
    res.locals.event = 'invalid_request'
    res.once('finish', () => audit({
      at:new Date(now()).toISOString(), scope:'google_play_admin', reviewer:operator.reviewer,
      role:operator.role, action:res.locals.event, status:res.statusCode, code:res.locals.code,
      purchaseId:res.locals.purchaseId, commandId:res.locals.commandId, deliveryRef:res.locals.deliveryRef,
    }))
    if (req.method !== 'POST' || req.get('origin') !== origin || !req.is('application/json') ||
        req.get('sec-fetch-site') && req.get('sec-fetch-site') !== 'same-origin') {
      return next(new GiftsError(403,'SAME_ORIGIN_REQUIRED'))
    }
    next()
  }, express.json({ limit: '2kb', inflate:false }))
  app.post('/api/login', (req,res) => {
    res.locals.event = 'login'
    if (!loginDigest || now() >= loginExpiry || failures >= 5) throw new GiftsError(401,'LOGIN_CODE_EXPIRED')
    const { code } = object(req.body, ['code'])
    if (typeof code !== 'string' || !same(loginDigest,hash(code))) {
      failures++
      throw new GiftsError(401,'INVALID_LOGIN_CODE')
    }
    loginDigest = undefined
    session = { key:random(), csrf:random(), until:now()+lifetime, last:now() }
    res.cookie(cookieName, session.key, { ...cookieOptions,maxAge:lifetime })
    res.json({data:{operator,csrf:session.csrf,reasons:adminReasons,remainingMs:lifetime}})
  })
  app.use('/api',(req,res,next) => {
    if (session && (now() >= session.until || now()-session.last >= idle)) session = undefined
    if (!session || !same(session.key,cookies(req.headers.cookie ?? '')[cookieName])) {
      return next(new GiftsError(401,'SESSION_REQUIRED'))
    }
    if (req.path !== '/session' && !same(session.csrf,req.get('x-csrf-token'))) {
      return next(new GiftsError(403,'CSRF_FAILED'))
    }
    session.last = now()
    next()
  })
  app.post('/api/session',(req,res) => {
    res.locals.event = 'resume'
    object(req.body,[])
    res.json({data:{operator,csrf:session!.csrf,reasons:adminReasons,remainingMs:session!.until-now()}})
  })
  app.post('/api/logout',(req,res) => {
    res.locals.event = 'logout'
    object(req.body,[])
    session = undefined
    res.clearCookie(cookieName,cookieOptions).json({data:{closed:true}})
  })
  async function readWhileActive(query:Promise<unknown>) {
    const owner=session
    const result=await query
    if (!owner || owner!==session || now()>=owner.until || now()-owner.last>=idle) throw new GiftsError(401,'SESSION_REQUIRED')
    return result
  }
  app.post('/api/list', async(req,res) => {
    res.locals.event = 'list'
    res.json({data:await readWhileActive(store.list(req.body))})
  })
  app.post('/api/detail', async(req,res) => {
    res.locals.event = 'detail'
    res.locals.purchaseId = identifier(object(req.body,['id']).id)
    res.json({data:await readWhileActive(store.detail(req.body,operator))})
  })
  app.post('/api/delivery', async(req,res) => {
    res.locals.event='delivery'
    if (operator.role!=='support' && operator.role!=='finance') throw new GiftsError(403,'OPERATOR_PERMISSION_REQUIRED')
    res.locals.deliveryRef=hash('gift-delivery/'+identifier(object(req.body,['id']).id))
    res.json({data:await readWhileActive(store.delivery(req.body,operator))})
  })
  for (const path of ['cases','followup','respond'] as const) app.post('/api/'+path, async(req,res)=>{
    res.locals.event='support_'+path
    if (operator.role!=='support' && operator.role!=='finance') throw new GiftsError(403,'OPERATOR_PERMISSION_REQUIRED')
    if (path!=='cases') res.locals.purchaseId=identifier(req.body?.purchaseId)
    if (path==='respond') res.locals.commandId=identifier(req.body?.id)
    res.json({data:await readWhileActive(store[path](req.body,operator))})
  })
  app.post('/api/operate', async(req,res) => {
    res.locals.event = 'operate'
    res.locals.purchaseId = identifier(req.body?.purchaseId)
    res.locals.commandId = identifier(req.body?.id)
    if (typeof req.body?.action === 'string' && Object.hasOwn(adminReasons,req.body.action)) res.locals.event = req.body.action
    const command = validateCommand(req.body,operator)
    res.json({data:await store.operate(command)})
  })
  app.use((_req,res) => {res.sendStatus(404)})
  const errorHandler: ErrorRequestHandler = (cause,_req,res,_next) => {
    const error = cause instanceof GiftsError ? cause :
      cause?.status >= 400 && cause?.status < 500 ? invalid() : new GiftsError(503,'OPERATION_UNAVAILABLE')
    const code = /^[A-Z_0-9]{1,64}$/.test(error.code) ? error.code : 'OPERATION_UNAVAILABLE'
    res.locals.code = code
    res.status(error.status).json({error:{code}})
  }
  app.use(errorHandler)
  server.listen(port, '127.0.0.1')
  await once(server,'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Invalid admin address')
  origin = 'http://127.0.0.1:'+address.port
  return { origin, loginCode, close:async () => {
    session = undefined
    loginDigest = undefined
    await new Promise<void>(resolve => server.close(() => resolve()))
  } }
}

import { check, OperationError } from './errors.mjs'
import { validActivity } from './analytics.mjs'

export async function body(req) {
  check(/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''),'只接受 JSON',415)
  const size=Number(req.headers['content-length'])
  check(Number.isSafeInteger(size) && size>0 && size<=4096,'请求大小无效',413)
  const chunks=[]
  let bytes=0
  for await (const chunk of req) {
    bytes+=chunk.length
    check(bytes<=size,'请求大小无效',413)
    chunks.push(chunk)
  }
  check(bytes===size,'请求不完整')
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new OperationError('请求格式无效') }
}

// Only the configured identity origin may receive the single session proof.
export function sessionVerifier(origin, cookie, clock) {
  if (!origin) return null
  const url = new URL(origin)
  const local = ['localhost','127.0.0.1','[::1]'].includes(url.hostname)
  check((url.protocol === 'https:' || (local && url.protocol === 'http:')) &&
    !url.username && !url.password && url.pathname === '/' && !url.search && !url.hash &&
    ['__Host-xijie_session','xijie_dev_session'].includes(cookie),'身份服务配置无效')
  const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
  return async headers => {
    const expected = headers['x-xijie-expected-session']
    if (expected === undefined) return null
    const proofs = (headers.cookie || '').split(';').map(s=>s.trim()).filter(s=>s.startsWith(cookie+'='))
    check(uuid.test(expected) && proofs.length === 1 &&
      /^[A-Za-z0-9_-]{43}$/.test(proofs[0].slice(cookie.length+1)),'会话无效',401)
    let data
    try {
      const response = await fetch(new URL('/v1/sessions/current',url),{
        headers:{cookie:proofs[0],'X-Xijie-Expected-Session':expected},
        redirect:'error',signal:AbortSignal.timeout(3000),
      })
      check(response.ok,'会话核验失败',[401,403].includes(response.status) ? 401 : 503)
      data = (await response.json())?.data
    } catch(error) {
      if (error instanceof OperationError) throw error
      throw new OperationError('身份服务暂不可用',503)
    }
    const now=clock(), authenticatedAt=Date.parse(data?.authenticatedAt)
    check(data?.id === expected && typeof data.accountId === 'string' && uuid.test(data.accountId) &&
      typeof data.authenticatedAt === 'string' && authenticatedAt <= now &&
      typeof data.expiresAt === 'string' && Date.parse(data.expiresAt)>now,'会话无效',401)
    return {accountId:data.accountId,sessionId:data.id,authenticatedAt}
  }
}

export async function clientRequest(req,store,verify) {
  const path=req.url
  check(req.method==='POST' && ['/v1/operations/resolve','/v1/operations/impression','/v1/operations/activity'].includes(path),'未找到接口',404)
  const payload=await body(req)
  if(path==='/v1/operations/activity') {
    check(validActivity(payload),'上报字段无效')
    return store.activity(payload,await verify?.(req.headers))
  }
  return path.endsWith('/resolve') ? store.resolve(payload) : store.impression(payload)
}

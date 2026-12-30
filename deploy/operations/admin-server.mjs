import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'
import { reviewOwners } from './review-owners.mjs'
import { openAdminStore } from './admin-store.mjs'
import { readBusiness } from './business.mjs'
import { queuesApi } from './queues-api.mjs'
import { materialsApi } from './materials-api.mjs'
import { check, OperationError } from './errors.mjs'
import { openStore, images } from './store.mjs'
import { contentApi } from './content-api.mjs'
import { loginPolicyApi } from './login-policy-api.mjs'
import { memorySettingsApi } from './memory-settings-api.mjs'
import { textSettingsApi } from './text-settings-api.mjs'
import { imageReviewsApi } from './image-reviews-api.mjs'
import { governanceApi } from './governance-api.mjs'
import { reportsApi } from './reports-api.mjs'
import { body } from './client-api.mjs'

const assets = new Map([
  ...['queues','materials','image-reviews','governance','text-settings'].flatMap(name=>[
    ['/'+name,[name+'.html','text/html; charset=utf-8']],
    ['/'+name+'.js',[name+'.js','text/javascript; charset=utf-8']],
    ['/'+name+'.css',[name+'.css','text/css; charset=utf-8']],
  ]),
  ['/memory-settings',['memory-settings.html','text/html; charset=utf-8']],
  ['/memory-settings.js',['memory-settings.js','text/javascript; charset=utf-8']],
  ['/reports', ['reports.html','text/html; charset=utf-8']],
  ['/reports.js', ['reports.js','text/javascript; charset=utf-8']],
  ['/reports.css', ['reports.css','text/css; charset=utf-8']],
  ['/privacy-cases', ['privacy-cases.html','text/html; charset=utf-8']],
  ['/privacy-cases.js', ['privacy-cases.js','text/javascript; charset=utf-8']],
  ['/privacy.css', ['privacy.css','text/css; charset=utf-8']],
  ['/', ['console.html','text/html; charset=utf-8']],
  ['/campaigns', ['editor.html','text/html; charset=utf-8']],
  ['/analytics', ['editor.html','text/html; charset=utf-8']],
  ['/login-settings', ['login-settings.html','text/html; charset=utf-8']],
  ['/login-settings.js', ['login-settings.js','text/javascript; charset=utf-8']],
  ['/login-settings.css', ['login-settings.css','text/css; charset=utf-8']],
  ['/editor.js', ['editor.js','text/javascript; charset=utf-8']],
  ['/themes', ['../world-themes/index.html','text/html; charset=utf-8']],
  ['/themes/editor.js', ['../world-themes/editor.js','text/javascript; charset=utf-8']],
  ['/themes/editor.css', ['../world-themes/editor.css','text/css; charset=utf-8']],
  ...images.map(name=>['/art/'+name+'.webp',['../../frontend/public/world-themes/builtin/'+name+'.webp','image/webp']]),
  ['/editor.css', ['editor.css','text/css; charset=utf-8']],
  ['/console.css', ['console.css','text/css; charset=utf-8']],
  ['/console.js', ['console.js','text/javascript; charset=utf-8']],
  ['/logo.png', ['../../frontend/public/elynear.png','image/png']],
])
const cookieName = '__Host-elynear_ops'
const cookie = token => cookieName+'='+token+'; Path=/; HttpOnly; Secure; SameSite=Strict'+(token?'':'; Max-Age=0')
function tokenFrom(headers) {
  const list=(headers.cookie||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(cookieName+'='))
  const token=list[0]?.slice(cookieName.length+1)
  check(list.length===1 && /^[A-Za-z0-9_-]{43}$/.test(token),'请重新登录',401)
  return token
}
async function readForm(req, names) {
  check(/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers['content-type']||''),'请使用 JSON',415)
  const chunks=[]
  let size=0
  for await (const chunk of req) {
    size+=chunk.length
    check(size<=4096,'请求过大',413)
    chunks.push(chunk)
  }
  let form
  try { form=JSON.parse(Buffer.concat(chunks).toString('utf8')) }
  catch { throw new OperationError('格式无效') }
  check(form && typeof form==='object' && !Array.isArray(form) && Object.keys(form).length===names.length &&
    names.every(name=>Object.hasOwn(form,name) && typeof form[name]==='string'),'请检查输入内容')
  return form
}
export const databaseFile='/var/lib/elynear-ops/staff.sqlite'

// The public collector has its own listener, OS account and credential scope.
export async function startAdmin({file, port=0, hostname, query=readBusiness, clock,
  operationsFile,identityConfigured=false,themePort,themeToken,loginPolicyToken,loginPolicyFetch,reportsToken,reportsFetch,
  reviewOwnersFile,governanceToken,governanceFetch,imageReviewsToken,imageReviewsFetch,textSocket,memorySocket,catalogQuery,materialReference}={}) {
  const credentials=reviewOwners(reviewOwnersFile,[themeToken,loginPolicyToken,imageReviewsToken])
  const store=openAdminStore(file,clock)
  const operations=operationsFile ? openStore(operationsFile,clock,identityConfigured) : null
  const queues=queuesApi(store,textSocket)
  const materials=materialsApi(store,catalogQuery,materialReference)
  const content=contentApi({staff:store,operations,themePort,themeToken})
  const loginPolicy=loginPolicyApi(store,loginPolicyToken,loginPolicyFetch)
  const memorySettings=memorySettingsApi(store,memorySocket)
  const textSettings=textSettingsApi(store,textSocket)
  const images=imageReviewsApi(store,imageReviewsToken,imageReviewsFetch,clock)
  const governance=governanceApi(store,credentials?credentials('governanceToken'):governanceToken,governanceFetch)
  const reports=reportsApi(store,credentials?credentials('reportsToken'):reportsToken,reportsFetch,clock)
  const server=createServer({maxHeaderSize:12288, requestTimeout:180000, headersTimeout:8000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    res.setHeader('Cross-Origin-Resource-Policy','same-origin')
    res.setHeader('X-Frame-Options','DENY')
    const send=(data,status=200,type='application/json; charset=utf-8')=>{
      res.writeHead(status,{'Content-Type':type})
      res.end(Buffer.isBuffer(data)?data:JSON.stringify(data))
    }
    function signedIn({token,username,role,csrf}) {
      res.setHeader('Set-Cookie',cookie(token))
      send({username,role,csrf})
    }
    try {
      const {headers,method,url}=req
      const host=hostname || '127.0.0.1:'+server.address().port
      const origin=(hostname?'https://':'http://')+host
      const source=hostname ? headers['x-ops-client'] : req.socket.remoteAddress
      check(headers.host===host && isIP(source) && (!hostname || headers['x-forwarded-proto']==='https'),'请求来源无效',403)
      if ((method==='GET' || method==='HEAD') && assets.has(url)) {
        const [fileName,type]=assets.get(url)
        const viewTemplate = headers['x-ops-view'] === 'fragment'
        const isPage = type.startsWith('text/html')
        if (isPage) res.setHeader('Vary','X-Ops-View')
        const asset = isPage && !viewTemplate ? 'console.html' : fileName
        let bytes=await readFile(new URL(asset,import.meta.url))
        if(viewTemplate && url==='/themes') bytes=Buffer.from(bytes.toString().replaceAll('"/editor.', '"/themes/editor.'))
        return send(bytes,200,type)
      }
      check(['same-origin','none',undefined].includes(headers['sec-fetch-site']) &&
        (headers.origin===origin || (method==='GET' && !headers.origin)),'禁止跨站请求',403)
      if (method==='POST' && url==='/admin/login') {
        const {username,password}=await readForm(req,['username','password'])
        return signedIn(await store.login(username,password,source))
      }
      check(url.startsWith('/admin/'),'未找到接口',404)
      const token=tokenFrom(headers)
      const current=store.session(token)
      if (method==='POST') {
        store.requireCsrf(token,headers['x-csrf-token'])
        if (url==='/admin/logout') {
          await readForm(req,[])
          store.logout(token)
          res.setHeader('Set-Cookie',cookie(''))
          return send({ok:true})
        }
        if (url==='/admin/password') {
          const {currentPassword,newPassword}=await readForm(req,['currentPassword','newPassword'])
          return signedIn(await store.password(token,currentPassword,newPassword))
        }
      }
      if (method==='GET' && url==='/admin/session') {
        const {username,role,csrf}=current
        return send({username,role,csrf})
      }
      if (method==='GET' && url==='/admin/queues') return send(await queues(token))
      if (method==='GET' && url==='/admin/materials') return send(await materials(token))
      if (method==='GET' && url==='/admin/audit') return send(store.audit(token))
      if (method==='POST' && url==='/admin/memory-settings') return send(await memorySettings(req,token))
      if (method==='POST' && url==='/admin/text-settings') return send(await textSettings(req,token))
      if (method==='POST' && url==='/admin/governance') return send(await governance(req,token))
      if (method==='POST' && url==='/admin/image-reviews') {
        const result=await images(req,token)
        if(Buffer.isBuffer(result.bytes)){
          res.setHeader('X-Review-Proof',result.proof)
          res.setHeader('X-Review-Version',String(result.version))
          return send(result.bytes,200,'image/webp')
        }
        return send(result)
      }
      if (method==='POST' && url==='/admin/content-reports') return send(await reports(req,token))
      if (method==='POST' && url==='/admin/privacy-cases') {
        const input=await body(req)
        const finish=store.contentAccess(token,Object.hasOwn(input??{},'text')?'privacy_case_reply':'privacy_case_read')
        try {
          check(operations,'隐私工单暂时不可用。',503)
          const result=operations.cases.staff(input)
          finish('success')
          return send(result)
        } catch(error) {finish('failed');throw error}
      }
      if (url==='/admin/login-policy') return send(await loginPolicy(req,token))
      if (await content(req,res,token,send)) return
      const match=/^\/admin\/(users|orders)(?:\?id=([0-9a-fA-F-]+))?$/.exec(url)
      const byReference=method==='POST' && url==='/admin/orders'
      check(byReference || method==='GET' && match,'未找到接口',404)
      const [,kind,id]=byReference ? [null,'orders',(await readForm(req,['reference'])).reference] : match
      check(['owner','viewer'].includes(current.role),'权限不足',403)
      const ticket=byReference && /^ELY-[1-9][0-9]{11}$/.test(id)
      check(ticket || id===undefined || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id),'请输入完整编号')
      let result
      try {
        result=byReference ? await query('orders',ticket?id:id.toLowerCase(),'reference') : await query(kind,id?.toLowerCase()??null)
        if (byReference) {
          if (!Array.isArray(result?.rows) || result.rows.length>1) throw Error()
          result={rows:result.rows.map(({id,status,createdAt,accountId,amountMinor,currency,fulfillment})=>
            ({id,status,createdAt,accountId,amountMinor,currency,fulfillment}))}
        }
      }
      catch {
        store.record(token,kind,'failed')
        throw new OperationError('业务数据暂时不可用，请稍后刷新',503)
      }
      // A password reset, logout or disable can race the database read.
      store.record(token,kind,'success')
      return send(result)
    } catch(error) {
      if (error instanceof OperationError) send({error:error.message},error.status)
      else send({error:'运营服务暂时不可用，请稍后重试'},500)
    }
  })
  server.maxConnections=48
  try {
    await new Promise((resolve,reject)=>{
      server.once('error',reject)
      server.listen(port,'127.0.0.1',resolve)
    })
  } catch(error) { operations?.close(); store.close(); throw error }
  return {url:'http://127.0.0.1:'+server.address().port,close:async()=>{
    await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})
    operations?.close()
    store.close()
  }}
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  process.umask(0o077)
  await startAdmin({file:databaseFile,hostname:'admin.reunion.chat',port:8793,
    memorySocket:process.env.ELYNEAR_MEMORY_SOCKET,
    textSocket:process.env.ELYNEAR_TEXT_SOCKET,
    operationsFile:'/var/lib/elynear-delivery/operations.sqlite',identityConfigured:true,
    themeToken:process.env.WORLD_THEMES_TOKEN,loginPolicyToken:process.env.XIJIE_LOGIN_POLICY_TOKEN,
    imageReviewsToken:process.env.ELYNEAR_IMAGE_REVIEW_TOKEN,governanceToken:process.env.ELYNEAR_GOVERNANCE_TOKEN,
    reviewOwnersFile:process.env.ELYNEAR_REVIEW_OWNERS_FILE,reportsToken:process.env.ELYNEAR_REPORTS_OPERATOR_TOKEN})
}

import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { check, images, openStore, OperationError } from './store.mjs'
import { body, clientRequest, sessionVerifier } from './client-api.mjs'

const assets = new Map([
  ['/', ['editor.html','text/html; charset=utf-8']],
  ['/editor.css',['editor.css','text/css; charset=utf-8']],
  ['/editor.js',['editor.js','text/javascript; charset=utf-8']],
  ['/logo.png',['../../frontend/public/elynear.png','image/png']],
  ...images.map(name=>['/art/'+name+'.webp',['../../frontend/public/world-themes/builtin/'+name+'.webp','image/webp']]),
])
function listen(server,port) {
  return new Promise((resolve,reject)=>{
    server.once('error',reject)
    server.listen(port,'127.0.0.1',()=>resolve('http://127.0.0.1:'+server.address().port))
  })
}
const shutdown = server => new Promise(resolve=>{
  if (!server.listening) return resolve()
  server.close(resolve)
  server.closeAllConnections()
})
export async function start({dir=join(homedir(),'.elynear','operations'),adminPort=8791,publicPort=8792,
  clock=Date.now,identityUrl,identityCookie='__Host-xijie_session'}={}) {
  const verify = sessionVerifier(identityUrl,identityCookie,clock)
  await mkdir(dir,{recursive:true,mode:0o700})
  const store=openStore(join(dir,'operations.sqlite'),clock,!!verify)
  const token=randomBytes(32).toString('hex')
  const expected=Buffer.from('Bearer '+token)
  function listener(admin) {
    const server=createServer({requestTimeout:10000,headersTimeout:10000},async(req,res)=>{
      res.setHeader('Cache-Control','no-store')
      res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
      res.setHeader('X-Content-Type-Options','nosniff')
      res.setHeader('Referrer-Policy','no-referrer')
      res.setHeader('Cross-Origin-Resource-Policy','same-origin')
      const send=(result,status=200,type='application/json; charset=utf-8')=>{
        res.writeHead(status,{'Content-Type':type})
        res.end(Buffer.isBuffer(result)?result:JSON.stringify(result))
      }
      try {
        const host='127.0.0.1:'+server.address().port
        check(req.headers.host===host,'请求地址无效',403)
        const path=req.url
        if(!admin) return send(await clientRequest(req,store,verify))
        check(['same-origin','none',undefined].includes(req.headers['sec-fetch-site']),'禁止跨站管理',403)
        if(req.method==='GET' && assets.has(path)) {
          const [name,type]=assets.get(path)
          return send(await readFile(new URL(name,import.meta.url)),200,type)
        }
        check(req.headers.origin==='http://'+host || (!req.headers.origin && req.method==='GET'),'请求来源无效',403)
        const auth=Buffer.from(req.headers.authorization||'')
        check(auth.length===expected.length && timingSafeEqual(auth,expected),'管理口令无效',401)
        if(req.method==='GET' && path==='/admin/state')return send(store.state())
        if(req.method==='GET' && path.startsWith('/admin/analytics?')) {
          const match=/^\/admin\/analytics\?days=(7|30)$/.exec(path)
          check(match,'仅支持 7 天或 30 天')
          return send(store.report(Number(match[1])))
        }
        check(req.method==='POST' && /^\/admin\/(save|publish|stop|rollback)$/.test(path),'未找到接口',404)
        return send(store.change(path.slice('/admin/'.length),await body(req)))
      } catch(error) {
        if(error instanceof OperationError)send({error:error.message},error.status)
        else send({error:'本地服务暂时不可用，请刷新后核对'},500)
      }
    })
    return server
  }
  const admin=listener(true),api=listener(false)
  async function close() {
    await Promise.all([shutdown(admin),shutdown(api)])
    store.close()
  }
  try {
    const adminUrl=await listen(admin,adminPort)
    const publicUrl=await listen(api,publicPort)
    return {adminUrl,publicUrl,token,close}
  } catch(error) { await close(); throw error }
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const service=await start({identityUrl:process.env.XIJIE_OPERATIONS_IDENTITY_URL,
    identityCookie:process.env.XIJIE_OPERATIONS_IDENTITY_COOKIE})
  console.log('西界运营 · 本机联调',service.adminUrl)
  console.log('管理口令仅本次启动有效',service.token)
  console.log('投放接口',service.publicUrl)
}

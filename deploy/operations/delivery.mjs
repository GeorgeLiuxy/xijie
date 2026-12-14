import { createServer } from 'node:http'
import { isIP } from 'node:net'
import { pathToFileURL } from 'node:url'
import { body, clientRequest, sessionVerifier } from './client-api.mjs'
import { readFileSync } from 'node:fs'
const helpAssets=new Map(['privacy-help.html','privacy-help.js','privacy.css'].map((name,i)=>[
  i===0?'/privacy-help':'/'+name, {data:readFileSync(new URL(name,import.meta.url)),type:['text/html','text/javascript','text/css'][i]}
]))
import { check, OperationError, openStore } from './store.mjs'

// No staff, theme, payment or general database credentials in this process.
export function deliveryServer({file,identityUrl,clock=Date.now,host='app.reunion.chat'}) {
  const verify=sessionVerifier(identityUrl,'__Host-xijie_session',clock)
  const store=openStore(file,clock,!!verify)
  let windowStart=clock(), total=0, pending=0
  const hits=new Map(), requests=new Map()
  const purge=setInterval(()=>{try{store.cases.sweep()}catch{console.error('Case expiry will retry.')}},3600000).unref()
  const server=createServer({maxHeaderSize:16384,requestTimeout:8000,headersTimeout:6000},async(req,res)=>{
    const send=(result,status=200)=>{
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store',
        'X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin'})
      res.end(JSON.stringify(result))
    }
    try {
      const h=req.headers, ip=h['x-ops-client']
      if (req.method==='GET' && /^\/(?:privacy-help(?:\?locale=(?:zh-CN|en)|\.js)?|privacy\.css)$/.test(req.url)) {
        check(h.host===host && isIP(ip) && h['x-forwarded-proto']==='https','请求来源无效',403)
        const asset=helpAssets.get(req.url.split('?')[0])
        res.writeHead(200,{'Content-Type':asset.type+'; charset=utf-8','Cache-Control':'no-store',
          'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
          'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow'})
        return res.end(asset.data)
      }
      check(h.host===host && isIP(ip) && h.origin==='https://'+host &&
        h['x-forwarded-proto']==='https' && (!h['sec-fetch-site'] || h['sec-fetch-site']==='same-origin'),'请求来源无效',403)
      if(clock()-windowStart>=60000) { windowStart=clock(); total=0; hits.clear();requests.clear() }
      const n=hits.get(ip)||0
      check(n<180 && total<3000 && pending<10,'请稍后重试',429)
      hits.set(ip,n+1)
      total++
      pending++
      try {
        if(req.method==='POST' && req.url==='/v1/operations/privacy-requests'){
          const v=await body(req)
          const bucket=(v?.action==='create'?'create:':'use:')+ip
          const count=requests.get(bucket)||0
          check(count<(v?.action==='create'?4:35),'请稍后再试。',429)
          requests.set(bucket,count+1)
          return send(store.cases.customer(v))
        }
        send(await clientRequest(req,store,verify))
      }
      finally { pending-- }
    } catch(error) {
      if (error instanceof OperationError) send({error:error.message},error.status)
      else send({error:'暂时不可用'},503)
    }
  })
  server.maxConnections=64
  server.once('close',()=>{clearInterval(purge);store.close()})
  return server
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  process.umask(0o007)
  deliveryServer({file:'/var/lib/elynear-delivery/operations.sqlite',identityUrl:'http://127.0.0.1:3101'})
    .listen(8792,'127.0.0.1')
}

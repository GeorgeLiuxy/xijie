import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { resolveSession } from '../services/people/dist/session.js'

// Exercise the real dependency adapter in each service over HTTP. No client
// header can supply or override the account's server-side enforcement state.
test('each business service rechecks suspensions on an existing session and rejects malformed decisions',async t=>{
  const cookie='sid='+'t'.repeat(43),grant={allowed:true,authorizationVersion:1}
  const state={sessionId:randomUUID(),accountId:randomUUID(),expiresAt:new Date(Date.now()+60000).toISOString(),
    storyStorage:grant,aiTextProcessing:grant}
  const server=createServer((req,res)=>{
    if(req.url!=='/internal/v1/session-context'||req.headers.cookie!==cookie)res.writeHead(401)
    res.end(JSON.stringify({data:state}))
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(()=>server.close())
  const origin='http://127.0.0.1:'+server.address().port
  const config={identityOrigin:origin,identityContextUrl:new URL('/internal/v1/session-context',origin),sessionCookie:'sid',serviceToken:'a'.repeat(64)}
  for(const name of ['people','conversations','media','memories','social','gifts']){
    await t.test(name,async()=>{
      const dep=name==='people'?null:new (await import('../services/'+name+'/dist/dependencies.js')).Dependencies(config)
      const get=()=>dep?dep.session(cookie,state.sessionId):resolveSession(config,cookie,randomUUID(),state.sessionId)
      delete state.enforcement
      assert.equal((await get()).accountId,state.accountId)
      state.enforcement={suspended:true,publishingRestricted:false}
      await assert.rejects(get(),e=>e.status===403 && e.code==='ACCOUNT_SUSPENDED')
      state.enforcement={suspended:'false'}
      await assert.rejects(get(),e=>e.status===503)
      state.enforcement={suspended:false,publishingRestricted:true}
      assert.equal((await get()).enforcement.publishingRestricted,true)
      state.enforcement.publishingRestricted=false
      assert.equal((await get()).enforcement.publishingRestricted,false)
    })
  }
})

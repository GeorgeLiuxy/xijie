import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { closeSync, chmodSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import { textModel, validScope, readTextPolicy, textAllowed } from './managed-text.mjs'

const actionKeys = {
  status: [], save: ['revision','key'], test: ['revision'], discard: ['revision'], prepare: ['revision'],
  publish: ['revision','accounts','dailyLimit','dailyTotal','confirmAll'],
  pause: ['revision'], remove: ['revision'],
}
const validKey = key => typeof key === 'string' && /^sk-[a-zA-Z0-9_-]{20,500}$/.test(key)
const aad = Buffer.from('elynear/managed-text/v1')
const ttl = 30 * 60_000
const exact = (body, keys) => Object.keys(body).length === keys.length && keys.every(k => Object.hasOwn(body,k))
function privateBytes(path) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > 32768 || (process.platform !== 'win32' && (stat.mode & 0o077))) throw Error('Unsafe private file')
  return readFileSync(path)
}
function replace(path, bytes, mode, durable = false) {
  const tmp = path + '.' + randomUUID()
  const fd = openSync(tmp,'wx',0o600)
  try {
    try {
      writeFileSync(fd,bytes)
      if (mode !== 0o600) chmodSync(tmp,mode)
      if (durable) fsyncSync(fd)
    } finally { closeSync(fd) }
    renameSync(tmp,path)
    if (durable && process.platform !== 'win32') {
      const directory = openSync(dirname(path),'r')
      try { fsyncSync(directory) } finally { closeSync(directory) }
    }
  } finally { rmSync(tmp,{force:true}) }
}
function seal(master, value, domain = aad) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm',master,iv)
  cipher.setAAD(domain)
  return Buffer.concat([iv,cipher.update(JSON.stringify(value),'utf8'),cipher.final(),cipher.getAuthTag()])
}
function open(master, data, domain = aad) {
  const decipher = createDecipheriv('aes-256-gcm',master,data.subarray(0,12))
  decipher.setAAD(domain)
  decipher.setAuthTag(data.subarray(-16))
  return JSON.parse(Buffer.concat([decipher.update(data.subarray(12,-16)),decipher.final()]).toString('utf8'))
}

export function privateSettings(vault, masterFile, namespace) {
  if (![vault,masterFile].every(path => path && isAbsolute(path)) || vault === masterFile) throw Error('Invalid vault paths')
  const master = privateBytes(masterFile)
  if (master.length !== 32) throw Error('Invalid sealing credential')
  const domain = Buffer.from(namespace, 'utf8')
  return {
    load() {
      try { return open(master, privateBytes(vault), domain) }
      catch (error) { if (error.code !== 'ENOENT') throw Error('Cannot open private settings'); return null }
    },
    save(value) { replace(vault, seal(master,value,domain), 0o600, true) },
    close() { master.fill(0) },
  }
}

export function publishPolicy(file, value) {
  if (value === null) rmSync(file,{force:true})
  else replace(file, JSON.stringify(value), 0o640)
}

// The probe never receives a conversation, a profile or a caller-provided prompt.
async function probe(fetcher, key) {
  try {
    const r = await fetcher('https://api.openai.com/v1/chat/completions',{
      method:'POST', redirect:'error', signal:AbortSignal.timeout(15000),
      headers:{'content-type':'application/json',authorization:'Bearer '+key},
      body:JSON.stringify({model:textModel,store:false,reasoning_effort:'none',max_completion_tokens:16,
        messages:[{role:'user',content:'Reply only with OK.'}]}),
    })
    if (!r.ok) {
      await r.body?.cancel()
      return ({401:'key',403:'access',404:'access',429:'limit'})[r.status] ?? 'provider'
    }
    const result = await r.json()
    const choice = result?.choices?.[0]
    return choice?.finish_reason === 'stop' && choice.message?.content?.trim() === 'OK' ? null : 'response'
  } catch { return 'network' }
}

export function textControl({vault, masterFile, fetcher = fetch, clock = Date.now}) {
  const policyFile = process.env.ELYNEAR_TEXT_POLICY_FILE
  if (![vault, masterFile, policyFile].every(p => p && isAbsolute(p)) || new Set([vault,masterFile,policyFile]).size !== 3) throw Error('Invalid control paths')
  rmSync(policyFile,{force:true})
  const master = privateBytes(masterFile)
  if (master.length !== 32) throw Error('Invalid sealing credential')
  let state
  try { state = open(master,privateBytes(vault)) }
  catch (error) {
    if (error.code !== 'ENOENT') throw Error('Cannot open text configuration')
    state = {revision:randomUUID(), active:null, candidate:null}
    replace(vault,seal(master,state),0o600,true)
  }
  if (state.active && (!validScope(state.active) || !validKey(state.active.key) || state.active.model !== textModel)) throw Error('Invalid published configuration')
  let closed = false, busy = false, nextProbe = 0
  function heartbeat() {
    const active = state.active
    if (closed || !active) { rmSync(policyFile,{force:true}); return }
    const {revision, accounts, dailyLimit, dailyTotal, model, activatedAt} = active
    replace(policyFile,JSON.stringify({revision,accounts,dailyLimit,dailyTotal,model,activatedAt,timestamp:clock(),
      ...(process.env.ELYNEAR_LETTER_REPLY_REVISION === revision ? {letterReplyRevision:revision} : {}),
      ...(process.env.ELYNEAR_OFFLINE_LIFE_REVISION === revision ? {offlineLifeRevision:revision} : {}),
    }),0o640)
  }
  function commit(change) {
    if (closed) throw Error('Service stopping')
    const next = {...state,...change,revision:randomUUID()}
    replace(vault,seal(master,next),0o600,true)
    state = next
    heartbeat()
  }
  function summary() {
    const a = state.active, c = state.candidate
    return {revision:state.revision,model:textModel,active:a ? {
      accounts:a.accounts, dailyLimit:a.dailyLimit, dailyTotal:a.dailyTotal, activatedAt:a.activatedAt,
    }:null, candidate:!!c, testedAt:c?.testedAt ?? null, verified:!!c?.testedAt && clock() >= c.testedAt && clock()-c.testedAt < ttl}
  }
  async function command(input) {
    if (closed || !input || typeof input !== 'object' || typeof input.action !== 'string' ||
        !Object.hasOwn(actionKeys,input.action) || !exact(input,['action',...actionKeys[input.action]])) return {error:'invalid'}
    if (input.action === 'status') return summary()
    if (input.revision !== state.revision) return {error:'stale'}
    if (busy && !['pause','remove'].includes(input.action)) return {error:'busy'}
    busy = true
    try {
      switch (input.action) {
        case 'prepare':
          if (!state.active || state.candidate) return {error:'invalid'}
          commit({candidate:{key:state.active.key,testedAt:null}})
          break
        case 'save':
          if (!validKey(input.key)) return {error:'invalidKey'}
          commit({candidate:{key:input.key,testedAt:null}})
          break
        case 'test': {
          const candidate = state.candidate
          if (!candidate) return {error:'empty'}
          if (clock() < nextProbe) return {error:'rate'}
          nextProbe = clock()+10000
          const error = await probe(fetcher,candidate.key)
          if (closed || state.revision !== input.revision) return {error:'stale'}
          commit({candidate:{key:candidate.key,testedAt:error ? null : clock()}})
          if (error) return {error}
          break
        }
        case 'publish': {
          if (!summary().verified) return {error:'untested'}
          if (!validScope(input) || input.confirmAll !== (input.accounts[0] === '*')) return {error:'scope'}
          const {accounts,dailyLimit,dailyTotal} = input
          commit({active:{key:state.candidate.key,model:textModel,accounts,dailyLimit,dailyTotal,
            activatedAt:clock(),revision:randomUUID()},candidate:null})
          break
        }
        case 'pause':
          if (!state.active) return {error:'empty'}
          commit({active:null,candidate:{key:state.candidate?.key ?? state.active.key,testedAt:null}})
          break
        case 'discard': commit({candidate:null}); break
        case 'remove': commit({candidate:null,active:null}); break
      }
      return summary()
    } finally { busy = false }
  }
  return {command, heartbeat,
    credentials(accountId,purpose='text_reply') {
      const active = state.active
      const valid = id => {
        const live = readTextPolicy()
        return !closed && !!active && active === state.active && id === accountId &&
          live?.revision === active.revision && textAllowed(live,id,purpose)
      }
      return valid(accountId) ? {model:textModel,apiKey:active.key,purpose,valid} : null
    },
    close() { closed = true; heartbeat() },
  }
}

// Only the local staff service can connect to this private socket. No TCP listener.
export async function serveTextControl(control, socketPath) {
  const server = createServer({maxHeaderSize:1024,requestTimeout:10000}, async (req,res) => {
    const reply = value => { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(value)) }
    try {
      if (req.method !== 'POST' || req.url !== '/control' || req.headers['content-type'] !== 'application/json') return reply({error:'invalid'})
      const body = []
      let size = 0
      for await (const chunk of req) {
        if ((size+=chunk.length) > 4096) return reply({error:'invalid'})
        body.push(chunk)
      }
      reply(await control.command(JSON.parse(Buffer.concat(body).toString('utf8'))))
    } catch { reply({error:'unavailable'}) }
  })
  if (process.platform !== 'win32') {
    if (!isAbsolute(socketPath)) throw Error('Invalid private socket')
    try { if (lstatSync(socketPath).isSocket()) rmSync(socketPath) }
    catch (e) { if (e.code !== 'ENOENT') throw e }
  }
  server.maxConnections = 8
  await new Promise((ok,fail) => { server.once('error',fail); server.listen(socketPath,ok) })
  if (process.platform !== 'win32') chmodSync(socketPath,0o660)
  return server
}

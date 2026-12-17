import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

async function compile(module) {
  const source = await readFile(new URL('../src/'+module+'.ts', import.meta.url),'utf8')
  return ts.transpileModule(source,{ compilerOptions:{ target:ts.ScriptTarget.ES2022, module:ts.ModuleKind.CommonJS } }).outputText
}
const dates = {}, sync = {}, values = new Map()
const accountId = randomUUID(), person = randomUUID(), sessionId = randomUUID()
const day = { id:randomUUID(), person, label:'第一次写信', monthDay:'05-01' }
const copy = { custom:[day], bookmarks:[[person,randomUUID()]] }
const days = 'xijie.days.v1.'+accountId+'.settings', marks = 'xijie.memory.bookmark.v1.'+accountId+'.items'
const erased = 'xijie.private-drafts-erased.'+accountId
let quota = false, request
const localStorage = {
  getItem: key => values.get(key) ?? null,
  setItem(key,value) {
    if (quota && key === marks) throw Error('full')
    values.set(key,value)
  },
  removeItem:key => values.delete(key),
}
vm.runInNewContext(await compile('importantDates'),{ exports:dates })
vm.runInNewContext(await compile('keepsakeSync'),{ exports:sync, require:()=>dates, Headers, Event, window:new EventTarget(),
  localStorage, crypto:globalThis.crypto, fetch:(...args)=>request(...args) })

test('a device import cannot overwrite intervening edits or restore erased data',()=>{
  values.clear()
  const active = new Set([person])
  const initial = sync.readDevice(accountId)
  assert.throws(()=>initial.importCopy(copy,new Set()), /directory/)
  values.set(marks,'[]')
  assert.throws(()=>initial.importCopy(copy,active), /changed/)
  const again = sync.readDevice(accountId)
  values.set(erased,'1')
  assert.throws(()=>again.importCopy(copy,active), /changed/)
  assert.throws(()=>sync.readDevice(accountId), /unavailable/)
  assert.equal(values.has(days),false)
})

test('failed second write rolls back, import is additive and keeps device edits and preferences',()=>{
  values.clear()
  const active = new Set([person])
  const original = JSON.stringify({ custom:[], showToday:true, hiddenOn:'2026-12-17' })
  values.set(days,original)
  quota=true
  const device=sync.readDevice(accountId)
  assert.throws(()=>device.importCopy(copy,active), /full/)
  assert.equal(values.get(days),original)
  quota=false
  assert.equal(device.importCopy(copy,active),2)
  assert.equal(sync.readDevice(accountId).importCopy({ ...copy, custom:[{...day,label:'别处的日期'}] },active),0)
  assert.deepEqual(JSON.parse(values.get(days)),{...JSON.parse(original),custom:[day]})
})

test('backup sends only allowed fields, rejects corrupted bookmarks and refuses stale server results',async()=>{
  values.clear()
  values.set(days,JSON.stringify({custom:[{ ...day, privateText:'no' }], showToday:true, ideas:{visit:1,letter:2,bookmark:3} }))
  values.set(marks,JSON.stringify([[person,'not an id']]))
  assert.throws(()=>sync.readDevice(accountId),/invalid/)
  values.set(marks,JSON.stringify(copy.bookmarks))
  const data=sync.readDevice(accountId).data
  const save=()=>sync.accountCopy(sessionId,new AbortController().signal,{ version:1,data })
  request=(url,init)=>{
    assert.equal(url,'/v1/person-reminders/keepsakes')
    assert.equal(init.headers.get('If-Match'),'"v1"')
    assert.equal(init.headers.get('X-Xijie-Expected-Session'),sessionId)
    assert.deepEqual(JSON.parse(init.body),copy)
    return Response.json({ data:{ ...copy,version:2,canSave:true } })
  }
  assert.equal((await save()).version,2)
  request=()=>Response.json({data:{...copy, version:1,canSave:true}})
  await assert.rejects(save(),/invalid/)
  request=()=>new Response(null,{status:409})
  await assert.rejects(save(),/changed/)
})

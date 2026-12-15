import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { audit, candidate } from './check.mjs'
import { androidLinks } from '../android-links.mjs'
import { prepareMaterialPolicies } from '../../../backend/services/identity/scripts/material-policies.mjs'
import { preparePrivacyNotice } from '../../../backend/services/identity/scripts/privacy-notice.mjs'

const {notice,material} = await candidate()
const cert = '1234'.repeat(16)
const configs = async key => JSON.parse(await readFile(new URL('./' + key + '.candidate.json',import.meta.url),'utf8'))

test('Play v1 keeps mandatory review and binds both translations to the same reviewed revision', async () => {
  assert.equal(notice.version,material.noticeVersion)
  assert.equal(material.policies.length,4)
  for (const item of [...material.policies.filter(x => x.kind.includes('photo')), {zh:notice.bodies['zh-CN'],en:notice.bodies.en}]) {
    assert.match(item.zh,/须经人工安全审核/)
    assert.match(item.en,/require a manual safety review/)
    assert.doesNotMatch(item.zh,/无需人工审核/)
    assert.doesNotMatch(item.en,/without manual review/)
  }
  for(const body of Object.values(notice.bodies)) {
    for(const term of ['Firebase','Google','OpenAI','ByteVirt','18']) assert.ok(body.includes(term))
  }
  for(const [kind,prepare,expected] of [['privacy',preparePrivacyNotice,notice],['material',prepareMaterialPolicies,material]]) {
    const config = await configs(kind)
    assert.throws(() => prepare({...config,photoReviewMode:'typo'}))
    const original = prepare({...config,photoReviewMode:undefined})
    assert.notEqual(expected.fingerprint,original.fingerprint)
    assert.deepEqual(original,prepare({...config,photoReviewMode:'private'}))
  }
})

function fixture({native=true,current=true,corrupt=false,missing=false}={}) {
  return async function load(url,options) {
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    assert.equal(options.method ?? 'GET','GET')
    const u = new URL(url)
    assert.equal(u.origin,'https://app.reunion.chat')
    const loc = u.searchParams.get('locale')
    const path = u.pathname
    const html = text => new Response(text,{headers:{'Content-Type':'text/html'}})
    if(path==='/v1/auth/providers') {
      assert.equal(options.headers['X-Xijie-Platform'],'android')
      return Response.json({data:[{id:'google',enabled:true,nativeHandoffEnabled:true,nativeSdkEnabled:native}],
        meta:{loginPolicy:{channels:['google'],maintenance:false}}})
    }
    if(path==='/.well-known/assetlinks.json') return Response.json(androidLinks([cert]))
    if(path.startsWith('/legal/')) return new Response(await readFile(new URL('../../../frontend/public'+path,import.meta.url),'utf8'))
    if(path==='/v1/policies/delete-account') return html(missing ? '<div id="root"></div>' :
      '申请注销西界账号 Delete your Elynear account <a href="/?action=delete-account">Start</a> /privacy-help')
    if(path==='/v1/policies/privacy') return html('/v1/policies/delete-account?locale='+loc)
    if(path==='/v1/policies/current') return Response.json({data:[
      {id:'privacy',kind:'privacy_notice',version:notice.version,publicContact:notice.publicContact},
      ...material.policies.map(p=>({id:p.kind,kind:p.kind,version:p.version,materialScope:current?'personal_material':'synthetic_only'})),
    ]})
    const id = path.split('/')[3]
    if(id==='privacy') return new Response(notice.bodies[loc])
    const policy = material.policies.find(p=>p.kind===id)
    return new Response(loc==='en' ? policy.en+(corrupt?' modified':'') : policy.zh)
  }
}

test('both locale bodies, credentials-free requests and Play certificate must match',async () => {
  assert.deepEqual((await audit(fixture(),[cert])).filter(p=>!p.ok),[])
  assert.deepEqual((await audit(fixture({native:false,current:false,missing:true}),['3210'.repeat(16)])).filter(p=>!p.ok).map(p=>p.name),
    ['app_links','deletion_links_en','deletion_links_zh-CN','google_android','permissions_en','permissions_zh-CN'])
  assert.deepEqual((await audit(fixture({corrupt:true}))).filter(p=>!p.ok).map(p=>p.name),['app_links','permissions_en'])
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { audit, candidate } from './check.mjs'
import { prepareSyntheticDisclosure, readBodies } from './privacy-synthetic.mjs'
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

const web = {
  '/':'<script type="module" crossorigin src="/assets/index-B9axn6p4.js"></script>',
  '/assets/index-B9axn6p4.js':'const lazy=()=>import(`./App-F54NQ8A5.js`)',
  '/assets/App-F54NQ8A5.js':'import{n as $e,t as et}from"./freePlay-CfSjAjpc.js"',
  '/assets/freePlay-CfSjAjpc.js':'const markers=[`ElynearMarket/global`,"ElynearRelease/play-v1","ElynearRelease/free-v1"]',
}

function fixture({native=true,current=true,corrupt=false,missing=false,registration='open',assets=web,webReads=[]}={}) {
  return async function load(url,options) {
    assert.equal(options.credentials,'omit')
    assert.equal(options.redirect,'error')
    assert.equal(options.method ?? 'GET','GET')
    const u = new URL(url)
    assert.equal(u.origin,'https://app.reunion.chat')
    const loc = u.searchParams.get('locale')
    const path = u.pathname
    const html = text => new Response(text,{headers:{'Content-Type':'text/html'}})
    if (path === '/' || path.startsWith('/assets/')) {
      webReads.push(path)
      assert.equal(options.headers['User-Agent'],'Android ElynearMarket/global ElynearRelease/play-v1')
      assert.equal(u.search,'')
      assert.ok(Object.hasOwn(assets,path))
      if (path === '/') return html(assets[path])
      const mime = path.includes('/App-') ? 'application/javascript' : 'text/javascript; charset=UTF-8'
      return new Response(assets[path],{headers:{'Content-Type':mime}})
    }
    if(path==='/v1/auth/providers') {
      assert.equal(options.headers['X-Xijie-Platform'],'android')
      assert.equal(options.headers['X-Xijie-Market'],'global')
      assert.equal(options.headers['X-Xijie-Login-Version'],'2')
      const sdk = typeof native === 'function' ? native(options.headers['User-Agent']) : native
      return Response.json({data:[{id:'google',enabled:true,nativeHandoffEnabled:true,nativeSdkEnabled:sdk}],
        meta:{loginPolicy:{channels:['account','google'],preferred:'account',maintenance:false,registration}}})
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

test('free preflight stays independent and billing preflight checks both Play builds and browser-only internal separately',async () => {
  const internal = 'Android ElynearMarket/global'
  const free = internal + ' ElynearRelease/free-v1'
  const paid = internal + ' ElynearRelease/play-v1'
  async function probe(includeBilling, enabled) {
    const agents = [], webReads = []
    const request = fixture({webReads,native:agent => {
      agents.push(agent)
      return enabled.includes(agent)
    }})
    const results = await audit(request,[cert],includeBilling ? {includeBilling:true} : undefined)
    assert.deepEqual(agents,includeBilling ? [free,paid,internal] : [free])
    assert.deepEqual(webReads,includeBilling ? Object.keys(web) : [])
    return results.filter(row => !row.ok).map(row => row.name)
  }
  assert.deepEqual(await probe(false,[free]),[])
  assert.deepEqual(await probe(true,[free,paid]),[])
  assert.deepEqual(await probe(true,[free]),['google_android_play_v1'])
  assert.deepEqual(await probe(true,[paid]),['google_android'])
  assert.deepEqual(await probe(true,[free,paid,internal]),['google_android_internal'])
})

test('Play policy must surface Google and keep Elynear account access independently of the free build', async () => {
  const original = fixture({native:agent => agent.includes('ElynearRelease/')})
  async function probe(policy) {
    const results = await audit(async (url,options) => {
      const result = await original(url,options)
      if (!url.endsWith('/v1/auth/providers') || !options.headers['User-Agent'].endsWith('/play-v1')) return result
      const reply = await result.json()
      Object.assign(reply.meta.loginPolicy, policy)
      return Response.json(reply)
    }, [cert], {includeBilling:true})
    const failures = results.filter(row => !row.ok)
    assert.ok(failures.every(row => row.name === 'google_android_play_v1'))
    return failures.map(row => row.details)
  }
  assert.deepEqual(await probe({}), [])
  assert.deepEqual(await probe({promotedChannels:['google']}), [])
  assert.deepEqual(await probe({preferred:'google',promotedChannels:['account']}), [])
  assert.deepEqual(await probe({preferred:'auto',channels:['guest','google','account'],promotedChannels:['account']}), [])
  assert.deepEqual(await probe({preferred:'google',promotedChannels:['google']}), ['Elynear account hidden on Play'])
  assert.deepEqual(await probe({preferred:'guest'}), ['Invalid primary Play login method'])
  assert.deepEqual(await probe({promotedChannels:['account']}), ['Google login hidden on Play'])
  for (const promotedChannels of [[], 'google', ['google','google'], ['google','guest']]) {
    assert.equal((await probe({promotedChannels})).length,1)
  }
  for (const channels of [['google','guest'], 'google,account', ['google','account','google']]) {
    assert.equal((await probe({channels})).length,1)
  }
})

test('billing preflight catches an old live frontend even with upgraded Android identity',async () => {
  const [home,entry,app,edition] = Object.keys(web)
  const native = agent => agent.includes('ElynearRelease/')
  const fail = async (assets, expected, depth, wrongMime=false) => {
    const webReads = []
    const request = fixture({assets,webReads,native})
    const results = await audit(async (url,options) => {
      const result = await request(url,options)
      if (wrongMime && url.endsWith(edition)) result.headers.set('Content-Type','text/html')
      return result
    },[cert],{includeBilling:true})
    assert.deepEqual(webReads,Object.keys(web).slice(0,depth))
    assert.deepEqual(results.filter(row => !row.ok).map(row => row.name),['web_play_releases'])
    assert.match(results.find(row => row.name === 'web_play_releases').details,expected)
  }
  await fail({...web,[edition]:'const free="ElynearRelease/free-v1"'},/lacks ElynearRelease\/play-v1/,4)
  await fail({...web,[edition]:web[edition].replace('free-v1','free-v10')},/lacks ElynearRelease\/free-v1/,4)
  await fail({...web,[home]:web[home].replace('/assets/','https://other.invalid/assets/')},/module: index/,1)
  await fail({...web,[entry]:web[entry].replace('./App-','../App-')},/module: App/,2)
  await fail({...web,[app]:'const preload=["assets/freePlay-CfSjAjpc.js"]'},/module: freePlay/,3)
  await fail(web,/Unexpected response type/,4,true)
})

test('closed test rejects the personal-material proposal and a disabled registration channel',async () => {
  const results = await audit(fixture({registration:'closed'}),[cert],{closedTest:true})
  assert.deepEqual(results.filter(x => !x.ok).map(x => x.name),['closed_test_policy','closed_test_registration'])
  assert.ok(!results.some(x => x.name.startsWith('permissions_')))
})

const snapshot = process.env.ELYNEAR_PRIVACY_SNAPSHOT ?? '.tmp/play-v1/privacy-disclosure/snapshot'
test('closed preflight requires both published v9 translations, matching public pages and synthetic-only grants', {
  skip:!process.env.ELYNEAR_PRIVACY_SNAPSHOT && !existsSync(snapshot),
},async () => {
  const old = await readBodies(snapshot)
  const {notice:next} = prepareSyntheticDisclosure(old)
  const fallback = fixture()
  const probe = async (version,change='') => {
    let providers = 0
    const request = async (url,options) => {
      const u = new URL(url), loc = u.searchParams.get('locale')
      if (u.pathname === '/v1/auth/providers') providers++
      if (!u.pathname.startsWith('/v1/policies/') || u.pathname.endsWith('delete-account')) return fallback(url,options)
      const {data} = JSON.parse(await readFile(join(snapshot,'current.' + loc + '.json'),'utf8'))
      const policy = data.find(p => p.kind === 'privacy_notice')
      policy.version = version
      policy.documentUrl = '/v1/policies/' + policy.id + '/' + version + '?locale=' + loc
      if (change === 'scope' && loc === 'en') data.find(p => p.kind === 'private_photo_storage').materialScope = 'personal_material'
      if (u.pathname.endsWith('/current')) return Response.json({data})
      const body = version === 9 ? next.bodies[loc] : old[loc]
      if (u.pathname.endsWith('/privacy')) {
        const [heading,...text] = body.trim().replaceAll('&','&amp;').replaceAll('<','&lt;')
          .replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;').split('\n\n')
        if (change === 'page' && loc === 'zh-CN') text.pop()
        return new Response('<h1>' + heading + '</h1>' + text.map(p => '<p>' + p + '</p>').join('') +
          '/v1/policies/delete-account?locale=' + loc,{headers:{'Content-Type':'text/html'}})
      }
      assert.equal(u.pathname + u.search,policy.documentUrl)
      return new Response(body)
    }
    const results = await audit(request,[cert],{closedTest:true})
    assert.equal(providers,1)
    return results.filter(row => !row.ok).map(row => row.details)
  }
  assert.deepEqual(await probe(9),[])
  assert.match((await probe(8))[0],/disclosures are not published/)
  assert.match((await probe(9,'scope'))[0],/private_photo_storage/)
  assert.match((await probe(9,'page'))[0],/Public privacy page/)
})

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { prepareGiftMaterials } from '../../tools/prepare-gift-materials.mjs'
import { compareMaterials } from './materials-api.mjs'

const reference = await prepareGiftMaterials()
const active = () => reference.seeds.map(g => ({id:g.id,version:g.version,snapshot:structuredClone(g)}))
const row = (report,id) => report.rows.find(item=>item.id === id)

test('all 21 direct gifts have dedicated art and their catalogue filters agree with the actual renders', () => {
  const report=compareMaterials(reference,active())
  const direct=report.rows.filter(item=>item.direct)
  assert.equal(report.rows.length,50)
  assert.equal(report.rows.filter(item=>item.art.type==='image').length,5)
  assert.equal(report.rows.filter(item=>item.art.type==='light').length,4)
  const drawings=report.rows.filter(item=>item.art.type==='illustration')
  assert.equal(drawings.length,13)
  assert.equal(report.rows.filter(item=>item.art.type==='symbol').length,28)
  assert.ok(direct.every(item=>item.art.type!=='symbol'))
  assert.equal(new Set(drawings.map(item=>item.art.base64)).size,13)
  for(const item of drawings){
    assert.ok(item.direct)
    assert.equal(item.art.file,'frontend/src/gifts/GiftIllustration.tsx')
    const svg=Buffer.from(item.art.base64,'base64').toString()
    assert.ok(svg.includes('data-illustration="'+item.id+'"'))
    assert.doesNotMatch(svg, /<script|<foreignObject|\bhref=|<image|<text|\bon[a-z]+=|NaN|undefined/i)
    const ids=[...svg.matchAll(/\bid="([^"]+)"/g)].map(m=>m[1])
    assert.equal(new Set(ids).size,ids.length)
    for(const [,id] of svg.matchAll(/url\(#([^()]+)\)/g)) assert.ok(ids.includes(id))
  }
  assert.ok(report.rows.every(item=>item.art.base64 && item.state==='match' && !item.sourceDiff.length))
  assert.equal(direct.length,21)
  assert.equal(direct.filter(item=>item.placement).length,7)
  assert.deepEqual(direct.filter(item=>!item.seed.cost).map(item=>item.id),['paper-crane','postcard','family-letter'])
  assert.ok(!row(report,'ball').direct && row(report,'ball').placement)
  assert.equal(row(report,'hearth').placement,null)
})

test('missing, extra, malformed, stale and renamed records cannot be confused with an outage', () => {
  const rows = active().filter(item=>item.id!=='beacon')
  const sample = id=>rows.find(item=>item.id===id)
  sample('postcard').snapshot.cost=11
  sample('flowers').version=2
  sample('family-letter').snapshot.id='another'
  sample('path-lamp').snapshot.available=false
  sample('star-lamp').snapshot.name='旧名'
  sample('star-lamp').snapshot.staffOnly='private-extra-field'
  const extra = structuredClone(sample('cloth'))
  extra.id=extra.snapshot.id='unlisted'
  rows.push(extra)
  const result=compareMaterials(reference,rows)
  assert.equal(result.connected,true)
  assert.equal(row(result,'beacon').state,'missing')
  assert.equal(row(result,'unlisted').state,'extra')
  assert.equal(row(result,'unlisted').client,null)
  assert.equal(row(result,'flowers').state,'invalid')
  assert.equal(row(result,'family-letter').active,null)
  assert.deepEqual(row(result,'postcard').diff,['cost'])
  assert.equal(row(result,'path-lamp').activeDirect,false)
  assert.deepEqual(row(result,'star-lamp').diff,['name'])
  assert.doesNotMatch(JSON.stringify(result),/private-extra-field/)
  assert.throws(()=>compareMaterials(reference,[extra,extra]))
  const absent=compareMaterials(reference,null)
  assert.ok(!absent.connected && absent.rows.every(g=>g.state==='unknown' && g.activeDirect===null))
  const empty=compareMaterials(reference,[])
  assert.ok(empty.connected && empty.rows.every(g=>g.state==='missing'))
})

test('client and service drift remains visible without a database',()=>{
  const changed=structuredClone(reference)
  changed.seeds[0].en='Past name'
  changed.visuals['star-lamp'].placement=null
  const report=compareMaterials(changed,null)
  assert.deepEqual(row(report,'paper-crane').sourceDiff,['en'])
  assert.deepEqual(row(report,'star-lamp').sourceDiff,['placement'])
})

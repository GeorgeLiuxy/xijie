import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile, unlink } from 'node:fs/promises'
import { request } from 'node:http'
import { checkImage, checkMusic, limit, musicLimit, scenes, themeStore, times, validate } from './themes.mjs'
import { start } from './server.mjs'

// A real, solid-colour lossless 1536 x 768 WebP. No image library needed for the tests.
const webp = Buffer.from('UklGRlYAAABXRUJQVlA4TEkAAAAv/8W/AAdQrcpUrf8BgUCyP/oCRfQ/4z//+c9//vOf//znP//5z3/+85///Oc///nPf/7zn//85z//+c9//vOf//znP//5z/8FAA==', 'base64')
function builtin() {
  return { schema: 1, revision: 'builtin', scenes: Object.fromEntries(scenes.map(scene => [scene, {
    title: ['站台', 'Platform'], hotspot: [0, -20],
    images: Object.fromEntries(times.map(time => [time, 'builtin/' + scene + '-' + time + '.webp'])),
  }])) }
}
async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), 'elynear-themes-'))
  t.after(() => rm(temp, { recursive: true, force: true }))
  const dir = join(temp, 'public', 'world-themes')
  const privateDir = join(temp, 'private')
  const data = builtin()
  await mkdir(join(dir, 'builtin'), { recursive: true })
  await writeFile(join(dir, 'builtin.json'), JSON.stringify(data))
  for (const scene of Object.values(data.scenes))
    for (const path of Object.values(scene.images)) await writeFile(join(dir, path), webp)
  return { dir, privateDir, data, store: await themeStore(dir, privateDir) }
}

test('fixed schema, per-slot paths, plain titles and exact numeric bounds', () => {
  const { courtyard } = validate(builtin()).scenes
  assert.equal(courtyard.images.day, 'builtin/courtyard-day.webp')
  for (const edit of [
    m => { m.schema = 2 },
    m => { m.scenes.unknown = {} },
    m => { delete m.scenes.tide },
    m => { m.scenes.cabin.url = 'javascript:alert(1)' },
    m => { m.scenes.isles.title = ['<svg>', 'Title'] },
    m => { m.scenes.isles.title = ['站台', 'x'.repeat(61)] },
    m => { m.scenes.isles.title = ['站台', 'a\nb'] },
    m => { m.scenes.isles.title = ['   ', 'Title'] },
    m => { m.scenes.isles.hotspot = [181, -20] },
    m => { m.scenes.isles.hotspot = [0, -85.1] },
    m => { m.scenes.isles.hotspot = ['20', 0] },
    m => { m.scenes.isles.hotspot = [NaN, 0] },
    m => { m.scenes.isles.images.day = '../isles-day.webp' },
    m => { m.scenes.isles.images.day = 'builtin/cabin-day.webp' },
    m => { m.scenes.isles.images.day = 'builtin/isles-sunset.webp' },
  ]) {
    const manifest = builtin()
    edit(manifest)
    assert.throws(() => validate(manifest))
  }
  const valid = builtin()
  valid.scenes.isles.hotspot = [-180, 85]
  valid.scenes.isles.title = ['  站台  ', 'a'.repeat(60)]
  assert.equal(validate(valid).scenes.isles.title[0], '站台')
})

test('WebP chunk, 2:1 ratio, width, file size and animation checks', () => {
  assert.doesNotThrow(() => checkImage(webp))
  assert.throws(() => checkImage(Buffer.from('<svg>')))
  assert.throws(() => checkImage(webp.subarray(0, -1)))
  assert.throws(() => checkImage(Buffer.alloc(limit + 1)))
  for (const [w, h] of [[800, 400], [1600, 799], [8200, 4100]]) {
    const altered = Buffer.from(webp)
    altered.writeUInt32LE((w - 1) | ((h - 1) << 14), 21)
    assert.throws(() => checkImage(altered), /2:1/)
  }
  const anim = Buffer.from(webp)
  anim.write('ANIM', 12)
  assert.throws(() => checkImage(anim))
})

const customId='w-71a7fce03510'
function addWorld(data) {
  data.worlds=[{id:customId,title:['水岸','Waterside'],description:['风从湖面吹来。','A breeze from the lake.'],
    hotspot:[25,-10],images:{day:'',sunset:'',night:''},music:null}]
  return new Map(times.map(t=>[customId+'-'+t+'.webp',new Blob([webp])]))
}
// Two structurally complete MPEG-1 Layer III frames for the container checks.
function soundtrack() {
  const frame=Buffer.alloc(417)
  frame.set([0xff,0xfb,0x90,0x64])
  return Buffer.concat([frame,frame])
}
test('new worlds and soundtracks remain private until activation; selective reuse and rollback',async t=>{
  const {dir,privateDir,store,data}=await fixture(t)
  const files=addWorld(data)
  files.set(customId+'.mp3',new Blob([soundtrack()]))
  files.set('tide.mp3',new Blob([soundtrack()]))
  const first=(await store.save('新世界',data,files)).manifest
  const world=first.worlds[0]
  assert.equal(world.music,first.revision+'/'+customId+'.mp3')
  await assert.rejects(readFile(join(dir,world.music)),{code:'ENOENT'})
  const edit=structuredClone(first)
  edit.scenes.tide.music=null
  const second=(await store.save('更换夜景',edit,new Map([[customId+'-night.webp',new Blob([webp])]]))).manifest
  await store.activate(second.revision,'builtin')
  assert.deepEqual(await readFile(join(dir,world.music)),soundtrack())
  assert.equal((await store.state()).current.worlds[0].images.day,world.images.day)
  await assert.rejects(readFile(join(dir,first.scenes.tide.music)),{code:'ENOENT'})
  await assert.rejects(readFile(join(dir,world.images.night)),{code:'ENOENT'})
  const third=(await store.save('不再展示',{...second,worlds:[]},new Map())).manifest
  await store.activate(third.revision,second.revision)
  assert.deepEqual((await store.state()).current.worlds,[])
  await store.activate(first.revision,third.revision)
  assert.equal((await store.state()).current.scenes.tide.music,first.scenes.tide.music)
  await store.activate('builtin',first.revision)
  assert.deepEqual((await store.state()).current,builtin())
  const corrupt=soundtrack()
  corrupt[103]=1
  await writeFile(join(privateDir,world.music),corrupt)
  await assert.rejects(store.activate(first.revision,'builtin'),{status:409})
  assert.equal((await store.state()).current.revision,'builtin')
})
test('custom worlds reject incomplete images, unrelated files, injected private paths and bad metadata',async t=>{
  const {store,data}=await fixture(t)
  const files=addWorld(data)
  const save=(candidate,uploads=files)=>store.save('拒绝',candidate,uploads)
  await assert.rejects(save(data,new Map([...files].slice(1))),/三张/)
  await assert.rejects(save(data,new Map([...files,['bad.mp3',new Blob([soundtrack()])]])),/未关联/)
  for (const change of [
    w=>w.id='../tide',w=>w.id='isles',w=>w.hotspot=[0,86],w=>w.description=['不完整'],
    w=>w.description[1]='<script>',w=>w.description[1]='x'.repeat(241),
    w=>w.images.night='v1234567890123-000000000000/'+customId+'-night.webp',
    w=>w.music='v1234567890123-000000000000/'+customId+'.mp3',
    w=>w.music='https://example.org/file.mp3',
  ]) {
    const bad=structuredClone(data)
    change(bad.worlds[0])
    await assert.rejects(save(bad),{status:400})
  }
  await assert.rejects(save({...data,worlds:[...data.worlds,...data.worlds]}),/重复/)
  assert.equal((await store.state()).history.length,1)
})
test('MP3 framing rejects arbitrary uploads, truncation, reserved rates and oversize files',()=>{
  const mp3=soundtrack()
  checkMusic(mp3)
  for (const invalid of [Buffer.from('<svg>'),webp,mp3.subarray(0,-1),Buffer.alloc(musicLimit+1),Buffer.from('ID3')]) {
    assert.throws(()=>checkMusic(invalid))
  }
  mp3[2]=0xfc
  assert.throws(()=>checkMusic(mp3))
})

test('version save, replacement, reuse, readback after restart, activation and rollback', async t => {
  const { dir, privateDir, data, store } = await fixture(t)
  const edit = structuredClone(data)
  edit.scenes.cabin.title[0] = '灯下'
  const files = new Map([['cabin-night.webp', new Blob([webp])]])
  const first = (await store.save('夜航', edit, files)).manifest
  const second = (await store.save('夏夜', first, new Map())).manifest
  const path = first.revision + '/cabin-night.webp'
  assert.equal(first.scenes.cabin.images.night, path)
  assert.equal(second.scenes.cabin.images.night, path)
  assert.equal(second.scenes.cabin.images.day, 'builtin/cabin-day.webp')
  assert.deepEqual(await readFile(join(privateDir, path)), webp)
  assert.deepEqual((await readdir(dir)).sort(), ['builtin', 'builtin.json'])
  assert.deepEqual((await store.state()).current, data)
  assert.deepEqual((await store.version('builtin')).manifest, data)
  assert.equal((await store.state()).history.length, 3)
  await store.activate(first.revision, 'builtin')
  assert.deepEqual(await readFile(join(dir, path)), webp)
  assert.deepEqual(await readdir(join(dir, first.revision)), ['cabin-night.webp'])
  const restarted = await themeStore(dir, privateDir)
  assert.deepEqual((await restarted.state()).current, first)
  await restarted.activate(second.revision, first.revision)
  await restarted.activate(first.revision, second.revision)
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'current.json'))), first)
  await restarted.activate('builtin', first.revision)
  assert.deepEqual((await restarted.state()).current, data)
  assert.deepEqual((await restarted.version(second.revision)).manifest, second)
})

test('failed save or missing resources cannot replace current or leave staging files', async t => {
  const { dir, data, store } = await fixture(t)
  const wrong = structuredClone(data)
  wrong.scenes.isles.images.day = 'foreign/isles-day.webp'
  await assert.rejects(store.save('改路径', wrong, new Map()), /上传/)
  await assert.rejects(store.save('坏图片', data, new Map([['tide-night.webp', new Blob(['bad'])]])), /WebP/)
  assert.deepEqual((await readdir(dir)).sort(), ['builtin', 'builtin.json'])
  const version = await store.save('水上', data, new Map())
  await unlink(join(dir, data.scenes.isles.images.day))
  await assert.rejects(store.activate(version.manifest.revision, 'builtin'), { code: 'ENOENT' })
  assert.equal((await store.state()).current.revision, 'builtin')
  assert.equal((await readdir(dir)).some(s => s.startsWith('.')), false)
})

test('concurrent publishers cannot both replace the same base revision', async t => {
  const { dir, privateDir, data, store } = await fixture(t)
  const revisions = await Promise.all(['一', '二'].map(name => store.save(name, data, new Map())))
  const publishers = await Promise.all(revisions.map(() => themeStore(dir, privateDir)))
  const results = await Promise.allSettled(revisions.map((item, i) => publishers[i].activate(item.manifest.revision, 'builtin')))
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.find(r => r.status === 'rejected').reason.status, 409)
  await assert.rejects(store.activate('builtin', 'builtin'), { status: 409 })
})

test('rejects an archive under a public alias before creating any nested folder', async t => {
  const { dir, privateDir } = await fixture(t)
  const alias = join(privateDir, 'static-link')
  await symlink(join(dir, '..'), alias, 'junction')
  await assert.rejects(themeStore(dir, join(alias, 'world-themes', 'temp', 'drafts')), /独立/)
  await assert.rejects(themeStore(dir, join(alias, 'other', 'drafts')), /独立/)
  assert.deepEqual((await readdir(dir)).sort(), ['builtin', 'builtin.json'])
  assert.deepEqual(await readdir(join(dir, '..')), ['world-themes'])
})

test('private drafts stay outside the static tree, even when a child reuses one of their images', async t => {
  const { dir, data, store } = await fixture(t)
  await assert.rejects(themeStore(dir, join(dir, 'drafts')), /独立/)
  await assert.rejects(themeStore(dir, join(dir, '..', 'drafts')), /独立/)
  const parent = (await store.save('不公开的草稿名', data, new Map([
    ['isles-day.webp', new Blob([webp])], ['isles-night.webp', new Blob([webp])],
  ]))).manifest
  const child = (await store.save('节日主题', parent, new Map([['isles-night.webp', new Blob([webp])]]))).manifest
  assert.deepEqual((await readdir(dir)).sort(), ['builtin', 'builtin.json'])
  assert.deepEqual(await store.asset(parent.scenes.isles.images.night), webp)
  await store.activate(child.revision, 'builtin')
  assert.deepEqual(await readdir(join(dir, parent.revision)), ['isles-day.webp'])
  assert.deepEqual(await readdir(join(dir, child.revision)), ['isles-night.webp'])
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'current.json'))), child)
  await store.activate(parent.revision, child.revision)
  assert.deepEqual((await readdir(join(dir, parent.revision))).sort(), ['isles-day.webp', 'isles-night.webp'])
  assert.deepEqual(await readFile(join(dir, child.scenes.isles.images.night)), webp)
})

test('rollback refuses collisions and modified private or reused images without changing live data', async t => {
  const { dir, privateDir, data, store } = await fixture(t)
  const draft = (await store.save('黎明', data, new Map([['courtyard-day.webp', new Blob([webp])]]))).manifest
  const path = draft.scenes.courtyard.images.day
  await store.activate(draft.revision, 'builtin')
  await store.activate('builtin', draft.revision)
  const altered = Buffer.from(webp)
  altered[30] ^= 1
  await writeFile(join(dir, path), altered)
  await assert.rejects(store.activate(draft.revision, 'builtin'), { status: 409 })
  assert.deepEqual(await readFile(join(dir, path)), altered)
  await writeFile(join(dir, path), webp)
  await writeFile(join(privateDir, path), altered)
  await assert.rejects(store.activate(draft.revision, 'builtin'), { status: 409 })
  await writeFile(join(privateDir, path), webp)
  await writeFile(join(dir, 'builtin/tide-sunset.webp'), altered)
  await assert.rejects(store.activate(draft.revision, 'builtin'), { status: 409 })
  assert.deepEqual(JSON.parse(await readFile(join(dir, 'current.json'))), data)
})

test('loopback server checks host, bearer, origin, media and multipart fields', async t => {
  const { dir, privateDir, data } = await fixture(t)
  const { server, url, token } = await start({ dir, privateDir, port: 0 })
  t.after(() => { server.closeAllConnections(); server.close() })
  assert.equal(server.address().address, '127.0.0.1')
  const headers = { Authorization: 'Bearer ' + token, Origin: url }
  const post = (path, body, extra = {}) => fetch(url + path, { method: 'POST', headers: { ...headers, ...extra }, body })
  const badHost = await new Promise((ok, fail) => {
    request(url + '/api/state', { headers: { ...headers, Host: 'external.example' } }, res => {
      res.resume()
      ok(res.statusCode)
    }).on('error', fail).end()
  })
  assert.equal(badHost, 403)
  assert.equal((await fetch(url + '/api/state')).status, 401)
  assert.equal((await fetch(url + '/api/state', { headers: { ...headers, Authorization: 'Bearer wrong' } })).status, 401)
  assert.equal((await post('/api/activate', '{}', { Origin: 'https://external.example' })).status, 403)
  assert.equal((await post('/api/activate', '{}', { Origin: '' })).status, 403)
  assert.equal((await fetch(url + '/api/assets/builtin/cabin-night.webp', { headers })).status, 200)
  assert.equal((await fetch(url + '/api/assets/builtin/theme.json', { headers })).status, 400)
  const form = new FormData()
  form.set('name', '初冬')
  form.set('manifest', JSON.stringify(data))
  form.set('tide-day.webp', new Blob([webp]), '../../ignored.webp')
  form.set('other', 'not allowed')
  assert.equal((await post('/api/save', form)).status, 400)
  form.delete('other')
  const result = await post('/api/save', form)
  assert.equal(result.status, 200)
  const { manifest } = await result.json()
  assert.equal(manifest.scenes.tide.images.day, manifest.revision + '/tide-day.webp')
  const body = JSON.stringify({ revision: manifest.revision, expected: 'builtin' })
  const json = { 'Content-Type': 'application/json' }
  assert.equal((await post('/api/activate', body, json)).status, 200)
  assert.equal((await post('/api/activate', body, json)).status, 409)
  assert.deepEqual((await (await fetch(url + '/api/state', { headers })).json()).current, manifest)
})

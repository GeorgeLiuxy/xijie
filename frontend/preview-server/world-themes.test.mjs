import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer, preview } from 'vite'
import { worldThemes } from './world-themes.ts'

for (const mode of ['dev', 'preview']) {
  test(mode + ' serves only public theme files, including atomic releases without reload', async t => {
    const root = await mkdtemp(join(tmpdir(), 'elynear-themes-'))
    t.after(() => rm(root, { recursive: true, force: true }))
    const base = mode === 'dev' ? '/app/' : '/'
    const web = mode === 'dev' ? join(root, 'public') : join(root, 'dist')
    const themes = join(web, 'world-themes')
    const revision = 'v1700000000000-b0123456789a'
    await mkdir(join(themes, 'builtin'), { recursive: true })
    await writeFile(join(mode === 'dev' ? root : web, 'index.html'), '<main>SPA</main>')
    await writeFile(join(themes, 'builtin.json'), '"builtin"')
    await writeFile(join(themes, 'builtin', 'courtyard-day.webp'), 'image')
    await writeFile(join(themes, 'builtin', 'theme.json'), 'private')
    const listen = { host: '127.0.0.1', port: 0 }
    const options = {
      root, base, configFile: false, plugins: [worldThemes()], server: listen, preview: listen,
      optimizeDeps: { noDiscovery: true }, logLevel: 'error',
    }
    const server = mode === 'dev' ? await createServer(options) : await preview(options)
    t.after(() => server.close())
    const reloads = []
    if (mode === 'dev') {
      const send = server.ws.send.bind(server.ws)
      server.ws.send = (...args) => {
        if (args[0]?.type === 'full-reload') reloads.push(args[0])
        return send(...args)
      }
      await server.listen()
    }
    const app = 'http://127.0.0.1:' + server.httpServer.address().port + base
    const get = (name, method = 'GET') => fetch(app + 'world-themes/' + name, { method, headers: { Accept: 'text/html' } })
    for (const name of ['current.json', 'builtin.json?x=1']) {
      const response = await get(name)
      assert.match(response.headers.get('content-type'), /^application\/json/)
      assert.equal(response.headers.get('cache-control'), 'no-store')
      assert.equal(await response.json(), 'builtin')
    }
    assert.equal(await (await get('builtin/courtyard-day.webp')).text(), 'image')
    assert.match(await (await fetch(app + 'other')).text(), /<main>SPA<\/main>/)
    assert.equal((await fetch(app + 'public/world-themes/builtin/theme.json')).status, 404)
    assert.equal((await get('current.json', 'POST')).status, 404)
    for (const name of ['', 'builtin/', 'builtin/theme.json', 'builtin/tide-night.webp', 'builtin/test-day.webp',
      'builtin/tide-day.png', revision + '/theme.json', '.current-token.tmp', 'builtin%2ftheme.json']) {
      assert.equal((await get(name)).status, 404, name)
    }
    await mkdir(join(themes, revision))
    await writeFile(join(themes,revision,'w-71a7fce03510-day.webp'),'art')
    await writeFile(join(themes,revision,'w-71a7fce03510.mp3'),'sound')
    assert.equal(await (await get(revision+'/w-71a7fce03510-day.webp')).text(),'art')
    assert.equal((await get(revision+'/w-71a7fce03510.mp3')).headers.get('content-type'),'audio/mpeg')
    assert.equal((await get('builtin/tide.mp3')).status,404)
    assert.equal((await get(revision+'/w-71a7fce03510.js')).status,404)
    await writeFile(join(themes, revision, 'tide-night.webp'), 'new image')
    await writeFile(join(themes, '.current-token.tmp'), JSON.stringify(revision))
    await rename(join(themes, '.current-token.tmp'), join(themes, 'current.json'))
    assert.equal(await (await get('current.json')).json(), revision)
    const head = await get(revision + '/tide-night.webp', 'HEAD')
    assert.equal(head.headers.get('content-type'), 'image/webp')
    assert.equal(await head.text(), '')
    assert.equal(await (await get(revision + '/tide-night.webp')).text(), 'new image')
    await rm(join(themes, 'current.json'))
    await rm(join(themes, 'builtin.json'))
    assert.equal((await get('current.json')).status, 404)
    if (mode === 'dev') {
      await delay(350)
      assert.deepEqual(reloads, [])
    }
  })
}

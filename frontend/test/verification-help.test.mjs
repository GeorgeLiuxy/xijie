import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'

async function reader(fetch) {
  const context = vm.createContext({ fetch, URL, encodeURIComponent })
  const compile = async (name, expose = '') => {
    const source = await readFile(new URL('../src/auth/' + name, import.meta.url), 'utf8')
    const result = ts.transpileModule(source + expose, {
      compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    })
    return new vm.SourceTextModule(result.outputText, {context})
  }
  const notice = await compile('currentPrivacyNotice.ts')
  const help = await compile('VerificationHelp.tsx', '\nexport {readHelp}')
  const react = new vm.SyntheticModule(['useEffect','useState'], () => {}, {context})
  await help.link(name => name === 'react' ? react : name === './currentPrivacyNotice' ? notice : assert.fail(name))
  await help.evaluate()
  return help.namespace.readHelp
}

test('rights contact comes from the unique current privacy notice through anonymous requests', async () => {
  const id = randomUUID(), locale = 'en', documentUrl = '/v1/policies/' + id + '/5?locale=' + locale
  const notice = {id, kind:'privacy_notice', version:5, documentUrl}
  let policies = [notice], response = new Response('Current notice', {headers:{'content-type':'text/plain; charset=utf-8'}})
  const calls = [], signal = new AbortController().signal
  const read = await reader(async (path, options) => {
    calls.push(path)
    assert.equal(options.method ?? 'GET', 'GET')
    assert.equal(options.credentials,'omit')
    assert.equal(options.mode,'same-origin')
    assert.equal(options.redirect,'error')
    assert.equal(options.referrerPolicy,'no-referrer')
    assert.equal(options.signal, signal)
    assert.equal(options.headers, undefined)
    if (path === '/v1/policies/current?locale=en') return Response.json({data:policies})
    assert.equal(path,documentUrl)
    return response.clone()
  })
  for (const [publicContact,href] of [
    ['rights+web@operator.sg','mailto:rights%2Bweb@operator.sg'],
    ['rights%0d%0a@operator.sg','mailto:rights%250d%250a@operator.sg'],
    ['https://operator.sg/rights','https://operator.sg/rights'],
  ]) {
    policies = [{...notice,publicContact}]
    assert.equal((await read(false,signal)).href,href)
  }
  for (const publicContact of ['http://operator.sg', 'https://name@operator.sg', 'javascript:alert(1)', 'https://127.0.0.1', 'https://service.local', 'ops@operator.sg?body=private', null]) {
    policies = [{...notice,publicContact}]
    await assert.rejects(read(false,signal))
  }
  for (const invalid of [[notice,notice],[],[{...notice,documentUrl:'https://operator.sg/redirect'}]]) {
    policies = invalid
    await assert.rejects(read(false,signal))
  }
  assert(calls.every(path => path === '/v1/policies/current?locale=en'))
  policies = [notice]
  assert.equal((await read(false, signal)).body, 'Current notice')
  assert.equal(calls.at(-1),documentUrl)
  response = new Response('<html>Sign in</html>', {headers:{'content-type':'text/html'}})
  await assert.rejects(read(false,signal))
})

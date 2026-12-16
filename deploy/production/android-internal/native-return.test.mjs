import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const source = async name => (await readFile(new URL(name, import.meta.url), 'utf8')).replaceAll('\r\n', '\n')
const html = await source('native-return.html')
const site = await source('Caddyfile.return')
const example = await source('../Caddyfile.example')
const script = html.match(/<script>([\s\S]+?)<\/script>/)[1]
const style = html.match(/<style>([\s\S]+?)<\/style>/)[1]
const endpoint = 'https://app.reunion.chat/native-auth/complete'
const id = 'f929bab2-0ca1-4a9c-b303-f571bab7cdcf'
const ticket = 'zZ_9-'.repeat(8) + '3pA'
const success = '?attemptId=' + id + '&ticket=' + ticket
const failed = '?attemptId=' + id + '&status=failed'

function render(url, agent = 'Mozilla/5.0 (Linux; Android 13)') {
  const location = new URL(url)
  const navigation = [], replacements = []
  const events = {}
  let now = 0
  const activation = { isActive: true }
  const button = { hidden: true, addEventListener(name, listener) { assert.equal(name, 'click'); this.click = listener } }
  const elements = { open: button, zh: { textContent: '初始' }, en: { textContent: 'Initial' } }
  location.assign = target => navigation.push(target)
  runInNewContext(script, {
    location,
    history: { replaceState(_, __, path) { replacements.push(path); location.href = new URL(path, location).href } },
    navigator: { userAgent: agent, userActivation: activation },
    document: { getElementById: name => elements[name] },
    window: { addEventListener(name, listener) { events[name] = listener } },
    Date: { now: () => now },
    setTimeout(listener, delay) { assert.equal(delay, 90000); events.timeout = listener },
  })
  return { navigation, replacements, elements, button, activation, events, advance: ms => { now += ms } }
}

test('both Android callbacks are host-scoped before SPA handling and separate from signing associations', () => {
  const optIn = '# import android-internal/Caddyfile.return <release>'
  assert.ok(example.includes(optIn) && example.indexOf(optIn) < example.indexOf('try_files {path} /index.html'))
  assert.doesNotMatch(example, /^\s*import .*android-internal/m)
  assert.match(example, /handle \/\.well-known\/assetlinks\.json \{\s*header Content-Type application\/json\s*file_server/)
  assert.match(site, /@internalAppReturn \{\s*host app\.reunion\.chat\s*path \/native-auth\/complete \/native-auth\/complete-internal\s*\}\s*handle @internalAppReturn \{/)
  assert.match(site, /@unsupportedReturnMethod not method GET HEAD\s*respond @unsupportedReturnMethod 405/)
  assert.match(site, /root \* \/srv\/elynear\/web\/\{args\[0\]\}\s*rewrite \* \/native-return\.html\?\s*file_server/)
  assert.doesNotMatch(site, /^\s*root \* \/srv\/elynear\/releases/m)
  for (const guard of ['log_skip', 'header Cache-Control "no-store"', 'header Referrer-Policy "no-referrer"',
    'header X-Content-Type-Options "nosniff"', "default-src 'none'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"])
    assert.ok(site.includes(guard), guard)
  assert.doesNotMatch(site + html, /assetlinks|\.well-known|app\.elysium\.xijie\.googletrial|trial\.reunion\.chat|unsafe-inline|unsafe-eval/)
})

test('the main site leaves the two Google SDK client examples commented and does not opt into a trial list', async () => {
  const env = await source('../social-login.env.example')
  const clients = [...env.matchAll(/^# OIDC_GOOGLE_(WEB|ANDROID)_CLIENT_ID=(\d+)-([\w-]+)\.apps\.googleusercontent\.com$/gm)]
  assert.deepEqual(clients.map(m => m[1]), ['WEB', 'ANDROID'])
  assert.equal(clients[0][2], clients[1][2])
  assert.notEqual(clients[0][3], clients[1][3])
  assert.doesNotMatch(env, /^\s*(?:OIDC_GOOGLE_(?:WEB|ANDROID)_CLIENT_IDS?|XIJIE_GOOGLE_TRIAL_ALLOWED_EMAILS)=/m)
})

test('hash-pinned static page requires no application bundle or external resources', () => {
  for (const [kind, contents] of [['script', script], ['style', style]]) {
    const digest = createHash('sha256').update(contents).digest('base64')
    assert.ok(site.includes(kind + "-src 'sha256-" + digest + "';"))
  }
  assert.doesNotMatch(html, /<script\s+src|<a\s|<form|<img|fetch\(|XMLHttpRequest|sendBeacon|innerHTML|localStorage|sessionStorage|document\.cookie/)
  assert.match(html, /<button [^>]*hidden>/)
})

test('each landing page scrubs the address and returns to its fixed APK only on a trusted tap', () => {
  for (const [suffix, target] of [['', 'app.elysium.xijie'], ['-internal', 'app.elysium.figma.dev']]) {
    for (const query of [success, failed]) {
      const { navigation, replacements, elements, button, activation } = render(endpoint + suffix + query)
      assert.deepEqual(replacements, ['/native-auth/complete' + suffix])
      assert.deepEqual(navigation, [])
      assert.equal(button.hidden, false)
      assert.equal(elements.en.textContent.includes('did not finish'), query === failed)
      assert.equal(elements.zh.textContent.includes('未完成'), query === failed)
      for (const value of [ticket, id]) assert.ok(!JSON.stringify(elements).includes(value))
      button.click({ isTrusted: false })
      activation.isActive = false
      button.click({ isTrusted: true })
      assert.deepEqual(navigation, [])
      activation.isActive = true
      button.click({ isTrusted: true })
      button.click({ isTrusted: true })
      assert.deepEqual(navigation, [
        'intent://app.reunion.chat/native-auth/complete' + query +
        '#Intent;scheme=https;package=' + target + ';S.browser_fallback_url=' + encodeURIComponent(endpoint + suffix) + ';end',
      ])
      assert.equal(button.hidden, true)
    }
    for (const extra of ['&package=app.elysium.xijie', '#Intent;package=other;end', '&target=internal']) {
      const view = render(endpoint + suffix + success + extra)
      assert.ok(view.button.hidden && !view.button.click)
    }
  }
})

test('the clean fallback, duplicate or foreign fields, altered proof and fragments never offer an action', () => {
  for (const query of ['', success + '&ticket=' + ticket, success + '&status=failed', success + '&package=other',
    success + '#', success + '#Intent;package=other;end', success.slice(0, -1), success + 'x',
    success.replace('ticket=', 'ticket=%23'), success.replace(id, id.replace('4a9c', '7a9c')),
    success.replace(id, id.toUpperCase()), '?ticket=' + ticket + '&attemptId=' + id, failed + '&status=failed',
    failed.replace('failed', 'ok'), failed + '&ticket=' + ticket, failed.replace(id, 'bad')]) {
    const view = render(endpoint + query)
    assert.deepEqual(view.replacements, ['/native-auth/complete'])
    assert.ok(view.button.hidden && !view.button.click)
    assert.deepEqual(view.navigation, [])
  }
})

test('the same document cannot forward credentials on another site, another path or a non-Android browser', () => {
  for (const url of [endpoint.replace('app.', 'trial.'), endpoint.replace('https:', 'http:'),
    endpoint.replace('chat/', 'chat:8443/'), endpoint.replace('app.', 'other@app.'), endpoint + '/', endpoint + 'x',
    endpoint + '-internal/', endpoint + '-internalX', endpoint + '-play', endpoint + '%2dinternal']) {
    const view = render(url + success)
    assert.ok(view.button.hidden && !view.button.click)
    assert.deepEqual(view.navigation, [])
  }
  const desktop = render(endpoint + success, 'Mozilla/5.0 (Windows)')
  assert.ok(desktop.button.hidden && !desktop.button.click)
  assert.deepEqual(desktop.replacements, ['/native-auth/complete'])
})

test('leaving the page, timeout and a delayed timer all invalidate the in-memory handoff', () => {
  for (const reason of ['pagehide', 'timeout', 'suspended']) {
    const view = render(endpoint + success)
    if (reason === 'suspended') view.advance(90000)
    else view.events[reason]()
    view.button.click({ isTrusted: true })
    assert.equal(view.button.hidden, true)
    assert.equal(view.elements.en.textContent, 'Initial')
    assert.deepEqual(view.navigation, [])
  }
})

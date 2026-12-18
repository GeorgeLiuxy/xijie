import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const page = await readFile(new URL('native-return.html',import.meta.url),'utf8')
const site = await readFile(new URL('Caddyfile.trial',import.meta.url),'utf8')
const script = page.match(/<script>([\s\S]+?)<\/script>/)[1]
const style = page.match(/<style>([\s\S]+?)<\/style>/)[1]
const endpoint = 'https://trial.reunion.chat/native-auth/complete'
const attempt = '34cb9b91-fbdc-4edd-a0d9-0523abc72ad0'
const proof = 'q'.repeat(43)
function render(uri, active=true) {
  const location = new URL(uri)
  const navigation = [], replacements = []
  location.assign = value => navigation.push(value)
  const button = {hidden:true,addEventListener(_,listener) { this.click=listener }}
  const elements = {open:button,zh:{},en:{}}
  runInNewContext(script,{location,history:{replaceState:(_,__,value)=>replacements.push(value)},
    navigator:{userActivation:{isActive:active}},document:{getElementById:id=>elements[id]}})
  return {navigation,replacements,button,elements}
}

test('static response allows only the exact inline code and styles; input never appears in the page',()=>{
  for (const text of [script,style])
    assert.ok(site.includes("'sha256-"+createHash('sha256').update(text).digest('base64')+"'"))
  assert.ok(site.includes('default-src \'none\'') && site.includes("frame-ancestors 'none'"))
  assert.ok(!page.includes(proof) && !/<(?:script|img)\s+src=|<a\s+href=/i.test(page))
})
test('valid success and failure open only the trial package on an active user click',()=>{
  for (const tail of ['ticket='+proof,'status=failed']) {
    const search='?attemptId='+attempt+'&'+tail
    const {navigation,replacements,button,elements}=render(endpoint+search)
    assert.deepEqual(replacements,['/native-auth/complete'])
    assert.equal(button.hidden,false)
    assert.deepEqual(navigation,[])
    assert.ok(!Object.values(elements).some(e=>e.textContent?.includes(proof)))
    assert.equal(elements.en.textContent.includes('did not finish'),tail==='status=failed')
    button.click({isTrusted:false})
    assert.deepEqual(navigation,[])
    button.click({isTrusted:true})
    assert.deepEqual(navigation,['intent://trial.reunion.chat/native-auth/complete'+search+
      '#Intent;scheme=https;package=app.elysium.xijie.googletrial;S.browser_fallback_url='+encodeURIComponent(endpoint)+';end'])
    const inactive=render(endpoint+search,false)
    inactive.button.click({isTrusted:true})
    assert.deepEqual(inactive.navigation,[])
  }
})
test('unrecognized callback, origin, path, fragment and repeated fields offer no launch',()=>{
  const q='?attemptId='+attempt+'&ticket='+proof
  for (const uri of [endpoint,endpoint+q+'&package=foreign',endpoint+q+'&ticket='+proof,endpoint+q+'&status=failed',
    endpoint+q+'#Intent;package=foreign;end',endpoint+q+'#', endpoint+q.replace('ticket=', 'ticket=%23'),
    endpoint+q.slice(0,-1),endpoint+'?attemptId=x&status=failed',endpoint+q.replace('ticket='+proof,'status=success'),
    endpoint.replace('trial.','app.')+q,endpoint.replace('https:','http:')+q,endpoint+'/'+q]) {
    const view=render(uri)
    assert.ok(view.button.hidden && !view.button.click)
    assert.deepEqual(view.navigation,[])
  }
})

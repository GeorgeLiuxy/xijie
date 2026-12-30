"""Local Playwright regression with the real staff server and an isolated Identity fixture."""
import json
from pathlib import Path
from subprocess import PIPE, Popen
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright

FIXTURE = """
import {randomBytes, randomUUID} from 'node:crypto'
import {openAdminStore} from './admin-store.mjs'
import {startAdmin} from './admin-server.mjs'

const file=process.argv[1], pass=randomUUID(), store=openAdminStore(file)
await store.bootstrap('manager',pass)
await store.provision('observer','viewer',pass)
store.close()

const make=(subjectType,status='open')=>({
  id:randomUUID(),subjectType,status,reason:'privacy',version:1,sourceVersion:1,
  createdAt:new Date().toISOString(),recoveryBlocked:false,appealOf:null
})
const post=make('post'), appeal={...make('comment'),appealOf:randomUUID()}
const missing=make('message'), held={...make('message'),recoveryBlocked:true}
const processing=make('contribution','reviewing')
const token=randomBytes(32).toString('hex')
let queue=[post,appeal,missing,processing], cursor=randomUUID(), original, checked=0
const fail=(status,code)=>Response.json({error:{code}},{status})
async function reportsFetch(path,init) {
  if(init.headers.Authorization!=='Bearer '+token)throw Error('Missing operator credential')
  const url=new URL(path)
  if(url.search){
    const page=url.searchParams.get('cursor'), state=url.searchParams.get('status')
    if(page && page!==cursor)throw Error('Unexpected cursor')
    const data=page?[held]:queue.filter(item=>item.status===state)
    return Response.json({data,meta:{nextCursor:!page&&state==='open'?cursor:null}})
  }
  const [id,action]=url.pathname.split('/').slice(-2)
  const r=queue.find(item=>item.id===id)
  if(!r || r===missing && action==='evidence')return fail(404,'SOURCE_UNAVAILABLE')
  if(action==='evidence')return Response.json({data:{
    reportId:id,version:r.version,reason:r.reason,note:'复核说明',text:'<script>private</script>',
    sourceVersion:r===processing?++checked:1,sourceHash:'a'.repeat(64)
  }})
  if(action!=='resolve'||init.method!=='POST'||init.headers['If-Match']!=='"v1"')throw Error('Bad decision request')
  const key=init.headers['Idempotency-Key']
  const {decision,publicResolution,reasonCode}=JSON.parse(init.body)
  if(r===appeal)return fail(412,'SOURCE_CHANGED')
  if(r===post){
    if(!original){ original={key,body:init.body}; throw Error('No acknowledgement') }
    if(!key||key!==original.key||init.body!==original.body)throw Error('Retry changed the decision')
  }
  if(r===missing && (decision!=='dismiss'||reasonCode!=='insufficient_evidence'))throw Error('Invalid dismissal')
  Object.assign(r,{status:'resolved',decision,version:3,resolution:publicResolution})
  return Response.json({data:r})
}
const server=await startAdmin({file,reportsToken:token,reportsFetch,query:async()=>({rows:[]})})
console.log(JSON.stringify({url:server.url,pass}))
process.stdin.resume()
process.stdin.on('end',async()=>{await server.close()})
"""


def run(browser, url, password):
    errors = []
    actions = []

    def client(name):
        page = browser.new_page(viewport={'width': 1440, 'height': 960})
        page.set_default_timeout(6000)
        page.on('pageerror', lambda error: errors.append(str(error)))
        page.goto(url)
        page.fill('#username', name)
        page.fill('#password', password)
        page.click('#connect')
        expect(page.locator('#tabUsers')).to_be_visible()
        return page

    viewer = client('observer')
    expect(viewer.locator('#tabReports')).to_be_hidden()
    viewer.goto(url + '/reports')
    expect(viewer.locator('#tabUsers')).to_be_visible()
    p = client('manager')
    p.on('request', lambda r: actions.append(r.post_data_json)
         if r.url.endswith('/admin/content-reports') else None)
    p.click('#tabReports')
    item = p.locator
    expect(item('#reveal')).to_be_visible()
    p.click('#queue button:nth-child(2)')
    expect(item('#appeal')).to_contain_text('复核')
    assert actions == [{'action': 'list', 'status': 'open'}]
    p.click('#next')
    expect(item('#progress')).to_contain_text('核验')
    expect(item('#reveal')).to_be_hidden()
    p.click('#prev')
    p.click('#reveal')
    expect(item('#source')).to_have_text('<script>private</script>')
    expect(item('#source script')).to_have_count(0)
    p.click('#conceal')
    expect(item('#source')).to_be_empty()
    p.click('#reveal')
    p.select_option('#action', 'restrict_visibility')
    p.select_option('#reason', 'privacy')
    expect(item('#impact')).to_contain_text('动态 · 隐私问题')
    expect(item('#impact')).to_contain_text('本页无法撤回')
    expect(item('#impact')).to_contain_text('不能就本举报申请复核')
    expect(item('#impact')).not_to_contain_text('private')
    p.fill('#reply', '已对这条动态作出处理。')
    for width in [1440, 1161, 1100, 900, 768, 651, 560, 390, 320]:
        p.set_viewport_size({'width': width, 'height': 900})
        expect(p.locator('#opsNavDrawer #panels')).to_have_count(int(width <= 960))
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'), width
        assert p.evaluate("""[...document.querySelectorAll('header,.bar,#panels,main')]
          .every(el=>el.scrollWidth<=el.clientWidth+1)"""), width
    p.click('#submit')
    expect(item('#consequence')).to_contain_text('关联评论')
    assert item('#impact').text_content() == item('#consequence').text_content()
    expect(item('#consequence')).to_be_in_viewport(ratio=1)
    p.click('#cancel')
    expect(item('#consequence')).to_be_empty()
    expect(item('#reply')).to_have_value('已对这条动态作出处理。')
    expect(item('#action')).to_have_value('restrict_visibility')
    expect(item('#reason')).to_have_value('privacy')
    assert not any(a['action'] == 'resolve' for a in actions)
    p.click('#submit')
    p.click('#approve')
    expect(item('#retry')).to_be_visible()
    expect(item('#source')).to_be_empty()
    p.click('#retry')
    expect(item('#notice')).to_contain_text('已完成')
    writes = [a for a in actions if a['action'] == 'resolve']
    assert len(writes) == 2 and writes[0] == writes[1]
    assert writes[0]['reviewProof'] and writes[0]['reviewedSourceVersion'] == 1
    assert p.evaluate('localStorage.length===0 && sessionStorage.length===0')
    p.click('[data-status=resolved]')
    expect(item('#result')).to_have_text('已对这条动态作出处理。')
    expect(item('#reveal')).to_be_hidden()

    p.click('[data-status=reviewing]')
    p.click('#reveal')
    expect(item('#source')).to_be_visible()
    expect(item('#decision')).to_be_hidden()
    p.click('#conceal')
    p.click('#reveal')
    expect(item('#action')).to_have_value('restrict_visibility')
    expect(item('#action')).to_be_disabled()
    p.click('[data-status=open]')
    p.click('#queue button:nth-child(2)')
    p.click('#reveal')
    expect(item('#reason')).to_have_value('insufficient_evidence')
    p.fill('#reply', '现有材料不足以判断。')
    expect(item('#impact')).to_contain_text('不改变可见范围')
    p.click('#submit')
    expect(item('#consequence')).to_contain_text('可申请一次复核')
    expect(item('#consequence')).not_to_contain_text('无法撤回')
    p.click('#approve')
    expect(item('#notice')).to_contain_text('已完成')
    expect(item('#appeal')).to_contain_text('复核')
    p.click('#reveal')
    p.select_option('#action', 'restrict_visibility')
    p.select_option('#reason', 'privacy')
    p.fill('#reply', '已处理。')
    p.click('#submit')
    expect(item('#consequence')).to_contain_text('AI 回复')
    expect(item('#consequence')).to_contain_text('不能再次申请复核')
    p.click('#approve')
    expect(item('#detailNotice')).to_contain_text('刷新')
    expect(item('#source')).to_be_empty()
    p.click('#reveal')
    expect(item('#reply')).to_have_value('已处理。')
    assert not errors, errors
    print('PASS staff sessions, queue, appeal, privacy, retry, decision conflict, missing source and 9 widths.')


if __name__ == '__main__':
    with TemporaryDirectory() as root, sync_playwright() as pw:
        node = Popen(['node', '--input-type=module', '-e', FIXTURE, str(Path(root, 'staff.sqlite'))],
                     cwd=Path(__file__).resolve().parent, stdin=PIPE, stdout=PIPE)
        try:
            info = json.loads(node.stdout.readline())
            browser = pw.chromium.launch()
            try:
                run(browser, info['url'].rstrip('/'), info['pass'])
            finally:
                browser.close()
        finally:
            node.stdin.close()
            node.wait(timeout=10)

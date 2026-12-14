"""Exercise staff authentication, audit and review UI with only synthetic Media data."""
import json
from pathlib import Path
from subprocess import PIPE, Popen
from tempfile import TemporaryDirectory
from playwright.sync_api import expect, sync_playwright

FIXTURE = """
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { openAdminStore } from './admin-store.mjs'
import { startAdmin } from './admin-server.mjs'
const file=process.argv[1], pass=randomUUID(), store=openAdminStore(file)
await store.bootstrap('manager',pass)
await store.provision('observer','viewer',pass)
store.close()

const bytes=Buffer.from('UklGRiQAAABXRUJQVlA4TBcAAAAvY8APAAfQqt71v/8BICH8v69E9D/1AQA=','base64')
const token=randomBytes(32).toString('hex'), cursor=randomUUID()
const make=(purpose,state='pending')=>({
  id:randomUUID(),purpose,version:1,createdAt:new Date().toISOString(),state,
  recoveryBlocked:false,reasonCode:null,governanceEligible:false,
  image:{mimeType:'image/webp',width:100,height:64,byteSize:bytes.length}
})
const post=make('post_attachment'), gift=make('gift_delivery_photo'), chat=make('conversation_attachment')
const revoked=make('person_photo','invalidated'), stale=make('person_photo')
const queue=[post,gift,revoked,stale]
let original
async function imageReviewsFetch(path,init) {
  if(init.headers.Authorization!=='Bearer '+token)throw Error('Missing operator credential')
  const url=new URL(path)
  if(url.search){
    const page=url.searchParams.get('cursor'), state=url.searchParams.get('state')
    if(page&&page!==cursor)throw Error('Cursor')
    const data=page?[chat]:queue.filter(r=>r.state===state)
    return Response.json({data,meta:{nextCursor:!page&&state==='pending'?cursor:null}})
  }
  const [id,action]=url.pathname.split('/').slice(-2)
  const row=queue.find(item=>item.id===id)
  if(!row)throw Error('Unknown id')
  if(action==='content')return new Response(bytes,{headers:{
    'content-type':'image/webp','content-length':String(bytes.length),
    'x-content-sha256':createHash('sha256').update(bytes).digest('hex'),'x-review-version':String(row.version)
  }})
  const key=init.headers['Idempotency-Key'], body=JSON.parse(init.body)
  if(init.method!=='POST'||init.headers['If-Match']!=='"v'+row.version+'"'||!key)throw Error('Invalid write')
  if(row===stale)return Response.json({error:{code:'VERSION_CONFLICT'}},{status:412})
  if(row===post && action==='decisions'){
    if(!original){ original={key,body:init.body}; throw Error('Lost acknowledgement') }
    if(key!==original.key||init.body!==original.body)throw Error('Retry changed decision')
  }
  row.version++
  if(action==='restrictions'){
    row.state='invalidated'
    row.restrictionReasonCode=body.reasonCode
  }else{
    row.state=body.decision==='approve'?'approved':'rejected'
    row.reasonCode=body.reasonCode
  }
  row.governanceEligible=['invalidated','rejected'].includes(row.state)
  return Response.json({data:row})
}
const server=await startAdmin({file,imageReviewsToken:token,imageReviewsFetch,query:async()=>({rows:[]})})
console.log(JSON.stringify({url:server.url,pass}))
process.stdin.resume()
process.stdin.on('end',async()=>{await server.close()})
"""


def run(browser, url, password):
    errors, actions = [], []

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

    check_access = """async withCsrf=>{
      const headers={'content-type':'application/json'}
      if (withCsrf) headers['x-csrf-token']=(await (await fetch('/admin/session')).json()).csrf
      return (await fetch('/admin/image-reviews',{method:'POST',headers,
        body: JSON.stringify({action:'list',state:'pending'})})).status
    }"""
    viewer = client('observer')
    assert viewer.evaluate(check_access, True) == 403
    viewer.goto(url + '/image-reviews')
    expect(viewer.locator('#tabUsers')).to_be_visible()
    viewer.close()
    p = client('manager')
    assert p.evaluate(check_access, False) == 403
    p.on('request', lambda req: actions.append(req.post_data_json)
         if req.url.endswith('/admin/image-reviews') else None)
    p.evaluate('window.reviewShell = document.getElementById("panels")')
    p.click('#tabReports')
    p.get_by_role('navigation', name='内容审核分类').get_by_role('link', name='图片审核').click()
    item = p.locator
    expect(item('#reveal')).to_be_visible()
    expect(item('#decision')).to_be_hidden()
    expect(item('#panels [aria-current=page]')).to_have_count(1)
    expect(item('#tabImages')).to_have_attribute('aria-current', 'page')
    assert p.evaluate('window.reviewShell === document.getElementById("panels")')
    p.click('#queue button:nth-child(2)')
    expect(item('#subject')).to_have_text('礼物留影')
    assert actions == [{'action': 'list', 'state': 'pending'}]
    p.click('#next')
    expect(item('#subject')).to_have_text('聊天图片')
    p.click('#prev')
    expect(item('#subject')).to_have_text('动态配图')
    with p.expect_response('**/admin/image-reviews') as transfer:
        p.click('#reveal')
    assert transfer.value.headers['cache-control'] == 'no-store'
    assert transfer.value.headers['content-type'] == 'image/webp'
    expect(item('#photo')).to_be_visible()
    blob = item('#photo').get_attribute('src')
    assert blob.startswith('blob:')
    p.click('#conceal')
    assert item('#photo').get_attribute('src') is None
    assert p.evaluate('(src)=>fetch(src).then(()=>false,()=>true)', blob)
    p.click('#reveal')
    expect(item('#photo')).to_be_visible()
    departing_blob = item('#photo').get_attribute('src')
    p.click('#tabOrders')
    expect(item('#recordId')).to_be_visible()
    expect(item('#photo')).to_have_count(0)
    assert p.evaluate('(src)=>fetch(src).then(()=>false,()=>true)',departing_blob)
    p.go_back()
    expect(item('#reveal')).to_be_visible()
    expect(item('#photo')).to_be_hidden()
    assert item('#photo').get_attribute('src') is None
    assert p.evaluate('window.reviewShell === document.getElementById("panels")')
    p.click('#queue button:nth-child(2)')
    expect(item('#decision')).to_be_hidden()
    assert item('#photo').get_attribute('src') is None
    p.click('#queue button:nth-child(1)')
    p.click('#reveal')
    p.select_option('#action', 'approve')
    expect(item('#reason')).to_have_value('reviewed_safe')
    for width in [1440, 1161, 1100, 900, 768, 651, 560, 390, 320]:
        p.set_viewport_size({'width': width, 'height': 900})
        expect(p.locator('#opsNavDrawer #panels')).to_have_count(int(width <= 960))
        assert p.evaluate('document.documentElement.scrollWidth<=innerWidth'), width
        assert p.evaluate("""[...document.querySelectorAll('header,.bar,#panels,main,#inbox,#desk,#filters')]
          .every(el=>el.scrollWidth<=el.clientWidth+1)"""), width
    p.click('#submit')
    expect(item('#consequence')).to_contain_text('再次核验')
    p.click('#cancel')
    assert not any(a['action'] == 'decide' for a in actions)
    p.click('#submit')
    p.click('#approve')
    expect(item('#retry')).to_be_visible()
    assert item('#photo').get_attribute('src') is None
    p.click('#retry')
    expect(item('#notice')).to_contain_text('已通过图片审核')
    writes = [a for a in actions if a['action'] == 'decide']
    assert len(writes) == 2 and writes[0] == writes[1]
    assert p.evaluate('localStorage.length===0 && sessionStorage.length===0')
    p.click('button[data-state=approved]')
    p.click('#reveal')
    expect(item('#action')).to_have_value('restrict')
    expect(item('#action')).to_be_disabled()
    p.select_option('#reason', 'privacy_violation')
    p.click('#submit')
    p.click('#approve')
    expect(item('#notice')).to_contain_text('下架')
    p.click('button[data-state=invalidated]')
    expect(item('#result')).to_contain_text('侵犯隐私')
    expect(item('#reveal')).to_be_hidden()
    expect(item('#govern')).to_have_attribute('href', '/governance#image/' + writes[0]['id'])
    p.click('#queue button:nth-child(2)')
    expect(item('#govern')).to_be_hidden()
    assert item('#govern').get_attribute('href') is None
    p.click('button[data-state=pending]')
    p.click('#reveal')
    p.select_option('#action', 'reject')
    p.select_option('#reason', 'fraud_spam')
    p.click('#submit')
    p.click('#approve')
    expect(item('#notice')).to_contain_text('已拒绝')
    p.click('button[data-state=rejected]')
    expect(item('#result')).to_contain_text('欺诈')
    expect(item('#govern')).to_be_visible()
    p.click('button[data-state=pending]')
    p.click('#reveal')
    p.select_option('#action', 'approve')
    p.click('#submit')
    p.click('#approve')
    expect(item('#detailNotice')).to_contain_text('刷新')
    assert item('#photo').get_attribute('src') is None
    rows = p.evaluate("fetch('/admin/audit').then(r=>r.json()).then(x=>x.rows)")
    results = {(r['action'], r['result']) for r in rows}
    assert {('image_list', 'denied'), ('image_evidence', 'success'), ('image_decide', 'unknown'),
            ('image_decide', 'success'), ('image_decide', 'failed'), ('image_restrict', 'success')} <= results
    assert writes[0]['id'] not in json.dumps(rows) and writes[0]['reviewProof'] not in json.dumps(rows)
    assert not errors, errors
    print('PASS staff review, image privacy, retry, approval, rejection, restriction, conflict, attribution and 9 widths.')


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

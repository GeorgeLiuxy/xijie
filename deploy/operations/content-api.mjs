import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { body } from './client-api.mjs'
import { check, OperationError } from './errors.mjs'

const themeRead=/^(?:state|version\/(?:builtin|v\d{13}-[a-f0-9]{12})|assets\/(?:builtin|v\d{13}-[a-f0-9]{12})\/(?:courtyard|cabin|tide|isles|w-[a-f0-9]{12})(?:-(?:day|sunset|night)\.webp|\.mp3))$/
const changers=/^\/admin\/(save|publish|stop|rollback)$/
const uploadLimit=240*1024*1024+131072

// Only expose the existing publisher's fixed operations. The bearer credential
// belongs to this host and is never sent to the browser or the APP listener.
export function contentApi({staff,operations,themePort=8787,themeToken}) {
  let uploading=false
  return async function handle(req,res,token,send) {
    const {method,url}=req
    const analytics=method==='GET' && /^\/admin\/analytics\?days=(7|30)$/.exec(url)
    const change=method==='POST' && changers.exec(url)
    const state=method==='GET' && url==='/admin/state'
    if(analytics || change || state) {
      const action=analytics?'analytics':change?'recommend_'+change[1]:'recommend_view'
      const payload=change?await body(req):null
      const finish=staff.contentAccess(token,action)
      let value
      try {
        check(operations,'运营数据暂不可用',503)
        value=analytics?operations.report(Number(analytics[1])):change?operations.change(change[1],payload):operations.state()
      } catch(error) { finish('failed'); throw error }
      finish('success')
      send(value)
      return true
    }
    if(!url.startsWith('/admin/themes/'))return false
    const path=url.slice('/admin/themes/'.length)
    const read=method==='GET' && themeRead.test(path)
    const save=method==='POST' && path==='save'
    const activate=method==='POST' && path==='activate'
    check(read||save||activate,'未找到该请求',404)
    const finish=staff.contentAccess(token,save?'theme_save':activate?'theme_activate':'theme_view')
    let started=false, recorded=false, locked=false
    try {
      check(typeof themeToken==='string' && /^[!-~]{32,256}$/.test(themeToken),'彼岸服务暂不可用',503)
      const base='http://127.0.0.1:'+themePort
      const headers={Authorization:'Bearer '+themeToken,Origin:base}
      let data
      if(save) {
        check(!uploading,'已有上传任务，请稍后重试',429)
        const type=req.headers['content-type']||''
        check(/^multipart\/form-data;\s*boundary=/i.test(type),'请使用表单上传',415)
        const size=Number(req.headers['content-length'])
        check(Number.isSafeInteger(size) && size>0 && size<=uploadLimit,'请检查素材总大小',413)
        uploading=locked=true
        headers['content-length']=String(size)
        headers['content-type']=type
        // Hold back the final chunk so revocation during an upload prevents a save.
        data=Readable.from((async function*(){
          let last
          for await(const chunk of req) { if(last) yield last; last=chunk }
          staff.session(token)
          if(last)yield last
        })())
      } else if(activate) {
        const payload=await body(req)
        check(payload && Object.keys(payload).length===2 && typeof payload.revision==='string' &&
          typeof payload.expected==='string','请检查发布版本')
        data=JSON.stringify(payload)
        headers['content-type']='application/json'
        staff.session(token)
      }
      started=true
      const upstream=await fetch(base+'/api/'+path,{method,headers,body:data,duplex:'half',redirect:'error',
        signal:AbortSignal.timeout(save?175000:30000)})
      if(!upstream.ok) {
        const error=await upstream.json().catch(()=>null)
        if([400,404,409,413,415,422].includes(upstream.status) && typeof error?.error==='string') {
          throw new OperationError(error.error,upstream.status)
        }
        throw new OperationError('请刷新核对彼岸版本后重试',503)
      }
      finish('success')
      recorded=true
      staff.session(token)
      if(path.startsWith('assets/')) {
        res.writeHead(200,{'Content-Type':path.endsWith('.mp3')?'audio/mpeg':'image/webp'})
        await pipeline(Readable.fromWeb(upstream.body),res)
      } else send(await upstream.json())
      return true
    } catch(error) {
      if(!recorded)finish(started && !read && (!(error instanceof OperationError) || error.status>=500)?'unknown':'failed')
      if(res.headersSent) {res.destroy();return true}
      if(error instanceof OperationError)throw error
      throw new OperationError('未能确认结果，请刷新核对彼岸版本',503)
    } finally { if(locked) uploading=false }
  }
}

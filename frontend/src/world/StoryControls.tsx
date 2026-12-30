import {useEffect,useRef,useState} from 'react'
import {foregroundReads,readNotBefore,transientRead} from '../mobile/connectivity'
import type {HistoryState} from '../serviceConversations'
import {useStoryTitleDraft} from '../sessionDrafts'
import {EncounterControls} from './encounter-review'
import {isZh,useI18n} from '../i18n'
import {AiTextPermission,TextStoragePermission,WorldActionPermission,StoryBranchesPermission,OfflineLifePermission} from '../auth/AiTextPermission'
import {useFeatureRequest} from '../auth/FeatureConsent'
import {storyClient,StoryError,type StoryBranch,type StoryContext,type OfflineLife,type StoryEvent} from '../serviceStoryControls'

type StoryStatus = 'loading' | 'ready' | 'permission' | 'restricted' | 'disabled' | 'unavailable' | 'limited' | 'network' | 'reauth'

function storyStatus(error:unknown): StoryStatus {
  if (!(error instanceof StoryError)) return 'network'
  if (error.status === 401) return 'reauth'
  if (error.status === 403) return error.code === 'STORAGE_PERMISSION_REQUIRED' ? 'permission' : 'restricted'
  if (error.status === 429) return 'limited'
  if (error.status === 404 || error.status === 501 || error.code === 'MODEL_EXECUTION_UNAVAILABLE') return 'disabled'
  return transientRead(error.status) && error.code !== 'INVALID_RESPONSE' ? 'network' : 'unavailable'
}

export function StoryControls({context,name,onOpen}:{context:StoryContext;name:string;onOpen:(branch?:StoryBranch)=>void}){
 const {lang}=useI18n(),zh=isZh(lang)
 const [branches,setBranches]=useState<StoryBranch[]>([])
 const [offline,setOffline]=useState<OfflineLife>()
 const [busy,setBusy]=useState(false)
 const writing=useRef(false)
 const [notice,setNotice]=useState('')
 const [revision,setRevision]=useState(0)
 const [status,setStatus]=useState<StoryStatus>('loading')
 type Panel = 'branches' | 'away' | 'encounters' | 'settings'
 const [panel,setPanel] = useState<Panel | null>('branches')
 const permissionsOpen = panel === 'settings'
 const toggle = (which: Panel) => (event: React.MouseEvent<HTMLElement>) => {
   event.preventDefault()
   setPanel(previous => previous === which ? null : which)
 }
 const heading = 'min-h-12 cursor-pointer py-2 font-serif text-[18px] leading-snug text-ink [overflow-wrap:anywhere]'
 const section = 'rounded-2xl bg-paper px-4 py-2 text-ink'
 const draft=useStoryTitleDraft(context.personId)
 const title=draft.value??''
 const setTitle=(value:string)=>draft.change(value||undefined)
 const client=useRef<ReturnType<typeof storyClient>|undefined>(undefined),life=useRef<AbortController|undefined>(undefined)
 const version=useRef(0)
 useEffect(()=>{
  const controller=new AbortController()
  life.current=controller
  const api=storyClient(context,controller.signal)
  client.current=api
  writing.current=false
  setBusy(false)
  setStatus('loading')
  setBranches([])
  setOffline(undefined)
  if(typeof api.pending?.body.name==='string')setTitle(api.pending.body.name)
  const reads=foregroundReads(async signal=>{
   if(writing.current)return 'done'
   const turn=++version.current
   const current=()=>!signal.aborted&&!controller.signal.aborted&&turn===version.current
   const reader=storyClient(context,signal)
   try {
    const [items,settings]=await Promise.all([reader.branches(), reader.offline()])
    if(!current())return 'stop'
    setBranches(items)
    setOffline(settings)
    setStatus('ready')
    return 'done'
   } catch(error) {
    if(!current())return 'done'
    const issue=storyStatus(error)
    setBranches([])
    setOffline(undefined)
    setStatus(issue)
    if(issue!=='network'&&issue!=='limited')return 'stop'
    return {retryAt:error instanceof StoryError && error.response ? readNotBefore(error.response) : 0}
   }
  },{offline:true})
  const changed=()=>{
   ++version.current
   if(writing.current)return
   setStatus('loading')
   reads.invalidate()
  }
  window.addEventListener('xijie:consents-changed',changed)
  return()=>{
   window.removeEventListener('xijie:consents-changed',changed)
   reads.stop()
   controller.abort()
  }
 },[context.accountId,context.sessionId,context.personId,revision])
 useEffect(()=>{setNotice('');setPanel('branches')},[context.accountId,context.sessionId,context.personId])
 const requestFeature=useFeatureRequest(context.personId)
 async function act(run:(api:ReturnType<typeof storyClient>)=>Promise<void>,branch=false){
  if(busy||writing.current||status!=='ready'||!client.current)return
  writing.current=true
  ++version.current
  const current=life.current;setBusy(true);setNotice('')
  const api=client.current
  try{
   // A pause and a receipt retry must remain possible after a withdrawal.
   if(!api.pending&&(branch||offline?.enabled===false)){
    if(!await requestFeature(branch?'storyBranch':'offlineLife'))return
    if(current?.signal.aborted||client.current!==api||api.pending)return
   }
   await run(api)
  }catch(error){
   if(current?.signal.aborted)return
   if(error instanceof StoryError&&error.status===412){setRevision(v=>v+1);setNotice(zh?'设置刚刚有变化，正在更新。请查看后再试一次。':'The settings changed. They are being refreshed; review them and try again.')}
   else if(error instanceof StoryError&&['STORAGE_PERMISSION_REQUIRED','AI_PERMISSION_REQUIRED','STORY_BRANCH_PERMISSION_REQUIRED','OFFLINE_LIFE_PERMISSION_REQUIRED','WORLD_ACTION_PERMISSION_REQUIRED'].includes(error.code))setNotice(zh?'授权刚有变化，填写的内容已保留。请再试一次。':'Permissions changed. Your entries are kept. Please try again.')
   else if(error instanceof StoryError&&error.code==='MODEL_EXECUTION_UNAVAILABLE'&&branch)setNotice(zh?'暂时无法另开故事线，名称已保留。已有的故事线仍可回看。':'New storylines are unavailable. Your title is still here. You can read existing storylines.')
   else if(error instanceof StoryError&&error.code==='MODEL_EXECUTION_UNAVAILABLE')setNotice(zh?'独立生活暂时无法开启，原来的设置没有改变。请稍后再试。':'Daily life is unavailable right now. Your settings are unchanged. Please try again later.')
   else if(error instanceof StoryError&&error.status===400)setNotice(zh?'请检查故事线名称和所选设置，再试一次。':'Check the storyline name and selected settings, then try again.')
   else setNotice(zh?'这次操作还没收到结果，填写内容已保留。请再试一次。':'The result has not arrived yet. Your entries are kept; try again.')
  }finally{if(!current?.signal.aborted){writing.current=false;setBusy(false)}}
 }
 const pending=client.current?.pending,pendingBranch=typeof pending?.body.name==='string'
 const openBranch=(api:ReturnType<typeof storyClient>,value:string)=>{const current=life.current;return api.create(value).then(branch=>{if(current?.signal.aborted||life.current!==current)return;setBranches(previous=>[...previous.filter(v=>v.id!==branch.id),branch]);setTitle('');onOpen(branch)})}
 const saveOffline=async(api:ReturnType<typeof storyClient>,enabled:boolean)=>{if(!offline)return;const current=life.current,value=await api.setOffline(enabled,offline.version,offline.timeZone??Intl.DateTimeFormat().resolvedOptions().timeZone);if(!current?.signal.aborted&&life.current===current)setOffline(value)}
 const continuePending=()=>void act(async api=>{const old=api.pending;if(!old)return;if(typeof old.body.name==='string')await openBranch(api,old.body.name);else await saveOffline(api,old.body.enabled===true)},pendingBranch)
 const issue=status==='permission'?zh?'查看故事线和离线生活前，需要确认人物和对话的文字保存范围。':'Review text storage for characters and conversations to see storylines and life while you’re away.'
  :status==='restricted'?zh?'这个账号暂时无法访问故事设置。':'Story settings are unavailable for this account.'
  :status==='disabled'?zh?'故事设置暂未开放。':'Story settings aren’t available yet.'
  :status==='reauth'?zh?'正在核实登录状态。':'Checking your sign-in.'
  :status==='limited'?zh?'服务繁忙，稍后自动更新。':'The service is busy. We’ll check again shortly.'
  :status==='network'?zh?'暂时连不上。恢复后将自动更新设置。':'Settings will update when the connection returns.'
  :status==='loading'?zh?'正在读取故事线和离线生活设置…':'Checking your storylines and life while away…'
  :zh?'暂时无法核实你的设置。':'We couldn’t verify your settings.'
 const primary='min-h-12 w-full rounded-full bg-ink px-4 py-2 text-sm font-medium text-paper disabled:bg-cloud disabled:text-ink-soft'
 const secondary='min-h-12 w-full rounded-full bg-paper px-4 py-2 text-sm font-medium text-ink ring-1 ring-line disabled:text-ink-soft'
 const permission={sessionId:context.sessionId,onUnauthorized:context.onUnauthorized,onChanged:()=>setRevision(v=>v+1)}
 return <div className="story-controls space-y-3">
  {status!=='ready'?<div className="rounded-2xl bg-cloud p-4 text-sm leading-relaxed text-ink">
    <p role="status">{issue}</p>
    {title&&<p>{zh?'已保留本次编辑的名称。':'Your title is kept for this session.'}</p>}
    {status==='permission'&&<button type="button" className={primary+' mt-3'} onClick={()=>void requestFeature('storyAccess','review')}>{zh?'查看文字保存说明':'Review text storage'}</button>}
    {status==='unavailable'&&<button type="button" className={secondary+' mt-3'} onClick={()=>setRevision(v=>v+1)}>{zh?'重新读取':'Check again'}</button>}
  </div>:<>
  {pending&&<div className="space-y-2 rounded-xl bg-cloud p-3 text-sm text-ink"><p>{zh?'上次操作的结果还没确认，可以继续查看。不会重复创建或更改。':'The previous result is not yet confirmed. Continue checking it without creating or changing it twice.'}</p><button className={primary} disabled={busy||!pendingBranch&&!offline} onClick={continuePending}>{pendingBranch?(zh?'继续创建这条故事线':'Continue creating this storyline'):pending.body.enabled?(zh?'继续开启离线生活':'Continue enabling life while away'):(zh?'继续暂停离线生活':'Continue pausing life while away')}</button></div>}
  <details className={section} open={panel==='branches'}>
   <summary className={heading} onClick={toggle('branches')}>{name}{zh?'的故事线':"’s storylines"}</summary>
   <section className="space-y-3 pb-2"><p className="text-sm text-ink-soft">{zh?'从此刻另开一条线，保留之前共同的经历和此刻的场景。往后各自继续，结局不会合并。':'Start a separate line from now, keeping the shared past and this scene. Later experiences and endings stay separate.'}</p>
   <button className={secondary} disabled={busy} onClick={()=>onOpen()}>{zh?'回到主线':'Return to main story'}</button>
   {branches.map(branch=><button className={secondary} key={branch.id} disabled={busy} onClick={()=>onOpen(branch)}>{branch.name}<small className="block text-ink-soft">{branch.scene.world.displayName}</small></button>)}
   <label className="block space-y-2 text-sm text-ink"><span>{zh?'新故事线名称':'New storyline name'}</span><input className="min-h-12 w-full rounded-xl bg-cloud px-3 py-2 text-ink" value={title} placeholder={zh?'给另一种可能起个名字':'Name another possibility'} maxLength={40} disabled={busy||!!pending} onChange={e=>setTitle(e.target.value)}/></label>
   <button className={primary} disabled={busy||!title.trim()||!!pending} onClick={()=>void act(api=>openBranch(api,title.trim()),true)}>{zh?'另开一条故事线':'Start another storyline'}</button>
   </section>
  </details>
  <details className={section} open={panel==='away'}>
   <summary className={heading} onClick={toggle('away')}>{zh?'不在时的生活':'Life while you are away'}</summary>
   <section className="space-y-3 pb-2"><p className="text-sm text-ink-soft">{zh?'默认关闭。开启后，TA 在主线中每天最多留下一段虚拟经历。不会花费资产、替你发消息或公开发布，回来可在聊天回顾。':'Off by default. When enabled, they may have one virtual experience per day in the main story. No spending, messages as you or public posts. Revisit it in chat.'}</p>
   {offline&&<button className={secondary} disabled={busy||!!pending} onClick={()=>void act(api=>saveOffline(api,!offline.enabled))}>{offline.enabled?(zh?'暂停离线生活':'Pause offline life'):(zh?'开启离线生活':'Enable offline life')}</button>}
   {offline?.enabled&&<p className="text-xs text-ink-soft">{zh?'已开启，按开启时的当地时间安排，可随时暂停。':'Enabled, using the local time zone from when you turned it on. Pause at any time.'}</p>}
   </section>
  </details>
  <details className={section} open={panel==='encounters'}>
    <summary className={heading} onClick={toggle('encounters')}>{zh?'世界里的偶遇':'Chance encounters'}</summary>
    <EncounterControls key={context.accountId+context.sessionId+context.personId} context={context}/>
  </details>
  </>}
  {notice&&<p role="status" className="rounded-xl bg-cloud p-3 text-sm text-ink">{notice}</p>}
  {status==='ready'&&<details className={section} open={permissionsOpen}><summary onClick={toggle('settings')} className="min-h-12 cursor-pointer py-2 text-sm text-ink">{zh?'查看或调整使用设置':'Review usage settings'}</summary>{permissionsOpen&&<div className="space-y-4 pt-4"><TextStoragePermission {...permission}/><AiTextPermission {...permission}/><StoryBranchesPermission {...permission}/><WorldActionPermission {...permission}/><OfflineLifePermission {...permission}/></div>}</details>}
 </div>
}

type ReviewPage = { status: StoryStatus; items: StoryEvent[]; next?: string | null }

export function StoryReview({context,branchId,branchName,historyState}:{
 context:StoryContext;branchId?:string;branchName?:string;historyState:HistoryState
}){
 const {lang}=useI18n(),zh=isZh(lang)
 const [page,setPage]=useState<ReviewPage>({status:'loading',items:[]})
 const [open,setOpen]=useState(false)
 const request=useFeatureRequest(context.personId)
 const reader=useRef<ReturnType<typeof foregroundReads>|undefined>(undefined)
 const pageCount=useRef(1)
 const accessible=historyState==='ready'

 useEffect(()=>{
  if(!accessible){
   // A parent refusal takes effect immediately, including during an earlier page read.
   if(historyState!=='reconnecting'){
    pageCount.current=1
    setPage({status:'loading',items:[]})
   }
   return
  }
  let poll:number|undefined
  const reads=foregroundReads(async signal=>{
   window.clearTimeout(poll)
   const api=storyClient(context,signal)
   try{
    const items:StoryEvent[]=[]
    let cursor:string|undefined
    for(let i=0;i<pageCount.current;i++){
     const slice=await api.events(branchId,cursor)
     if(signal.aborted)return 'stop'
     items.push(...slice.items)
     cursor=slice.next??undefined
     if(!cursor)break
    }
    setPage({status:'ready',items,next:cursor})
    // Keep live updates on successful reads only. A refusal stops even on focus.
    poll=window.setTimeout(()=>reads.retry(),10000)
    return 'done'
   }catch(error){
    if(signal.aborted)return 'stop'
    const status=storyStatus(error)
    if(status==='network'||status==='limited'){
     setPage(previous=>({...previous,status}))
     return {retryAt:error instanceof StoryError&&error.response?readNotBefore(error.response):0}
    }
    pageCount.current=1
    setPage({status,items:[]})
    return 'stop'
   }
  },{offline:true})
  reader.current=reads
  const changed=()=>{
   window.clearTimeout(poll)
   pageCount.current=1
   setPage({status:'loading',items:[]})
   reads.invalidate()
  }
  window.addEventListener('xijie:consents-changed',changed)
  return ()=>{
   reader.current=undefined
   window.clearTimeout(poll)
   window.removeEventListener('xijie:consents-changed',changed)
   reads.stop()
  }
 },[context.accountId,context.sessionId,context.personId,branchId,historyState,accessible])

 const status:StoryStatus=historyState==='ready'?page.status:historyState==='checking'?'loading'
  :historyState==='reconnecting'?'network':historyState
 const items=accessible||historyState==='reconnecting'?page.items:[]
 if(!branchId&&!items.length&&(status==='loading'||status==='ready'))return null
 const issue=status==='permission'?(accessible
   ?zh?'查看文字保存范围后可读近况。':'Check private text storage to read these updates.'
   :zh?'在对话里点「查看说明」，即可核对读取近况所需的文字保存范围。':'Choose Review storage in this chat to check access to updates.')
  :status==='restricted'?zh?'当前账号无法查看这段近况。':'These updates aren’t available for this account.'
  :status==='disabled'?zh?'近况暂未开放。':'Updates aren’t available yet.'
  :status==='reauth'?zh?'正在核实登录状态。':'Checking your sign-in.'
  :status==='network'?zh?'连接恢复后会自动更新近况。':'Updates will refresh when the connection returns.'
  :status==='limited'?zh?'稍后会自动更新近况。':'We’ll check for updates again shortly.'
  :status==='loading'?zh?'正在读取近况…':'Loading updates…'
  :status==='unavailable'?zh?'暂时无法核实近况。':'We couldn’t verify these updates.':null
 return <details open={open} onToggle={event=>setOpen(event.currentTarget.open)} className="mx-4 rounded-xl bg-paper/80 px-4 py-2 text-ink text-sm">
  <summary>{branchId?(branchName||(zh?'平行故事线':'Parallel storyline')):(zh?'TA 不在时的近况':'While you were away')}</summary>
  <div className="max-h-60 overflow-auto py-2 space-y-3">{branchId&&<p className="text-xs opacity-65">{zh?'这条线保留分开前的共同经历，后来的故事不会与主线合并。':'This line retains the shared past. Later stories do not merge into the main story.'}</p>}
   {items.map(item=><article key={item.id}><small className="opacity-60">{item.origin==='inherited_main'?(zh?'分开前的共同经历':'Before the fork'):new Date(item.occurredAt).toLocaleString(lang)}</small><p>{item.summary}</p></article>)}
   {issue&&<p role="status">{issue}</p>}
   {!items.length&&status==='ready'&&<p>{zh?'这里还没有已发生的经历。':'No experiences recorded here yet.'}</p>}
   {accessible&&status==='permission'&&<button type="button" className="min-h-12 text-sky-deep" onClick={()=>void request('storyAccess','review')}>{zh?'查看文字保存说明':'Review text storage'}</button>}
   {accessible&&status==='unavailable'&&<button type="button" className="min-h-12" onClick={()=>reader.current?.retry()}>{zh?'重新读取':'Check again'}</button>}
   {status==='ready'&&page.next&&<button type="button" className="min-h-12" onClick={()=>{
    pageCount.current++
    setPage(previous=>({...previous,status:'loading'}))
    reader.current?.invalidate()
   }}>{zh?'更早的经历':'Earlier experiences'}</button>}
  </div>
 </details>
}

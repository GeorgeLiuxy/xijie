import {useEffect,useRef,useState} from 'react'
import {isZh,useI18n} from '../i18n'
import {storyClient,StoryError,type StoryContext,type EncounterEvent,type EncounterSettings,type EncounterPursuit} from '../serviceStoryControls'
import {encounterPassage} from './encounter-passage'
import {foregroundReads,readNotBefore,transientRead} from '../mobile/connectivity'
const button='min-h-11 rounded-full bg-paper px-4 py-2 text-sm text-ink ring-1 ring-line disabled:text-ink-soft'

export function EncounterReview({context}:{context:StoryContext}){
 const {lang}=useI18n()
 const [open,setOpen]=useState(false)
 return <details open={open} onToggle={e=>setOpen(e.currentTarget.open)} className="rounded-xl bg-paper/80 px-4 py-2 text-sm text-ink">
   <summary className="cursor-pointer py-1">{isZh(lang)?'回想偶遇':'Revisit encounters'}</summary>
   {open&&<EncounterJournal key={JSON.stringify([context.accountId,context.sessionId,context.personId])} context={context}/>}
 </details>
}

function EncounterJournal({context}:{context:StoryContext}){
 const {lang,t}=useI18n(),zh=isZh(lang)
 const [items,setItems]=useState<EncounterEvent[]>()
 const [issue,setIssue]=useState<'restricted'|'waiting'|'unavailable'>()
 const [confirm,setConfirm]=useState<string>(),[busy,setBusy]=useState(false),[withdrawFailed,setWithdrawFailed]=useState(false)
 const lifetime=useRef<AbortController|null>(null)
 useEffect(()=>{
   const controller=new AbortController()
   lifetime.current=controller
   let refresh:number|undefined
   const reads=foregroundReads(async signal=>{
     window.clearTimeout(refresh)
     try{
       const rows=await storyClient(context,signal).encounters()
       if(signal.aborted)return 'stop'
       setItems(rows)
       setIssue(undefined)
       setConfirm(id=>rows.some(row=>row.id===id)?id:undefined)
       refresh=window.setTimeout(reads.retry,10000)
       return 'done'
     }catch(error){
       if(signal.aborted)return 'stop'
       setItems(undefined)
       setConfirm(undefined)
       const status=error instanceof StoryError?error.status:0
       if(!transientRead(status)||error instanceof StoryError&&error.code==='INVALID_RESPONSE'){
         setIssue([401,403,404,410].includes(status)?'restricted':'unavailable')
         return 'stop'
       }
       setIssue('waiting')
       return {retryAt:error instanceof StoryError&&error.response?readNotBefore(error.response):undefined}
     }
   },{offline:true})
   function invalidate(){
     window.clearTimeout(refresh)
     setItems(undefined);setIssue(undefined);setConfirm(undefined);setWithdrawFailed(false)
     reads.invalidate()
   }
   window.addEventListener('xijie:encounter-withdrawn',invalidate)
   window.addEventListener('xijie:consents-changed',invalidate)
   return()=>{
     controller.abort();reads.stop();window.clearTimeout(refresh)
     window.removeEventListener('xijie:encounter-withdrawn',invalidate)
     window.removeEventListener('xijie:consents-changed',invalidate)
   }
 },[context.accountId,context.sessionId,context.personId])
 const withdraw=async(id:string)=>{
   const ctl=lifetime.current
   if(!ctl||busy)return
   setBusy(true);setWithdrawFailed(false)
   try{await storyClient(context,ctl.signal).withdrawEncounter(id)}
   catch{if(!ctl.signal.aborted)setWithdrawFailed(true)}finally{if(!ctl.signal.aborted)setBusy(false)}
 }
 return <div className="max-h-64 space-y-3 overflow-auto py-2">
     {issue?<p role="status">{issue==='restricted'?(zh?'暂时无法查看这段记录。':'This journal isn’t available.')
       :issue==='waiting'?(zh?'暂时无法读取，稍后自动重试。':'Can’t load yet. We’ll retry automatically.')
       :zh?'暂时无法读取，请稍后再试。':'This journal is unavailable right now.'}</p>:items===undefined?<p role="status">{zh?'正在翻看近况…':'Opening the journal…'}</p>:!items.length?<p>{zh?'最近 30 天还没有留下偶遇。':'There are no encounters from the past 30 days.'}</p>:items.map(e=>{
       const passage=encounterPassage(e,zh?'zh':'en')
       return <article key={e.id} className="space-y-1 border-b border-line pb-3"><small className="opacity-65">{t('world.'+e.world)} · {new Date(e.occurredAt).toLocaleDateString(lang)}</small><p>{passage.scene}</p><p className="font-serif">“{passage.reflection}”</p>
         {confirm===e.id?<div className="space-y-2"><p>{zh?'撤回后，这段偶遇会从双方的回顾中移除。':'Withdrawing removes this encounter from both journals.'}</p><button className={button} disabled={busy} onClick={()=>void withdraw(e.id)}>{zh?'确认撤回':'Confirm withdrawal'}</button> <button className={button} disabled={busy} onClick={()=>setConfirm(undefined)}>{zh?'保留':'Keep it'}</button></div>:<button className="min-h-10 text-xs underline" onClick={()=>{setConfirm(e.id);setWithdrawFailed(false)}}>{zh?'撤回这段偶遇':'Withdraw this encounter'}</button>}
       </article>
     })}
     {withdrawFailed&&<p role="alert">{zh?'还没能确认撤回，请重试。':'Withdrawal could not be confirmed. Please try again.'}</p>}
   </div>
}

export function EncounterControls({context}:{context:StoryContext}){
 const {lang}=useI18n(),zh=isZh(lang)
 const [settings,setSettings]=useState<EncounterSettings>(),[busy,setBusy]=useState(false),[notice,setNotice]=useState(''),[revision,setRevision]=useState(0)
 const [draft,setDraft]=useState<EncounterPursuit|'auto'>('auto')
 const life=useRef<AbortController|null>(null),intent=useRef<{key:string;enabled:boolean;version:number;worldVersion:number;interest?:EncounterPursuit|'auto'}|undefined>(undefined)
 useEffect(()=>{
   const ctl=new AbortController();life.current=ctl
   setSettings(undefined);setBusy(false);setNotice('');intent.current=undefined
   void storyClient(context,ctl.signal).encounterSettings().then(v=>{if(!ctl.signal.aborted){setSettings(v);setDraft(v.interest??'auto')}}).catch(()=>{if(!ctl.signal.aborted)setNotice(zh?'设置暂时无法读取。':'The settings could not be loaded.')})
   return()=>ctl.abort()
 },[context.accountId,context.sessionId,context.personId,revision,zh])
 const change=async(enabled:boolean,interest?:EncounterPursuit|'auto')=>{
   const ctl=life.current
   if(!settings||!ctl||busy||(enabled&&settings.schedulingAvailable===false))return
   setBusy(true);setNotice('')
   const action=intent.current??={key:crypto.randomUUID(),version:settings.version,worldVersion:settings.worldVersion,enabled,interest}
   try{
     const v=await storyClient(context,ctl.signal).setEncounters(action.enabled,action.version,action.key,action.worldVersion,action.interest)
     if(!ctl.signal.aborted){setSettings(v);setDraft(v.interest??'auto');intent.current=undefined;if(action.interest)setNotice(zh?'下次散步时就会用到这个选择。':'This choice will apply on their next walk.')}
   }catch(error){
     if(!ctl.signal.aborted){
       if(error instanceof StoryError&&error.code==='ENCOUNTER_SCHEDULER_UNAVAILABLE'){
         intent.current=undefined
         setSettings({...settings,schedulingAvailable:false})
       }else if(error instanceof StoryError&&[403,409,412].includes(error.status)){
         intent.current=undefined;setSettings(undefined)
         setNotice(error.code==='STORAGE_PERMISSION_REQUIRED'?(zh?'请先开启故事保存权限。':'Please enable story storage first.'):(zh?'世界或设置已经变化，请重新查看。':'The world or settings changed. Reload to review.'))
       }else setNotice(zh?'还没收到结果，点原按钮可重试。':'The result has not arrived. Use the same button to retry.')
     }
   }finally{if(!ctl.signal.aborted)setBusy(false)}
 }
 return <section className="space-y-3 pb-2 text-ink">
   <p className="text-sm text-ink-soft">{zh?'允许 TA 以匿名旅人的身份，偶尔与同一世界里另一位也已开启偶遇的用户的人物相遇。只有双方能回顾这段虚拟见闻，保留 30 天。姓名、个人故事和私聊始终保密。':'Let them occasionally meet another opted-in user’s character as anonymous travelers in the same world. Only the two owners can revisit the virtual encounter for 30 days. Names, personal stories and chats stay private.'}</p>
   {settings?.schedulingAvailable===false&&<p className="text-sm" role="status">
     {settings.enabled
       ? zh?'新偶遇暂时停了。原来的选择仍保留，恢复后会继续。你可以随时暂停。':'New encounters are unavailable. Your choice stays on and will resume when the service returns. You can pause it at any time.'
       : zh?'新偶遇暂未开放。已有的见闻仍可回顾或撤回。':'New encounters are unavailable. You can still read or withdraw earlier encounters.'}
     {' '}<button className="min-h-11 underline" disabled={busy} onClick={()=>setRevision(n=>n+1)}>{zh?'重新查看':'Check again'}</button>
   </p>}
   {settings&&<button className={button+' w-full'} disabled={busy||!!intent.current?.interest||(!settings.enabled&&settings.schedulingAvailable===false)} onClick={()=>void change(!settings.enabled)}>{settings.enabled?(zh?'暂停新偶遇':'Pause new encounters'):(zh?'为 TA 开启偶遇':'Enable encounters for them')}</button>}
   {settings?.enabled&&<div className="space-y-2">
     <label className="block text-sm">{zh?'出门时，TA 喜欢往哪儿走？':'Where do they like to go on a walk?'}
       <select className="mt-1 block min-h-11 w-full rounded-lg bg-paper px-3 text-ink ring-1 ring-line" value={draft} disabled={busy||!!intent.current||settings.schedulingAvailable===false} onChange={e=>setDraft(e.target.value as typeof draft)}>
         <option value="auto">{zh?'由 TA 自己选':'Let them choose'}</option><option value="market">{zh?'逛逛集市':'Wander around the market'}</option>
         <option value="music">{zh?'停下听曲、合奏':'Listen and play along'}</option><option value="garden">{zh?'去园子里照料花草':'Tend the garden'}</option>
       </select>
     </label>
     {draft!==(settings.interest??'auto')&&<button className={button} disabled={busy||settings.schedulingAvailable===false||!!intent.current&&!intent.current.interest} onClick={()=>void change(true,draft)}>{zh?'记住这个去处':'Save this preference'}</button>}
   </div>}
   <p className="text-xs opacity-65">{zh?'暂停会停止新的偶遇。迁居后需在新世界重新开启。撤回一段见闻，会同时从双方的回顾中移除。':'Pausing stops future encounters. After a move, turn encounters on again in the new world. Withdrawing an encounter removes it from both journals.'}</p>
   {notice&&<p role="status" className="text-sm">{notice} {!settings&&<button className="underline" onClick={()=>setRevision(n=>n+1)}>{zh?'重新读取':'Reload'}</button>}</p>}
   <EncounterReview context={context}/>
 </section>
}

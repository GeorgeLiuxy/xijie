import {useEffect,useRef,useState} from 'react'
import {isZh,useI18n} from '../i18n'
import {storyClient,StoryError,type StoryContext,type EncounterEvent,type EncounterSettings,type EncounterPursuit} from '../serviceStoryControls'
import {encounterPassage} from './encounter-passage'
const button='gg-secondary min-h-11 rounded-full px-4 py-2 text-sm ring-1 ring-line disabled:opacity-50'

export function EncounterReview({context}:{context:StoryContext}){
 const {lang,t}=useI18n(),zh=isZh(lang)
 const [open,setOpen]=useState(false),[items,setItems]=useState<EncounterEvent[]>(),[failed,setFailed]=useState(false),[revision,setRevision]=useState(0)
 const [confirm,setConfirm]=useState<string>(),[busy,setBusy]=useState(false),[withdrawFailed,setWithdrawFailed]=useState(false)
 const lifetime=useRef<AbortController|null>(null)
 useEffect(()=>{
   if(!open)return
   const controller=new AbortController(),api=storyClient(context,controller.signal);lifetime.current=controller
   let loading=false
   setItems(undefined);setFailed(false);setConfirm(undefined);setWithdrawFailed(false);setBusy(false)
   const load=async()=>{
     if(loading||document.hidden)return
     loading=true
     try{const rows=await api.encounters();if(!controller.signal.aborted){setItems(rows);setFailed(false)}}catch{if(!controller.signal.aborted){setFailed(true);setItems(undefined)}}finally{loading=false}
   }
   void load()
   const timer=window.setInterval(load,10000)
   document.addEventListener('visibilitychange',load)
   return()=>{controller.abort();window.clearInterval(timer);document.removeEventListener('visibilitychange',load)}
 },[open,context.accountId,context.sessionId,context.personId,revision])
 const withdraw=async(id:string)=>{
   const ctl=lifetime.current
   if(!ctl||busy)return
   setBusy(true);setWithdrawFailed(false)
   try{await storyClient(context,ctl.signal).withdrawEncounter(id);if(!ctl.signal.aborted)setRevision(n=>n+1)}
   catch{if(!ctl.signal.aborted)setWithdrawFailed(true)}finally{if(!ctl.signal.aborted)setBusy(false)}
 }
 return <details open={open} onToggle={e=>setOpen(e.currentTarget.open)} className="rounded-xl bg-paper/80 px-4 py-2 text-sm text-ink">
   <summary className="cursor-pointer py-1">{zh?'回想偶遇':'Revisit encounters'}</summary>
   {open&&<div className="max-h-64 space-y-3 overflow-auto py-2">
     {failed?<button className={button} onClick={()=>setRevision(n=>n+1)}>{zh?'暂时无法读取，点此重试':'Unable to load. Try again.'}</button>:items===undefined?<p role="status">{zh?'正在翻看近况…':'Opening the journal…'}</p>:!items.length?<p>{zh?'最近 30 天还没有留下偶遇。':'There are no encounters from the past 30 days.'}</p>:items.map(e=>{
       const passage=encounterPassage(e,zh?'zh':'en')
       return <article key={e.id} className="space-y-1 border-b border-line pb-3"><small className="opacity-65">{t('world.'+e.world)} · {new Date(e.occurredAt).toLocaleDateString(lang)}</small><p>{passage.scene}</p><p className="font-serif">“{passage.reflection}”</p>
         {confirm===e.id?<div className="space-y-2"><p>{zh?'撤回后，这段偶遇会从双方的回顾中移除。':'Withdrawing removes this encounter from both journals.'}</p><button className={button} disabled={busy} onClick={()=>void withdraw(e.id)}>{zh?'确认撤回':'Confirm withdrawal'}</button> <button className={button} disabled={busy} onClick={()=>setConfirm(undefined)}>{zh?'保留':'Keep it'}</button></div>:<button className="min-h-10 text-xs underline" onClick={()=>{setConfirm(e.id);setWithdrawFailed(false)}}>{zh?'撤回这段偶遇':'Withdraw this encounter'}</button>}
       </article>
     })}
     {withdrawFailed&&<p role="alert">{zh?'还没能确认撤回，请重试。':'Withdrawal could not be confirmed. Please try again.'}</p>}
   </div>}
 </details>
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
 return <section className="space-y-3"><h3 className="font-serif text-xl">{zh?'世界里的偶遇':'Chance encounters'}</h3>
   <p className="text-sm opacity-70">{zh?'允许 TA 以匿名旅人的身份，偶尔与同一世界里另一位也已开启偶遇的用户的人物相遇。只有双方能回顾这段虚拟见闻，保留 30 天。姓名、个人故事和私聊始终保密。':'Let them occasionally meet another opted-in user’s character as anonymous travelers in the same world. Only the two owners can revisit the virtual encounter for 30 days. Names, personal stories and chats stay private.'}</p>
   {settings?.schedulingAvailable===false&&<p className="text-sm" role="status">
     {settings.enabled
       ? zh?'新偶遇暂时停了。原来的选择仍保留，恢复后会继续。你可以随时暂停。':'New encounters are unavailable. Your choice stays on and will resume when the service returns. You can pause it at any time.'
       : zh?'新偶遇暂未开放。已有的见闻仍可回顾或撤回。':'New encounters are unavailable. You can still read or withdraw earlier encounters.'}
     {' '}<button className="min-h-11 underline" disabled={busy} onClick={()=>setRevision(n=>n+1)}>{zh?'重新查看':'Check again'}</button>
   </p>}
   {settings&&<button className={button+' w-full'} disabled={busy||!!intent.current?.interest||(!settings.enabled&&settings.schedulingAvailable===false)} onClick={()=>void change(!settings.enabled)}>{settings.enabled?(zh?'暂停新偶遇':'Pause new encounters'):(zh?'为 TA 开启偶遇':'Enable encounters for them')}</button>}
   {settings?.enabled&&<div className="space-y-2">
     <label className="block text-sm">{zh?'出门时，TA 喜欢往哪儿走？':'Where do they like to go on a walk?'}
       <select className="mt-1 block min-h-11 w-full rounded-lg bg-paper px-3 ring-1 ring-line" value={draft} disabled={busy||!!intent.current||settings.schedulingAvailable===false} onChange={e=>setDraft(e.target.value as typeof draft)}>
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

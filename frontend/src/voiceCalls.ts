import {useEffect,useRef,useState} from 'react'
import {callAudio, type OutputRoute} from './mobile/callAudio'
import {fmtTime,isZh,useI18n} from './i18n'
import {nid,type Msg} from './model'
import {offlineHint,readDelay,readNotBefore,routeChanged,serviceReached,transientRead} from './mobile/connectivity'

export type VoiceCallContext={accountId:string;sessionId:string;personId:string;conversationId?:string;onUnauthorized:()=>void;emptyChecks?:Map<string,number>;updates?:import('./conversationEvents').ChatEvents}
export type VoiceCall={id:string;conversationId:string;personId:string;mode:'voice';state:'created'|'connecting'|'connected'|'ending'|'ended'|'failed'|'expired';version:number;createdAt:string;expiresAt:string;startedAt:string|null;endedAt:string|null;durationSeconds:number|null;endsBy?:string;maxSeconds:number;model:string;voice:'marin'|'coral'|'cedar';failure?:{code:string}}
type Intent={accountId:string;sessionId:string;personId:string;ensureKey:string;createKey:string;grantKey:string;endKey:string;callId?:string;conversationId?:string}
class VoiceRequestError extends Error{constructor(readonly status:number,readonly code:string,readonly retryAt=0){super(code)}}
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const terminal=(call:VoiceCall)=>['ended','failed','expired'].includes(call.state)
const storageKey=(c:VoiceCallContext)=>'xijie.voice-call.intent.v1.'+c.accountId+'.'+c.sessionId+'.'+c.personId
function intent(c:VoiceCallContext):Intent{try{const value=JSON.parse(sessionStorage.getItem(storageKey(c))??'null');if(value?.accountId===c.accountId&&value.sessionId===c.sessionId&&value.personId===c.personId&&['ensureKey','createKey','grantKey','endKey'].every(k=>uuid.test(value[k]))&&(!value.conversationId||uuid.test(value.conversationId))&&(!value.callId||uuid.test(value.callId)&&uuid.test(value.conversationId)))return value}catch{}return{accountId:c.accountId,sessionId:c.sessionId,personId:c.personId,ensureKey:crypto.randomUUID(),createKey:crypto.randomUUID(),grantKey:crypto.randomUUID(),endKey:crypto.randomUUID()}}
function remember(c:VoiceCallContext,value?:Intent){try{if(value)sessionStorage.setItem(storageKey(c),JSON.stringify(value));else sessionStorage.removeItem(storageKey(c))}catch{}}
function validCall(v:VoiceCall){return!!v&&uuid.test(v.id)&&uuid.test(v.conversationId)&&uuid.test(v.personId)&&v.mode==='voice'&&['marin','coral','cedar'].includes(v.voice)&&['created','connecting','connected','ending','ended','failed','expired'].includes(v.state)&&Number.isInteger(v.version)&&v.version>0&&Number.isFinite(Date.parse(v.createdAt))&&Number.isFinite(Date.parse(v.expiresAt))&&(v.startedAt===null||Number.isFinite(Date.parse(v.startedAt)))&&(v.endedAt===null||v.startedAt!==null&&Number.isFinite(Date.parse(v.endedAt)))&&(v.durationSeconds===null||v.startedAt!==null&&v.endedAt!==null&&v.durationSeconds===Math.floor((Date.parse(v.endedAt)-Date.parse(v.startedAt))/1000))}
async function request<T>(c:VoiceCallContext,path:string,signal:AbortSignal,init:RequestInit={},envelope=false):Promise<T>{
 signal.throwIfAborted()
 const headers=new Headers(init.headers);headers.set('X-Xijie-Expected-Session',c.sessionId)
 const response=await fetch(path,{...init,headers,signal:AbortSignal.any([signal,AbortSignal.timeout(10000)]),credentials:'same-origin',cache:'no-store',redirect:'error'}),body=await response.json().catch(()=>null)
 signal.throwIfAborted()
 if(!response.ok){if(response.status===401)c.onUnauthorized();throw new VoiceRequestError(response.status,body?.error?.code??'VOICE_UNAVAILABLE',readNotBefore(response))}
 if(body?.data===undefined)throw new VoiceRequestError(502,'INVALID_RESPONSE');return(envelope?body:body.data) as T
}
export type VoiceCapability = {voice:'ready';maxSeconds:number} | {voice:'permission'|'unavailable'|'unsupported'}
export async function readVoiceCapability(service:VoiceCallContext,signal:AbortSignal):Promise<VoiceCapability>{
 const data=await request<{voice:string;video:string;maxSeconds?:number}>(service,'/v1/call-sessions/capabilities',signal).catch(error=>{
  // Older conversations servers route this GET through the UUID-only lookup.
  if(error instanceof VoiceRequestError&&([404,405].includes(error.status)||error.status===400&&error.code==='INVALID_ARGUMENT'))return {voice:'unavailable',video:'unavailable',maxSeconds:undefined}
  throw error
 })
 if(data?.video!=='unavailable'||!['ready','permission','unavailable'].includes(data.voice))throw new VoiceRequestError(502,'INVALID_RESPONSE')
 if(data.voice==='unavailable')return {voice:'unavailable'}
 if(!globalThis.isSecureContext||typeof navigator.mediaDevices?.getUserMedia!=='function'||typeof AudioContext!=='function'||typeof AudioWorkletNode!=='function'||typeof WebSocket!=='function')return {voice:'unsupported'}
 if(data.voice==='permission')return {voice:'permission'}
 const limit=data.maxSeconds
 if(typeof limit!=='number'||!Number.isInteger(limit)||limit<1||limit>120)throw new VoiceRequestError(502,'INVALID_RESPONSE')
 return {voice:'ready',maxSeconds:limit}
}
const captureCode=`class VoiceCapture extends AudioWorkletProcessor{constructor(){super();this.phase=0;this.buffer=[]}process(inputs){const channel=inputs[0]&&inputs[0][0];if(channel){const step=sampleRate/24000;for(let i=0;i<channel.length;i++){this.phase+=1;if(this.phase>=step){this.phase-=step;this.buffer.push(Math.max(-1,Math.min(1,channel[i])));if(this.buffer.length===2400){const bytes=new ArrayBuffer(4800),view=new DataView(bytes);for(let j=0;j<this.buffer.length;j++)view.setInt16(j*2,Math.round(this.buffer[j]*32767),true);this.port.postMessage(bytes,[bytes]);this.buffer=[]}}}}return true}}registerProcessor('xijie-voice-capture',VoiceCapture)`

export function useVoiceCall(service:VoiceCallContext|undefined){
 const {lang}=useI18n(),zh=isZh(lang),[call,setCall]=useState<VoiceCall>(),[phase,setPhase]=useState<'primer'|'connecting'|'listening'|'thinking'|'replying'>('primer'),[error,setError]=useState(''),[caption,setCaption]=useState(''),[muted,setMutedState]=useState(false),[loud,setLoudState]=useState(true),[seconds,setSeconds]=useState(0),[busy,setBusy]=useState(false)
 const lifetime=useRef<AbortController|null>(null),socket=useRef<WebSocket|null>(null),microphone=useRef<MediaStream|null>(null),audio=useRef<AudioContext|null>(null),gain=useRef<GainNode|null>(null),processor=useRef<AudioWorkletNode|null>(null),sources=useRef(new Set<AudioBufferSourceNode>()),playAt=useRef(0),mutedRef=useRef(false),current=useRef<Intent|undefined>(undefined),record=useRef<VoiceCall|undefined>(undefined),captionId=useRef(''),working=useRef(false),scope=useRef(service);scope.current=service
 const route=useRef<ReturnType<typeof callAudio>>(undefined)
 const [outputRoute,setOutputRoute]=useState<OutputRoute>()
 const revision=useRef(0),dial=useRef<AbortController|null>(null),connectTimer=useRef<number|undefined>(undefined)
 const key=service?storageKey(service):''
 const clearPlayback=()=>{for(const source of sources.current){try{source.stop()}catch{}}sources.current.clear();playAt.current=0}
 const stopMedia=()=>{
  dial.current?.abort();dial.current=null;working.current=false
  route.current?.close();route.current=undefined
  if(connectTimer.current!==undefined)window.clearTimeout(connectTimer.current)
  connectTimer.current=undefined
  microphone.current?.getTracks().forEach(track=>{track.onended=null;track.stop()});microphone.current=null
  if(processor.current){processor.current.port.onmessage=null;processor.current.disconnect();processor.current=null}
  clearPlayback();captionId.current='';if(audio.current)void audio.current.close().catch(()=>{});audio.current=null;gain.current=null
  const ws=socket.current;socket.current=null
  if(ws){ws.onmessage=ws.onerror=ws.onclose=null;ws.close(1000)}
 }
 // End on the original session only, even during navigation. A lost response is
 // reconciled by the existing idempotent intent and server expiry on re-entry.
 const release=()=>{
  stopMedia()
  const saved=current.current,prior=record.current
  if(!service||!saved?.callId||!prior||terminal(prior))return
  current.current=undefined;record.current=undefined
  void fetch('/v1/call-sessions/'+saved.callId+'/end',{method:'POST',credentials:'same-origin',keepalive:true,redirect:'error',headers:{'Content-Type':'application/json','X-Xijie-Expected-Session':service.sessionId,'Idempotency-Key':saved.endKey},body:'{}'}).then(async response=>{
   if(!response.ok)return
   const value=(await response.json())?.data
   if(validCall(value)&&value.id===saved.callId&&value.conversationId===prior.conversationId&&value.personId===service.personId&&(terminal(value)||value.state==='ending')){
    if(intent(service).callId===saved.callId)remember(service)
    window.dispatchEvent(new CustomEvent('xijie:call-records-changed',{detail:{conversationId:prior.conversationId}}))
   }
  }).catch(()=>{})
 }
 const message=(problem:unknown)=>{
  if(problem instanceof DOMException&&problem.name==='NotAllowedError')return zh?'没有开启麦克风。请在设备设置中允许西界使用麦克风，再试一次。':'Microphone access is off. Allow Elynear to use it in your device settings, then retry.'
  if(problem instanceof DOMException&&['NotFoundError','NotReadableError'].includes(problem.name))return zh?'暂时无法使用麦克风，可以先发文字消息。':'The microphone is unavailable. You can send a text message instead.'
  if(problem instanceof VoiceRequestError){
   if(problem.code==='SELF_HARM_SUPPORT_REQUIRED')return zh
    ?'如果你已受伤或可能马上伤害自己，请立即联系当地急救服务。尽量远离可能伤害自己的物品，请信任的人现在来陪你。'
    :'If you’re injured or might hurt yourself soon, contact your local emergency services now. Move away from anything you could use to hurt yourself if you can, and ask someone you trust to stay with you now.'
   if(problem.code==='VOICE_RESPONSE_UNAVAILABLE')return zh
    ?'这次语音回复已停止，麦克风已关闭。你仍可以发文字消息。'
    :'The voice reply has stopped and your microphone is off. You can still send a text message.'
   if(['VOICE_CALL_PERMISSION_REQUIRED','STORAGE_PERMISSION_REQUIRED','AI_PERMISSION_REQUIRED'].includes(problem.code))return zh?'这次通话暂时无法开始。请到「我」里的「隐私与 AI 说明」查看同意状态；如果已同意，请稍后再试。':'The call cannot start. Review your agreement in Me → Privacy & AI. If you already agreed, try again later.'
   if(['VOICE_CALLS_DISABLED','MODEL_NOT_CONFIGURED','MODEL_EXECUTION_UNAVAILABLE'].includes(problem.code))return zh?'AI 语音通话暂时不可用，可以先发文字消息。':'AI voice calls are unavailable right now. You can send a text message instead.'
   if(problem.code==='MODEL_BUDGET_EXCEEDED')return zh?'暂时无法开始更多通话，请稍后再试。':'No more calls can start right now. Please try again later.'
  }
  return zh?'通话暂时未能完成，请再试一次。':'The call could not complete. Please try again.'
 }
 function accept(value:VoiceCall){
  if(!service||!validCall(value)||value.personId!==service.personId||
   current.current?.conversationId&&value.conversationId!==current.current.conversationId||
   current.current?.callId&&value.id!==current.current.callId)throw new VoiceRequestError(502,'INVALID_RESPONSE')
  if(record.current?.id===value.id&&record.current.version>value.version)return
  record.current=value;setCall(value)
  if(terminal(value)){
   if(value.state!=='ended')setError(message(null))
   stopMedia();setBusy(false);setPhase('primer');setCaption('');remember(service)
   window.dispatchEvent(new CustomEvent('xijie:call-records-changed',{detail:{conversationId:value.conversationId}}))
  }
 }
 useEffect(()=>{
  revision.current++;const controller=new AbortController();lifetime.current=controller;current.current=service?intent(service):undefined;record.current=undefined;setCall(undefined);setPhase('primer');setCaption('');setError('');setMutedState(false);mutedRef.current=false;setSeconds(0);working.current=false;setBusy(false)
  let polling=false
  const terminalRecord=()=>!!record.current&&terminal(record.current)
  const read=async()=>{
   // The live socket carries authoritative state. Only reconcile an interrupted
   // intent here, never poll during a healthy call or revive an abandoned one.
   const wanted=current.current?.callId,version=revision.current
   if(!service||!wanted||polling||controller.signal.aborted||terminalRecord()||dial.current)return
   const currentRead=()=>!controller.signal.aborted&&version===revision.current&&current.current?.callId===wanted
   polling=true
   try{
    const value=await request<VoiceCall>(service,'/v1/call-sessions/'+wanted,controller.signal)
    if(!currentRead())return
    if(validCall(value)&&value.id===wanted&&value.personId===service.personId&&terminal(value)&&!record.current){
     remember(service);current.current=undefined;setCall(undefined)
    }else accept(value)
   }catch(e){
    if(currentRead()&&e instanceof VoiceRequestError&&[401,403,404].includes(e.status)){
     setError(message(e));release();remember(service);current.current=undefined;setBusy(false);setPhase('primer')
    }
   }finally{polling=false}
  }
  void read();const timer=window.setInterval(()=>{void read()},3000)
  const suspend=()=>{
   if(!service||!dial.current)return
   release();setBusy(false);setPhase('primer');setCall(undefined);setCaption('')
   setError(zh?'已停止通话并关闭麦克风。准备好后可以重新连接。':'The call and microphone have stopped. Reconnect when ready.')
  }
  const hidden=()=>{if(document.visibilityState==='hidden')suspend()}
  const restricted = (event: Event & { stopCapture?: boolean }) => {
   if (event.stopCapture === true) suspend()
  }
  window.addEventListener('xijie:consents-changed', restricted)
  const erased=(event:Event)=>{if(service&&(event as CustomEvent<{accountId?:string}>).detail?.accountId===service.accountId){suspend();remember(service);controller.abort()}}
  window.addEventListener('xijie:private-drafts-erased',erased)
  window.addEventListener('offline',suspend)
  window.addEventListener('pagehide',suspend)
  document.addEventListener('visibilitychange',hidden)
  return()=>{
   controller.abort();window.clearInterval(timer)
   window.removeEventListener('xijie:consents-changed', restricted)
   window.removeEventListener('xijie:private-drafts-erased',erased)
   window.removeEventListener('offline',suspend)
   window.removeEventListener('pagehide',suspend)
   document.removeEventListener('visibilitychange',hidden)
   release()
  }
 },[key])
 useEffect(()=>{if(!call?.startedAt||terminal(call)){setSeconds(call?.durationSeconds??0);return}const update=()=>setSeconds(Math.max(0,Math.min(call.maxSeconds,Math.floor((Date.now()-Date.parse(call.startedAt!))/1000))));update();const timer=window.setInterval(update,1000);return()=>window.clearInterval(timer)},[call?.id,call?.startedAt,call?.state,call?.durationSeconds])
 async function start(){
  if(!service||working.current||dial.current||!lifetime.current||lifetime.current.signal.aborted||document.visibilityState==='hidden')return
  const attemptRevision=++revision.current,attempt=new AbortController()
  dial.current=attempt;working.current=true;setBusy(true);setError('');setCaption('')
  const signal=AbortSignal.any([lifetime.current.signal,attempt.signal])
  const live=()=>!signal.aborted&&attemptRevision===revision.current&&scope.current&&storageKey(scope.current)===key
  const fail=(problem:unknown)=>{if(live()){setError(message(problem));release();setBusy(false);setPhase('primer');setCall(undefined);setCaption('')}}
  try{
   setOutputRoute(undefined)
   window.speechSynthesis?.cancel()
   if(record.current&&terminal(record.current)){current.current=undefined;remember(service)}
   const saved=current.current??intent(service);current.current=saved
   if(service.conversationId){
    if(!uuid.test(service.conversationId)||saved.conversationId&&saved.conversationId!==service.conversationId)throw new VoiceRequestError(409,'INVALID_RESPONSE')
    saved.conversationId=service.conversationId
   }
   remember(service,saved)
   const context=new AudioContext({sampleRate:24000});audio.current=context
   const [,capability]=await Promise.all([context.resume(),readVoiceCapability(service,signal)])
   if(!live())return
   if(capability.voice!=='ready')throw new VoiceRequestError(403,capability.voice==='permission'?'VOICE_CALL_PERMISSION_REQUIRED':'VOICE_CALLS_DISABLED')
   const stream=await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true,autoGainControl:true},video:false})
   if(!live()){stream.getTracks().forEach(t=>t.stop());return}
   microphone.current=stream
   // Acquire the route only while the microphone is still ours. An unplug
   // during the native hand-off must not create a billable server session.
   const tracks=stream.getAudioTracks()
   const disconnected=()=>fail(new DOMException('Microphone disconnected','NotReadableError'))
   if(!tracks.length||tracks.some(track=>track.readyState==='ended'))return disconnected()
   for(const track of tracks){track.enabled=!mutedRef.current;track.onended=disconnected}
   const devices=callAudio(signal,next=>{
    if(live()){setOutputRoute(next);setLoudState(next.route==='speaker')}
   },()=>{if(live()){
    release();setBusy(false);setPhase('primer');setCall(undefined);setCaption('')
    setError(zh?'通话已中断，麦克风已关闭。准备好后可以重新连接。':'The call was interrupted. Your microphone is off. Reconnect when ready.')
   }})
   route.current=devices
   if(devices){
    await devices.start()
    if(!live())return
    if(tracks.some(track=>track.readyState==='ended'))return disconnected()
   }
   if(!saved.conversationId){const detail=await request<{id:string;kind:string;personId:string}>(service,'/v1/conversations',signal,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':saved.ensureKey},body:JSON.stringify({kind:'direct',personId:service.personId})});if(!live())return;if(!uuid.test(detail.id)||detail.kind!=='direct'||detail.personId!==service.personId)throw new VoiceRequestError(502,'INVALID_RESPONSE');saved.conversationId=detail.id;remember(service,saved)}
   let value:VoiceCall
   if(saved.callId)value=await request<VoiceCall>(service,'/v1/call-sessions/'+saved.callId,signal)
   else{value=await request<VoiceCall>(service,'/v1/conversations/'+saved.conversationId+'/call-sessions',signal,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':saved.createKey},body:JSON.stringify({mode:'voice'})});if(!live())return;if(!validCall(value)||value.personId!==service.personId||value.conversationId!==saved.conversationId)throw new VoiceRequestError(502,'INVALID_RESPONSE');saved.callId=value.id;remember(service,saved)}
   if(!live())return;accept(value);if(value.state!=='created'||value.maxSeconds!==capability.maxSeconds||Date.parse(value.expiresAt)<=Date.now())throw new VoiceRequestError(409,'CALL_NOT_JOINABLE')
   const access=await request<{url:string;token:string;expiresAt:string}>(service,'/v1/call-sessions/'+value.id+'/grants',signal,{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':saved.grantKey},body:'{}'})
   if(!live())return
   if(!Number.isFinite(Date.parse(access.expiresAt))||Date.parse(access.expiresAt)<=Date.now()){saved.grantKey=crypto.randomUUID();remember(service,saved);throw new VoiceRequestError(409,'CALL_GRANT_EXPIRED')}
   const url=new URL(access.url),origin=new URL(location.origin);origin.protocol=origin.protocol==='https:'?'wss:':'ws:'
   if(url.origin!==origin.origin||url.username||url.password||url.pathname!=='/v1/call-sessions/'+value.id+'/stream'||url.search||url.hash||! /^[A-Za-z0-9_-]{43}$/.test(access.token)||Date.parse(access.expiresAt)<=Date.now())throw new VoiceRequestError(502,'INVALID_RESPONSE')
   const blob=URL.createObjectURL(new Blob([captureCode],{type:'text/javascript'}));try{await context.audioWorklet.addModule(blob)}finally{URL.revokeObjectURL(blob)}if(!live())return
   const output=context.createGain();output.gain.value=devices||loud?1:0;output.connect(context.destination);gain.current=output
   const ws=new WebSocket(url.href,['xijie.voice.v1','xijie.grant.'+access.token]);ws.binaryType='arraybuffer';socket.current=ws;setPhase('connecting')
   connectTimer.current=window.setTimeout(()=>fail(null),20000)
   const capture=new AudioWorkletNode(context,'xijie-voice-capture');processor.current=capture;const silent=context.createGain();silent.gain.value=0;context.createMediaStreamSource(stream).connect(capture);capture.connect(silent).connect(context.destination)
   capture.port.onmessage=event=>{if(live()&&!mutedRef.current&&ws.readyState===WebSocket.OPEN&&record.current?.state==='connected'&&ws.bufferedAmount<24000)ws.send(event.data)}
   ws.onmessage=event=>{
    if(!live())return
    if(event.data instanceof ArrayBuffer){if(record.current?.state!=='connected'||event.data.byteLength%2)return;const raw=new DataView(event.data),buffer=context.createBuffer(1,event.data.byteLength/2,24000),channel=buffer.getChannelData(0);for(let i=0;i<channel.length;i++)channel[i]=raw.getInt16(i*2,true)/32768;if(playAt.current-context.currentTime>15){clearPlayback();ws.send(JSON.stringify({type:'interrupt'}));return}const source=context.createBufferSource();source.buffer=buffer;source.connect(output);sources.current.add(source);source.onended=()=>{sources.current.delete(source);if(!sources.current.size&&live())setPhase('listening')};const when=Math.max(context.currentTime+0.02,playAt.current);source.start(when);playAt.current=when+buffer.duration;setPhase('replying');return}
    let eventData:any;try{eventData=JSON.parse(event.data)}catch{return}
    if(eventData?.type==='state'){
     try{
      accept(eventData.call)
      if(eventData.call.state==='connected'){
       if(!eventData.call.startedAt||eventData.call.maxSeconds!==capability.maxSeconds)throw new VoiceRequestError(502,'INVALID_RESPONSE')
       window.clearTimeout(connectTimer.current)
       connectTimer.current=window.setTimeout(()=>fail(null),(capability.maxSeconds+3)*1000)
       setPhase('listening');setBusy(false)
      }
     }catch{fail(null)}
     return
    }
    if(!eventData||typeof eventData!=='object')return
    if(eventData.type==='caption'&&typeof eventData.delta==='string'){if(captionId.current!==eventData.responseId){captionId.current=eventData.responseId;setCaption('')}setCaption(prior=>(prior+eventData.delta).slice(-6000));return}
    if(eventData.type==='listening'||eventData.type==='thinking'){setPhase(eventData.type);if(eventData.type==='listening')clearPlayback();return}
    if(eventData.type==='interrupted'){clearPlayback();setCaption('');setPhase('listening');return}
    if(eventData.type==='error')fail(typeof eventData.code==='string'?new VoiceRequestError(503,eventData.code):null)
   }
   ws.onerror=ws.onclose=()=>fail(null)
  }catch(e){fail(e)}finally{if(attemptRevision===revision.current)working.current=false}
 }
 async function end(){release();setBusy(false);setPhase('primer');setCaption('');setCall(undefined)}
 const mute=()=>{mutedRef.current=!mutedRef.current;setMutedState(mutedRef.current);microphone.current?.getAudioTracks().forEach(t=>t.enabled=!mutedRef.current);if(socket.current?.readyState===WebSocket.OPEN)socket.current.send(JSON.stringify({type:'mute',muted:mutedRef.current}))}
 const speaker=()=>{
  if(route.current){if(outputRoute?.switchable)void route.current.speaker(outputRoute.route!=='speaker');return}
  // In a normal browser the only portable output control is sound on/off.
  setLoudState(v=>{if(gain.current)gain.current.gain.value=v?0:1;return!v})
 }
 const interrupt=()=>{clearPlayback();setCaption('');if(socket.current?.readyState===WebSocket.OPEN)socket.current.send(JSON.stringify({type:'interrupt'}))}
 return{call,phase,error,caption,seconds,muted,loud,outputRoute,busy,start,end,mute,speaker,interrupt,listen:()=>{void audio.current?.resume()}}
}

export function useVoiceCallRecords(service:VoiceCallContext|undefined,conversationId:string|undefined){
 const{lang}=useI18n(),[view,setView]=useState<{key:string;messages:Msg[];hasOlder:boolean;loading:boolean;error:string}>({key:'',messages:[],hasOlder:false,loading:false,error:''}),loader=useRef<{key:string;read:(older:boolean)=>Promise<void>}|undefined>(undefined),key=service&&conversationId?service.accountId+':'+service.sessionId+':'+conversationId:''
 useEffect(()=>{
  if (!service || !conversationId) {
    if (view.key) setView({ key: '', messages: [], hasOlder: false, loading: false, error: '' })
    return
  }
  const controller=new AbortController(),ids=new Map<string,number>(),records=new Map<string,VoiceCall>();let busy=false,cursor:string|null=null,loadedOlder=false
  let timer = 0, activeCall = false, blocked = false, queued = false
  let attempts = 0, notBefore = 0, authority = 0
  const emptyKey = 'calls:' + key
  const visible = () => document.visibilityState !== 'hidden' && !offlineHint()
  function schedule(deadlineOnly = false) {
    window.clearTimeout(timer)
    if (controller.signal.aborted || busy || blocked || !visible()) return
    const delay = deadlineOnly ? 0 : attempts ? readDelay(attempts - 1)
      : activeCall ? 3000 : service?.updates?.connected ? 90000 : 30000
    timer = window.setTimeout(() => void read(), Math.max(delay, notBefore - Date.now()))
  }
  const read=async(older=false)=>{
   if(busy||blocked||controller.signal.aborted||older&&!cursor||!visible())return
   if(Date.now()<notBefore){schedule(true);return}
   const revision=authority
   busy=true
   window.clearTimeout(timer)
   if(older)setView(prior=>prior.key===key?{...prior,loading:true}:prior)
   else service.emptyChecks?.delete(emptyKey)
   try{
    const page=await request<{data:VoiceCall[];meta:{nextCursor:string|null}}>(service,'/v1/conversations/'+conversationId+'/call-sessions'+(older?'?after='+encodeURIComponent(cursor!):''),controller.signal,{},true)
    if(!Array.isArray(page.data)||page.data.length>100||page.data.some(c=>!validCall(c)||c.conversationId!==conversationId||c.personId!==service.personId)||!page.meta||!(page.meta.nextCursor===null||typeof page.meta.nextCursor==='string')||older&&page.meta.nextCursor===cursor)throw new VoiceRequestError(502,'INVALID_RESPONSE')
    if(controller.signal.aborted||revision!==authority)return
    attempts=0
    notBefore=0
    if (!older) {
      activeCall = page.data.some(call => !terminal(call))
      if (!page.data.length && !page.meta.nextCursor && !queued && !records.size && service.emptyChecks) {
        if (service.emptyChecks.size >= 24) service.emptyChecks.delete(service.emptyChecks.keys().next().value!)
        service.emptyChecks.set(emptyKey, Date.now())
      }
      }
    if(older)loadedOlder=true
    if(older||!loadedOlder)cursor=page.meta.nextCursor
    for(const item of page.data)records.set(item.id,item)
    const messages:Msg[]=[...records.values()].filter(c=>c.startedAt&&c.endedAt&&c.durationSeconds!==null).map(c=>{if(!ids.has(c.id))ids.set(c.id,nid());return{id:ids.get(c.id)!,serverId:c.id,serverVersion:c.version,at:Date.parse(c.endedAt!),kind:'call',time:fmtTime(lang,new Date(c.endedAt!)),mode:'voice',secs:c.durationSeconds!,canSuggestMemory:false}})
    setView(prior=>prior.key===key&&prior.hasOlder===!!cursor&&!prior.loading&&!prior.error&&JSON.stringify(prior.messages)===JSON.stringify(messages)?prior:{key,messages,hasOlder:!!cursor,loading:false,error:''})
   } catch (e) {
     if (controller.signal.aborted || revision !== authority) return
     const failure = e instanceof VoiceRequestError ? e : undefined
     const denied = !!failure && [401,403,404].includes(failure.status)
     if (denied) { records.clear(); ids.clear(); cursor=null; loadedOlder=false; activeCall=false }
     blocked = !!failure && (failure.code === 'INVALID_RESPONSE' || !transientRead(failure.status))
     notBefore = failure?.retryAt ?? 0
     if (blocked) queued = false
     else attempts++
     const error = blocked
       ? isZh(lang) ? '当前无法查看通话记录。' : 'Call history isn’t available for this chat.'
       : isZh(lang) ? '通话记录稍后会自动更新。' : 'Call history will refresh automatically.'
     setView(prior=>({key,messages:prior.key===key&&!denied?prior.messages:[],hasOlder:!!cursor,loading:false,error}))
   } finally {
     busy = false
     if (queued) { queued = false; void read() }
     else schedule()
   }
  }
  const refresh = () => {
    if (!visible()) { window.clearTimeout(timer); return }
    if (busy) queued = true
    else void read()
  }
  const changed = (event: Event) => {
    const target = (event as CustomEvent<{ conversationId?: string }>).detail?.conversationId
    if (!target || target === conversationId) refresh()
  }
  const accessChanged = () => {
    // A new scope must not inherit a cursor, old records or a late response.
    authority++
    blocked=false
    attempts=0
    records.clear(); ids.clear(); cursor=null; loadedOlder=false; activeCall=false
    service.emptyChecks?.delete(emptyKey)
    setView({key,messages:[],hasOlder:false,loading:false,error:''})
    refresh()
  }
  loader.current={key,read}
  const age = Date.now() - (service.emptyChecks?.get(emptyKey) ?? -Infinity)
  if (visible() && age >= 0 && age < 10000) timer = window.setTimeout(() => void read(), 10000 - age)
  else void read()
  window.addEventListener('xijie:call-records-changed',changed)
  window.addEventListener('xijie:consents-changed', accessChanged)
  window.addEventListener(routeChanged, refresh)
  window.addEventListener(serviceReached, refresh)
  const stop = service.updates?.listen(type => {
    if (type === 'ready' || type === 'disconnected') refresh()
  })
  window.addEventListener('online', refresh)
  window.addEventListener('offline', refresh)
  document.addEventListener('visibilitychange', refresh)
  return () => {
    controller.abort()
    window.clearTimeout(timer)
    stop?.()
    window.removeEventListener('xijie:call-records-changed',changed)
    window.removeEventListener('xijie:consents-changed', accessChanged)
    window.removeEventListener(routeChanged, refresh)
    window.removeEventListener(serviceReached, refresh)
    window.removeEventListener('online', refresh)
    window.removeEventListener('offline', refresh)
    document.removeEventListener('visibilitychange', refresh)
    if (loader.current?.key === key) loader.current = undefined
  }
 },[key,lang])
 const current=view.key===key?view:{messages:[],hasOlder:false,loading:false,error:''}
 return{...current,loadOlder:()=>loader.current?.key===key?loader.current.read(true):Promise.resolve()}
}

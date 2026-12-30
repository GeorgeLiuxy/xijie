import { needsCurrentSelfHarmSupport } from '../../backend/runtime/companion-safety.mjs'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import vm from 'node:vm'
import ts from '../../node_modules/typescript/lib/typescript.js'
const source=await readFile(new URL('../src/person.tsx',import.meta.url),'utf8')
const ast=ts.createSourceFile('person.tsx',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.TSX)
const code=ts.transpileModule(['TalkTab','Bubble','ChatReadNotice'].map(name=>ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text===name).getText(ast).replace(/^export /,'')).join('\n'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext,jsx:ts.JsxEmit.React}}).outputText
const voiceCode=ts.transpileModule(await readFile(new URL('../src/voiceInput.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
const voice=await import('data:text/javascript,'+encodeURIComponent(voiceCode))
const mediaCode=ts.transpileModule(await readFile(new URL('../src/serviceMedia.ts',import.meta.url),'utf8'),{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.ESNext}}).outputText
const media=await import('data:text/javascript,'+encodeURIComponent(mediaCode))
const element=(type,props,...children)=>({type,props:{...props,children:children.flat()}})
const all=node=>node&&typeof node==='object'?[node,...(node.props?.children??[]).flatMap(all)]:[]
const settle=async()=>{for(let i=0;i<5;i++)await new Promise(r=>setImmediate(r))}
function harness(remote,lang='zh-CN',runEffects=false){
 let si=0,ri=0,ei=0,draft='保留的文字草稿',dictated=false,writes=0,templateCalls=0;const states=[],refs=[],timers=[],effects=[],queued=[],I=new Proxy({},{get:(_,key)=>String(key)})
 const hooks={useState(v){const i=si++;if(!(i in states))states[i]=typeof v==='function'?v():v;return[states[i],v=>states[i]=typeof v==='function'?v(states[i]):v]},useRef(v){const i=ri++;return refs[i]??(refs[i]={current:v})},useEffect(fn,deps){if(!runEffects)return;const i=ei++,old=effects[i];if(!old||deps.some((v,j)=>v!==old.deps[j]))queued.push(()=>{old?.cleanup?.();effects[i]={deps,cleanup:fn()}})},useLayoutEffect(){},useMemo:fn=>fn()}
 const context=vm.createContext({...hooks,needsCurrentSelfHarmSupport,SafetySupport:'SafetySupport',useFeatureRequest:()=>remote.requestPermission??(async feature=>feature),React:{createElement:element},useI18n:()=>({lang,t:k=>k}),isZh:()=>lang!=='en',quickReplies:()=>['今天有点想你。'],requestAnimationFrame(fn){fn()},useNativeBack(){},useConversationHistory:(_initial,_persist,intro)=>[intro(),()=>writes++],useServiceConversation:()=>remote,useConversationDraft:()=>[draft,(v,mode=false)=>{draft=v;dictated=mode},dictated],useThreadScroll:()=>({scroller:{current:null},highlighted:null}),nid:()=>1,fmtTime:()=>'',fmtDuration:()=>'',fxPrefs:{calm:true},haptic(){},photoReply(){templateCalls++;throw Error('No service template')},fileToDataUrl(){throw Error('No local service photo')},I,Gift:'Gift',Lens:'Lens',PrivatePhoto:'PrivatePhoto',Act:'Act',HorizonSignal:'HorizonSignal',MessageRow:'MessageRow',GiftMessageCard:'GiftMessageCard',Toast:'Toast',window:{setTimeout(fn,ms){timers.push({fn,ms});return timers.length}},clearTimeout(){}})
 context.mediaReviewMessage=media.mediaReviewMessage;context.CallOverlay='CallOverlay';context.CallInterestSheet='CallInterestSheet';context.CallEntry='CallEntry';context.StoryReview='StoryReview';context.ContextSheet='ContextSheet';context.useContentReports=()=>remote.reports;context.browserRecognition=()=>remote.Recognition;context.startVoiceInput=voice.startVoiceInput;context.VoiceInputError=voice.VoiceInputError;context.Sheet='Sheet';context.speechLang=()=> 'zh-CN';context.useVoiceCallRecords=()=>({messages:[],loading:false,hasOlder:false,loadOlder:async()=>{},error:'',retry:async()=>{}})
 context.useMemoryDraft=()=>({value:undefined,change(){},complete(){}})
 context.serviceVoiceMessagesEnabled = remote.serviceVoiceMessagesEnabled === true
 context.useServiceChatVoices = () => ({messages: []})
 context.useDirectVoice = () => ({active: false, open: () => remote.openVoice?.()})
 context.localChat = false
 context.splitModels = false
 const component=vm.runInContext(code+'\n({TalkTab,Bubble,ChatReadNotice})',context)
 context.EncounterChatTurn='EncounterChatTurn';context.useEncounterChat=()=>remote.encounterChat??{ask:()=> 'pass',canAsk:()=>false,close(){}}
 return {render(props){si=ri=ei=0;const tree=component.TalkTab(props);while(queued.length)queued.shift()();return tree},bubble(props){si=ri=ei=0;return component.Bubble(props)},get draft(){return draft},set draft(v){draft=v},get writes(){return writes},get templateCalls(){return templateCalls},timers}
}
const props=()=>({person:{id:1,serverId:'synthetic',name:'合成TA',world:'courtyard',memories:[]},neighbors:[],draftOwner:'account.synthetic',serviceAccount:true,serviceConversation:{},overlayRoot:{current:null},onUpdate(){throw Error('local person update')},onPersist(){throw Error('local transcript write')},onLetter(){},onGather(){},onGift(){},onProfile(){},onEcho(){}})
const remoteState=()=>({historyState:'ready',conversationId:'bound-service-conversation',messages:[],loading:false,sending:false,typing:false,feedback:null,clearFeedback(){},readPhoto:async()=>{},sendPhoto:async()=>false})

test('original recording is separate from dictation and limited to enabled direct chats', () => {
 for (const state of ['disabled','branch','unbound','direct']) {
  let opened = 0
  const remote = { ...remoteState(), serviceVoiceMessagesEnabled: state !== 'disabled', openVoice: () => { opened++ } }
  if (state === 'unbound') remote.conversationId = undefined
  const p = props()
  if (state === 'branch') p.serviceConversation.storyBranchId = 'story'
  const h = harness(remote)
  const nodes = all(h.render(p))
  assert.ok(nodes.some(n => n.props?.['aria-label'] === 'talk.voiceMode'))
  nodes.find(n => n.props?.['aria-label'] === 'talk.more').props.onClick()
  const action = all(h.render(p)).find(n => n.type === 'button' && n.props.key === 'voiceMessage')
  assert.equal(!!action, state === 'direct')
  action?.props.onClick()
  assert.equal(opened, state === 'direct' ? 1 : 0)
 }
})

test('journal turns stay outside ordinary sends, including while a source is loading',async()=>{
 const sent=[],recalled=[]
 const remote={...remoteState(),send:async text=>{sent.push(text);return false},
   encounterChat:{ask(text){recalled.push(text);return text==='后来呢'?'wait':'accepted'},close(){}}}
 const h=harness(remote),p=props(),submit=()=>all(h.render(p)).find(n=>n.props?.['aria-label']==='talk.send').props.onClick()
 h.draft='最近遇见谁了';submit();assert.equal(h.draft,'')
 h.draft='后来呢';submit();assert.equal(h.draft,'后来呢')
 remote.pendingText='原先的待确认消息';submit();await settle()
 assert.deepEqual(recalled,['最近遇见谁了','后来呢']);assert.deepEqual(sent,['原先的待确认消息']);assert.equal(h.writes,0)
})

test('reply failure stays next to the composer and clears when a new message is edited', () => {
 const text = '消息已保存，TA 暂时无法回复。'
 const remote = { ...remoteState(), feedback: { id: 1, text, placement: 'composer' }, clearFeedback() { this.feedback = null } }
 const h = harness(remote, 'zh-CN', true), p = props()
 h.render(p)
 const elements = all(h.render(p))
 const status = elements.find(node => node.props?.id === 'chat-composer-status')
 const input = elements.find(node => node.type === 'textarea')
 assert.equal(status.props.role, 'status')
 assert.equal(status.props.children.join(''), text)
 assert.equal(input.props['aria-describedby'], status.props.id)
 assert(!elements.some(node => node.type === 'Toast'))
 assert.equal(h.timers.length, 0)
 input.props.onChange({ target: { value: '下一条消息' } })
 assert.equal(h.draft, '下一条消息')
 assert(!all(h.render(p)).some(node => node.props?.id === status.props.id))
})

test('original photo and camera inputs send only the first file without caption or preview and keep the text draft on success and failure',async()=>{
 const remote=remoteState(),sent=[],h=harness(remote),p=props();let accepted=false
 remote.sendPhoto=async file=>{sent.push(file);return accepted}
 let tree=h.render(p),inputs=all(tree).filter(node=>node.type==='input'&&node.props.type==='file');assert.equal(inputs.length,2);assert(inputs.every(node=>!node.props.multiple));assert.equal(inputs[1].props.capture,'environment')
 const a={name:'first'},b={name:'second'},event={target:{files:[a,b],value:'selected'}}
 inputs[0].props.onChange(event);await settle();assert.equal(event.target.value,'');assert.equal(sent[0],a);assert.equal(h.draft,'保留的文字草稿');assert.equal(h.writes,0);assert.equal(h.templateCalls,0)
 accepted=true;tree=h.render(p);inputs=all(tree).filter(node=>node.type==='input'&&node.props.type==='file');inputs[1].props.onChange({target:{files:[b],value:'camera'}});await settle();assert.equal(sent[1],b);assert.equal(h.draft,'保留的文字草稿');assert.equal(h.writes,0);assert.equal(h.templateCalls,0);assert.equal(h.timers.length,0)
 inputs[0].props.onChange({target:{files:[],value:''}});await settle();assert.equal(sent.length,2)
})

test('the existing Photos action retries a pending intent without opening a new picker or requiring a new control',async()=>{
 const sent=[],remote={...remoteState(),pendingPhoto:true,sendPhoto:async file=>{sent.push(file);return true}},h=harness(remote),p=props();h.draft=''
 let tree=h.render(p);all(tree).find(n=>n.type==='button'&&n.props['aria-label']==='talk.more').props.onClick();tree=h.render(p)
 const action=all(tree).find(n=>n.type==='button'&&n.props.key==='photo');assert(action);action.props.onClick();await settle();assert.equal(sent.length,1);assert.equal(sent[0],undefined);assert.equal(h.writes,0)
})

test('only a missing original offers file selection and neither control can act during sending',async()=>{
 for(const lang of ['zh-CN','en']){
  let stopped=0;const remote={...remoteState(),pendingPhoto:true,photoNeedsSelection:true,stopPhotoRetry:async()=>{stopped++;return true}},h=harness(remote,lang),p=props()
  let tree=h.render(p),buttons=all(tree).filter(n=>n.type==='button'),retry=buttons.find(n=>(n.props.children??[]).join('')===(lang==='en'?'Choose original photo again':'重选原照片')),stop=buttons.find(n=>(n.props.children??[]).join('')===(lang==='en'?'Stop retrying this photo':'停止重试这张照片'))
  assert(retry&&stop);assert.equal(retry.props.disabled,false);assert.equal(stop.props.disabled,false)
  await stop.props.onClick();assert.equal(stopped,1);assert.equal(h.draft,'保留的文字草稿')
  remote.sending=true;tree=h.render(p);buttons=all(tree).filter(n=>n.type==='button');const disabled=buttons.filter(n=>[lang==='en'?'Choose original photo again':'重选原照片',lang==='en'?'Stop retrying this photo':'停止重试这张照片'].includes((n.props.children??[]).join('')));assert(disabled.every(n=>n.props.disabled));for(const control of disabled)await control.props.onClick();assert.equal(stopped,1)
  remote.sending=false;remote.photoNeedsSelection=false
  assert(!all(h.render(p)).some(n=>[lang==='en'?'Choose original photo again':'重选原照片',lang==='en'?'Stop retrying this photo':'停止重试这张照片'].includes((n.props?.children??[]).join(''))))
  remote.pendingPhoto=false;assert(!all(h.render(p)).some(n=>n.props?.className==='chat-photo-recovery'))
 }
})

test('a reopened unconfirmed photo has an explicit retry without touching the text draft or bypassing moderation',async()=>{
 for(const lang of ['zh-CN','en']){
  let continued=0
  const remote={...remoteState(),pendingPhoto:true,sendPhoto:async()=>{continued++;return false}}
  const h=harness(remote,lang),p=props()
  const find=label=>all(h.render(p)).find(n=>n.type==='button'&&(n.props.children??[]).join('')===label)
  const label=lang==='en'?'Continue sending this photo':'继续发送这张照片'
  const review=lang==='en'?'Check review and continue sending':'查看审核并继续发送'
  const retry=find(label)
  assert(retry);assert.equal(continued,0)
  await retry.props.onClick();assert.equal(continued,1)
  remote.sending=true;assert(!find(label))
  remote.sending=false
  for(const code of ['MEDIA_REVIEW_PENDING','CONTENT_REJECTED','AUTHORIZATION_CHANGED']){
   remote.photoReviewCode=code;assert(!find(review));assert(!find(label))
  }
  remote.photoReviewCode='MEDIA_REVIEW_UNAVAILABLE';await find(review).props.onClick()
  assert.equal(continued,2);assert.equal(h.draft,'保留的文字草稿');assert.equal(h.writes,0)
 }
})

test('a native photo with unavailable original and ready media has a real local-stop control without a misleading reselect action',async()=>{
 let stopped=0;const remote={...remoteState(),pendingPhoto:true,photoNeedsSelection:false,photoCaptureMissing:true,stopPhotoRetry:async()=>{stopped++;return true}},h=harness(remote),tree=h.render(props())
 const controls=all(tree).filter(n=>n.type==='button'),stop=controls.find(n=>(n.props.children??[]).join('')==='停止重试这张照片')
 assert(stop);assert(!controls.some(n=>(n.props.children??[]).join('')==='重选原照片'));await stop.props.onClick();assert.equal(stopped,1);assert.equal(h.draft,'保留的文字草稿')
})

test('consuming a capture navigation does not cancel its asynchronous send, and a later explicit continuation retries the same operation',async()=>{
 let resolve,completed=0;const wait=new Promise(r=>resolve=r),calls=[],consumed=[],remote={...remoteState(),resumeCapture:async operation=>{calls.push(operation);await wait;completed++;return false}},h=harness(remote,'zh-CN',true),p=props(),operation='same-server-operation'
 p.serviceConversation={accountId:'account',sessionId:'session',personId:'synthetic',chatCapture:{}};p.captureOperationId=operation;p.captureRequestId='request-one';p.onCaptureConsumed=id=>consumed.push(id)
 h.render(p);h.render(p);assert.deepEqual(calls,[operation]);assert.deepEqual(consumed,['request-one'])
 p.captureOperationId=undefined;p.captureRequestId=undefined;h.render(p);resolve();await settle();assert.equal(completed,1)
 p.captureOperationId=operation;p.captureRequestId='request-two';h.render(p);await settle();assert.deepEqual(calls,[operation,operation]);assert.equal(completed,2)
 p.captureRequestId='request-three';h.render(p);h.render(p);await settle();assert.deepEqual(calls,[operation,operation,operation]);assert.deepEqual(consumed,['request-one','request-two','request-three']);assert.equal(completed,3);assert.equal(h.writes,0);assert.equal(h.draft,'保留的文字草稿')
})

test('a continuation waits for the actual bound conversation even when its first-render loading flag is false',async()=>{
 const calls=[],consumed=[],remote={...remoteState(),conversationId:undefined,resumeCapture:async op=>{calls.push(op);return true}},h=harness(remote,'zh-CN',true),p=props()
 p.serviceConversation={accountId:'account',sessionId:'session',personId:'synthetic',chatCapture:{}};p.captureOperationId='original-operation';p.captureRequestId='one-ui-request';p.onCaptureConsumed=id=>consumed.push(id)
 h.render(p);h.render(p);assert.equal(calls.length,0);assert.equal(consumed.length,0)
 remote.conversationId='confirmed-original-conversation';h.render(p);h.render(p);await settle();assert.deepEqual(calls,['original-operation']);assert.deepEqual(consumed,['one-ui-request'])
})

test('suggested opening lines are editable drafts and a correction is sent only on explicit send',async()=>{
 const sent=[],h=harness({...remoteState(),send:async(text,mode)=>{sent.push({text,mode});return true}}),p=props();h.draft=''
 const suggested=all(h.render(p)).find(n=>n.type==='button'&&n.props.children.includes('今天有点想你。'))
 suggested.props.onClick()
 assert.deepEqual(sent,[]);assert.equal(h.draft,'今天有点想你。')
 const editor=all(h.render(p)).find(n=>n.type==='textarea')
 editor.props.onChange({target:{value:'今天路过你喜欢的公园。'}})
 all(h.render(p)).find(n=>n.props?.['aria-label']==='talk.send').props.onClick()
 await settle();assert.deepEqual(sent,[{text:'今天路过你喜欢的公园。',mode:'typed'}]);assert.equal(h.draft,'')
})

test('keeping a personal message writes its exact words and verified source to the current person without an AI request',async()=>{
 const source={id:45,serverId:'private-message',serverVersion:3,kind:'me',text:'外婆总把鱼留给我。',time:'10:00'}
 const h=harness({...remoteState(),messages:[source]}),p=props(),writes=[]
 p.memoryService={save:async(...args)=>{writes.push(args);return{id:7,title:'合成记忆',body:source.text}}}
 const row=all(h.render(p)).find(n=>n.props?.onKeepOriginal)
 const first=row.props.onKeepOriginal(source);const second=row.props.onKeepOriginal(source)
 await Promise.all([first,second])
 assert.equal(writes.length,1);const [person,original,ref]=writes[0]
 assert.equal(person,p.person.serverId);assert.equal(original.title,source.text);assert.equal(original.body,source.text)
 assert.equal(ref.sourceMessageId,source.serverId);assert.equal(ref.sourceMessageVersion,source.serverVersion)
 p.person.memories=[{id:7,source:{kind:'message',messageId:source.serverId},body:source.text}]
 await all(h.render(p)).find(n=>n.props?.onKeepOriginal).props.onKeepOriginal(source)
 assert.equal(writes.length,1)
})

test('deleting opens a reversible inline decision before the first actual delete',()=>{
 const removed=[],h=harness(remoteState()),p={m:{id:7,kind:'me',text:'合成回忆',time:'10:00'},selected:true,onDelete:id=>removed.push(id),onKeepOriginal(){}}
 const action=tree=>all(tree).find(n=>n.type==='Act'&&n.props.label==='talk.delete')
 const button=(tree,name)=>all(tree).find(n=>n.type==='button'&&n.props.children.includes(name))
 action(h.bubble(p)).props.onClick();assert.deepEqual(removed,[])
 let focused=false
 const currentTarget={closest(selector){
  assert.equal(selector,'.chat-message-actions')
  return {querySelector(name){
   assert.equal(name,'[data-context-close]')
   return {focus(options){focused=options.preventScroll}}
  }}
 }}
 button(h.bubble(p),'common.cancel').props.onClick({currentTarget})
 assert.deepEqual(removed,[]);assert.equal(focused,true)
 action(h.bubble(p)).props.onClick();button(h.bubble(p),'talk.delete').props.onClick()
 assert.deepEqual(removed,[7])
})

test('private photo bubble keeps original remove affordance and vision text cannot become a treasure',()=>{
 const h=harness(remoteState()),common={who:{name:'合成TA',world:'courtyard'},selected:true,onSelect(){},onSpeak(){},onCopy(){},onRemember(){},onDelete(){},readPhoto:async()=>{}}
 const photo=h.bubble({...common,m:{id:5,kind:'photo',time:'00:00',photo:{id:'media'}}});assert(all(photo).some(n=>n.type==='PrivatePhoto'));assert(!all(photo).some(n=>n.type==='img'));assert(all(photo).some(n=>n.type==='Act'&&n.props.label==='talk.delete'))
 const reply={id:6,kind:'him',text:'真实图片回复',time:'00:00',generationKind:'photo_reply',canSuggestMemory:false}
 assert(!all(h.bubble({...common,m:reply})).some(n=>n.type==='Act'&&n.props.label==='talk.remember'))
 assert(all(h.bubble({...common,m:{...reply,generationKind:undefined,canSuggestMemory:false}})).some(n=>n.type==='Act'&&n.props.label==='talk.remember'))
 for(const sourceDomain of ['virtual_action','virtual_context']){
  const virtual=all(h.bubble({...common,m:{...reply,generationKind:undefined,sourceDomain}}))
  assert(!virtual.some(n=>n.type==='Act'&&n.props.label==='talk.remember'));assert(virtual.some(n=>n.type==='Act'&&n.props.label==='talk.delete'))
 }
})

test('direct unknown sends restore and lock the original input and retry through the unchanged send control',async()=>{
 const sent=[],remote={...remoteState(),pendingText:'锁定的完整行动请求',send:async text=>{sent.push(text);return false}},h=harness(remote),p=props();h.draft=''
 let tree=h.render(p),field=all(tree).find(n=>n.type==='textarea'),send=all(tree).find(n=>n.type==='button'&&n.props['aria-label']==='talk.send')
 assert.equal(field.props.value,remote.pendingText);assert.equal(field.props.readOnly,true);assert.equal(send.props.disabled,false)
 send.props.onClick();await settle();assert.deepEqual(sent,[remote.pendingText]);assert.equal(h.writes,0);assert.equal(h.templateCalls,0)
 remote.sending=true;tree=h.render(p);assert.equal(all(tree).find(n=>n.props?.['aria-label']==='talk.send').props.disabled,true)
 remote.pendingText=undefined;remote.sending=false;h.draft='被明确拒绝后保留的草稿';tree=h.render(p);field=all(tree).find(n=>n.type==='textarea');assert.equal(field.props.readOnly,false);assert.equal(field.props.value,h.draft)
})
test('original hold control confirms browser recognition, inserts the final transcript after the typed draft and sends only on explicit tap',async()=>{
 let engine;class Recognition{constructor(){engine=this}start(){}stop(){}abort(){}result(text,isFinal){const item=[{transcript:text}];item.isFinal=isFinal;this.onresult({results:[item]})}}
 const sent=[],remote={...remoteState(),Recognition,send:async(text,mode)=>{sent.push({text,mode});return true}},h=harness(remote),p=props();let tree=h.render(p);all(tree).find(n=>n.props?.['aria-label']==='talk.voiceMode').props.onClick();tree=h.render(p);assert(all(tree).some(n=>n.type==='Sheet'));all(tree).find(n=>n.type==='Sheet').props.footer.props.onClick();tree=h.render(p);const hold=all(tree).find(n=>n.props?.onPointerDown);hold.props.onPointerDown({button:0,currentTarget:{setPointerCapture(){}},pointerId:1,clientY:200});engine.onstart();engine.result('临时识别',false);assert.equal(sent.length,0);hold.props.onPointerUp({pointerId:1});assert.equal(sent.length,0);engine.result('松手后最终识别',true);engine.onend();await settle();assert.deepEqual(sent,[]);assert.equal(h.draft,'保留的文字草稿\n松手后最终识别');tree=h.render(p);all(tree).find(n=>n.props?.['aria-label']==='talk.send').props.onClick();await settle();assert.deepEqual(sent,[{text:'保留的文字草稿\n松手后最终识别',mode:'transcribed'}]);assert.equal(h.draft,'');assert.equal(h.templateCalls,0);assert.equal(h.writes,0)
})
test('sliding up cancels before the next React render, so late browser speech never creates a message',async()=>{
 let engine;class Recognition{constructor(){engine=this}start(){}stop(){}abort(){}result(){const item=[{transcript:'迟到文字'}];item.isFinal=true;this.onresult({results:[item]})}}
 const sent=[],remote={...remoteState(),Recognition,send:async text=>{sent.push(text);return true}},h=harness(remote),p=props();let tree=h.render(p);all(tree).find(n=>n.props?.['aria-label']==='talk.voiceMode').props.onClick();tree=h.render(p);all(tree).find(n=>n.type==='Sheet').props.footer.props.onClick();tree=h.render(p);const hold=all(tree).find(n=>n.props?.onPointerDown);hold.props.onPointerDown({button:0,currentTarget:{setPointerCapture(){}},pointerId:1,clientY:200});hold.props.onPointerMove({pointerId:1,clientY:0});hold.props.onPointerUp({pointerId:1});engine.result();engine.onend();await settle();assert.equal(sent.length,0);assert.equal(h.draft,'保留的文字草稿')
})
test('speech service network failure keeps the draft and offers typing without claiming a microphone permission failure',async()=>{
 for(const lang of ['zh-CN','en']){
  let engine;class Recognition{constructor(){engine=this}start(){}stop(){}abort(){}}
  const sent=[],remote={...remoteState(),Recognition,send:async text=>{sent.push(text);return true}},h=harness(remote,lang),p=props();let tree=h.render(p)
  all(tree).find(n=>n.props?.['aria-label']==='talk.voiceMode').props.onClick();tree=h.render(p);all(tree).find(n=>n.type==='Sheet').props.footer.props.onClick();tree=h.render(p)
  const hold=all(tree).find(n=>n.props?.onPointerDown);hold.props.onPointerDown({button:0,currentTarget:{setPointerCapture(){}},pointerId:1,clientY:200});engine.onstart();engine.onerror({error:'network'});engine.onend();hold.props.onPointerUp({pointerId:1});await settle();tree=h.render(p)
  const feedback=all(tree).find(n=>n.props?.id==='chat-composer-status').props.children.join('')
  assert.match(feedback,lang==='en'?/speech recognition service.*not be reached/i:/语音识别服务.*连不上/);assert.match(feedback,lang==='en'?/nothing was sent/i:/没有发送/);assert.match(feedback,lang==='en'?/type your message/i:/直接打字/);assert.doesNotMatch(feedback,/麦克风|microphone/i)
  assert.equal(sent.length,0);assert.equal(h.draft,'保留的文字草稿');assert.equal(h.writes,0);assert.equal(h.templateCalls,0);assert.equal(all(tree).find(n=>n.props?.onPointerDown).props['aria-busy'],false)
 }
})
test('retrying a pending transcript through the keyboard control preserves the separate handwritten draft',async()=>{const calls=[],remote={...remoteState(),pendingText:'待核转写',pendingInputMode:'transcribed',send:async(text,mode)=>{calls.push({text,mode});return true}},h=harness(remote),p=props(),tree=h.render(p);assert.equal(all(tree).find(n=>n.type==='textarea').props.value,'待核转写');all(tree).find(n=>n.props?.['aria-label']==='talk.send').props.onClick();await settle();assert.deepEqual(calls,[{text:'待核转写',mode:'transcribed'}]);assert.equal(h.draft,'保留的文字草稿')})


test('profile call routes open distinct reminder settings with the verified session and an explicit photo preview',()=>{
 for(const mode of ['voice','video']){
  const remote=remoteState(),h=harness(remote),p=props()
  p.startCall=mode;p.serviceConversation={accountId:'account-id',sessionId:'session-id',personId:'synthetic',onUnauthorized(){}}
  if (mode === 'video') p.person.avatar = 'data:image/png;base64,AA=='
  const tree=all(h.render(p)),reminder=tree.find(n=>n.type==='CallInterestSheet')
  assert.ok(reminder);assert.equal(reminder.props.kind,mode);assert.equal(reminder.props.context.sessionId,'session-id')
  assert.equal(tree.some(n=>n.type==='CallOverlay'),false)
  if(mode==='video'){
   reminder.props.onPhotoPreview()
   const preview=all(h.render(p)).find(n=>n.type==='CallOverlay')
   assert.equal(preview.props.mode,'video');assert.equal(preview.props.serviceAccount,true);assert.equal(preview.props.voiceService,undefined)
   preview.props.onClose()
   assert.ok(all(h.render(p)).some(n=>n.type==='CallInterestSheet'))
  }else assert.equal(reminder.props.onPhotoPreview,undefined)
  reminder.props.onOpenVoice(false)
  const primer=all(h.render(p)).find(n=>n.type==='CallOverlay')
  assert.equal(primer.props.mode,'voice')
  assert.equal(primer.props.serviceAccount,true)
  assert.equal(primer.props.voiceService.personId,p.person.serverId)
  assert.equal(primer.props.voiceService.sessionId,p.serviceConversation.sessionId)
  assert.equal(primer.props.voiceService.conversationId,remote.conversationId)
  primer.props.onEnd(4)
  const other={...p,serviceConversation:{...p.serviceConversation,sessionId:'different'}}
  assert.equal(all(h.render(other)).some(n=>n.type==='CallOverlay'),false)
  primer.props.onClose()
  assert.equal(all(h.render(p)).some(n=>['CallOverlay','CallInterestSheet'].includes(n.type)),false)
  assert.equal(h.writes,0)
 }
 const photoFree=harness(remoteState()),noPhoto=props();noPhoto.startCall='video';assert.equal(all(photoFree.render(noPhoto)).find(n=>n.type==='CallInterestSheet').props.onPhotoPreview,undefined)
 const h=harness(remoteState()),p=props();p.startCall='voice';p.serviceConversation.storyBranchId='unselected-branch-extension'
 assert.equal(all(h.render(p)).some(n=>['CallOverlay','CallInterestSheet'].includes(n.type)),false)
})

test('keyboard dictation and tap-to-speak both leave a reviewable draft', async () => {
  for (const input of ['keyboard', 'tap']) {
    let engine
    class Recognition {
      constructor() { engine = this }
      start() {}
      stop() {
        const segment = [{ transcript: '校对样句' }]
        segment.isFinal = true
        this.onresult({ results: [segment] })
        this.onend()
      }
      abort() {}
    }
    const h = harness({ ...remoteState(), Recognition }), p = props()
    const nodes = () => all(h.render(p))
    nodes().find(n => n.props?.['aria-label'] === 'talk.voiceMode').props.onClick()
    nodes().find(n => n.type === 'Sheet').props.footer.props.onClick()
    const hold = nodes().find(n => n.props?.onPointerDown)
    const toggle = () => nodes().find(n => n.type === 'button' && n.props?.['aria-pressed'] !== undefined && n.props.children?.some(v => v === '点按说话' || v === '结束'))
    const space = { key: ' ', repeat: false, preventDefault() {} }
    if (input === 'keyboard') hold.props.onKeyDown(space)
    else toggle().props.onClick()
    engine.onstart()
    assert.equal(h.draft, '保留的文字草稿')
    if (input === 'keyboard') hold.props.onKeyUp(space)
    else toggle().props.onClick()
    await settle()
    assert.equal(h.draft, '保留的文字草稿\n校对样句')
    assert.equal(h.writes, 0)
  }
})

test('a paused chat shows one inline recheck while preserving the editable draft in both languages',()=>{
 for(const lang of ['zh-CN','en']){
  let checks=0
  const remote={...remoteState(),replyNotice:{checking:false,failed:false,draftOnly:()=>true,recheck(){checks++}}}
  const h=harness(remote,lang),tree=all(h.render(props())),notice=tree.find(n=>n.props?.id==='chat-reply-availability')
  assert.ok(notice);assert.equal(tree.find(n=>n.type==='textarea').props['aria-describedby'],notice.props.id)
  const refresh=all(notice).find(n=>n.type==='button')
  assert.equal(tree.some(n=>n.props?.['aria-label']==='talk.send'),false)
  assert.ok(tree.some(n=>n.props?.['aria-label']==='talk.more'))
  assert.equal(refresh.props.children.join(''),lang==='en'?'Check again':'重新检查')
  refresh.props.onClick();assert.equal(checks,1);assert.equal(h.draft,'保留的文字草稿');assert.equal(h.writes,0)
 }
})

test('photo review uses the existing recovery area without losing text or presenting original-file selection as a review bypass',async()=>{
 for(const lang of ['zh-CN','en'])for(const code of ['MEDIA_REVIEW_PENDING','MEDIA_REVIEW_UNAVAILABLE','CONTENT_REJECTED']){
  let stopped=0;const remote={...remoteState(),pendingPhoto:true,photoReviewCode:code,stopPhotoRetry:async()=>{stopped++;return true}},h=harness(remote,lang),p=props()
  const tree=all(h.render(p)),area=tree.find(n=>n.props?.className==='chat-photo-recovery')
  assert(area);assert.equal(area.props.role,'status');assert(!tree.some(n=>n.type==='button'&&(n.props.children??[]).join('')===(lang==='en'?'Choose original photo again':'重选原照片')))
  const actions={MEDIA_REVIEW_PENDING:['取消发送','Cancel sending'],MEDIA_REVIEW_UNAVAILABLE:['停止重试这张照片','Stop retrying this photo'],CONTENT_REJECTED:['移除照片','Remove photo']}
  const text=all(area).find(n=>n.type==='p').props.children.join('')
  if(code==='MEDIA_REVIEW_PENDING')assert.match(text,/自动发送|send here once approved/)
  if(code==='CONTENT_REJECTED')assert.match(text,/换一张|choose another/)
  const stop=tree.find(n=>n.type==='button'&&(n.props.children??[]).join('')===actions[code][lang==='en'?1:0])
  assert(stop);await stop.props.onClick();assert.equal(stopped,1);assert.equal(h.draft,'保留的文字草稿');assert.equal(h.writes,0);assert.equal(h.templateCalls,0)
 }
})

test('sending a photo shows an inline preview with its real status, independent of messages and text drafts',()=>{
 for(const lang of ['zh-CN','en']){
  const remote={...remoteState(),pendingPhoto:true,photoSending:true,sending:true,photoPreview:'blob:synthetic'}
  const h=harness(remote,lang),p=props()
  const area=()=>all(h.render(p)).find(item=>item.props?.className==='chat-photo-recovery')
  const status=()=>all(area()).find(item=>item.type==='p').props.children.join('')
  const preview=()=>all(area()).find(item=>item.type==='img')
  assert.equal(preview().props.src,remote.photoPreview)
  assert.equal(status(),lang==='en'?'Sending photo…':'正在发送照片…')
  assert.equal(all(area()).some(item=>item.type==='button'),false)
  remote.photoSending=false;remote.sending=false
  assert.match(status(),/还没确认|unconfirmed/);assert.ok(preview())
  remote.photoReviewCode='MEDIA_REVIEW_PENDING'
  assert.match(status(),/自动发送|once approved/);assert.ok(preview())
  remote.photoPreview=undefined
  assert.equal(preview(),undefined);assert.ok(area())
  remote.pendingPhoto=false
  assert.equal(area(),undefined);assert.equal(h.draft,'保留的文字草稿')
  assert.equal(h.writes,0);assert.equal(h.templateCalls,0)
 }
})

test('declining a new photo or the native camera keeps the text and never launches capture or upload', async()=>{
 const asks=[],remote={...remoteState(),requestPermission:async feature=>{asks.push(feature)},
  sendPhoto:async()=>assert.fail('no upload'),takePhoto:async()=>assert.fail('no capture')}
 const h=harness(remote),p=props()
 p.serviceConversation.chatCapture={}
 const input=all(h.render(p)).find(n=>n.type==='input'&&n.props.type==='file')
 input.props.onChange({target:{files:[{name:'local'}],value:'picked'}});await settle()
 all(h.render(p)).find(n=>n.type==='button'&&n.props['aria-label']==='talk.more').props.onClick()
 all(h.render(p)).find(n=>n.type==='button'&&n.props.key==='camera').props.onClick();await settle()
 assert.deepEqual(asks,['chatPhoto','chatCamera'])
 assert.equal(h.draft,'保留的文字草稿')
 assert.equal(h.writes,0)
})

test('opening suggestions require a confirmed empty thread, with no read problem or earlier reply',()=>{
 for (const state of ['checking','reconnecting','permission','restricted','reauth','unavailable','ready']) {
   const remote={...remoteState(),historyState:state,historyPaused:['permission','restricted','reauth','unavailable'].includes(state)}
   const h=harness(remote);h.draft=''
   const suggested=()=>all(h.render(props())).some(n=>n.props?.children?.includes('今天有点想你。'))
   assert.equal(suggested(),state==='ready',state)
   remote.messages=[{id:1,kind:'him',text:'历史'}]
   assert.equal(suggested(),false,state)
 }
})

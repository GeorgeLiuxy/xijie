import assert from 'node:assert/strict'
import {test} from 'node:test'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import WebSocket,{WebSocketServer} from 'ws'
import {OpenAIRealtimeVoice} from '../dist/voice-provider.js'

test('an explicit conversations purpose restriction blocks live voice before connection',t=>{
 const key='MODEL_ALLOWED_PURPOSES',prior=process.env[key]
 t.after(()=>{if(prior===undefined)delete process.env[key];else process.env[key]=prior})
 process.env[key]='text_reply,letter_reply'
 const provider=new OpenAIRealtimeVoice({enabled:true,model:'synthetic',maxSeconds:60},()=>assert.fail('provider opened'))
 assert.throws(()=>provider.available(randomUUID()),{code:'VOICE_CALLS_DISABLED'})
})

test('actual Realtime WebSocket wire uses an official private connection, waits for configuration authority and streams only audio/transient captions',async()=>{
 const vars=['NODE_ENV','MODEL_BASE_URL','MODEL_API_KEY','MODEL_EXECUTION_ENABLED','MODEL_ALLOWED_ACCOUNT_IDS','MODEL_API_KEY_FILE'],old=Object.fromEntries(vars.map(k=>[k,process.env[k]])),accountId=randomUUID(),peer=new WebSocketServer({host:'127.0.0.1',port:0}),requests=[],audio=[],captions=[],failures=[]
 const until=async predicate=>{for(let i=0;i<300;i++){if(predicate())return;await new Promise(r=>setTimeout(r,10))}throw Error('Expected wire event was not observed')};let initializing=false;let transport,upstream,release,readyResolve;const authority=new Promise(r=>release=r),ready=new Promise(r=>readyResolve=r)
 try{
  Object.assign(process.env,{NODE_ENV:'test',MODEL_BASE_URL:'https://api.openai.com/v1',MODEL_API_KEY:'synthetic-private-key',MODEL_EXECUTION_ENABLED:'true',MODEL_ALLOWED_ACCOUNT_IDS:accountId});delete process.env.MODEL_API_KEY_FILE
  await once(peer,'listening');const local='ws://127.0.0.1:'+peer.address().port
  peer.on('connection',(socket,request)=>{upstream=socket;assert.equal(request.headers.authorization,'Bearer synthetic-private-key');socket.send(JSON.stringify({type:'session.created',session:{id:'sess_synthetic_voice'}}));socket.on('message',raw=>{const event=JSON.parse(raw.toString());requests.push(event);if(event.type==='session.update'){socket.send(JSON.stringify({type:'session.updated',session:{...event.session,id:'sess_synthetic_voice'}}));socket.send(JSON.stringify({type:'response.output_audio.delta',delta:Buffer.from([1,0,2,0]).toString('base64')}))}})})
  const provider=new OpenAIRealtimeVoice({enabled:true,maxSeconds:60,model:'gpt-realtime-2.1'},(url,options)=>{assert.equal(url,'wss://api.openai.com/v1/realtime?model=gpt-realtime-2.1');assert.equal(options.followRedirects,false);assert.equal(options.perMessageDeflate,false);return new WebSocket(local,options)})
  assert.throws(()=>provider.available(randomUUID()),{code:'VOICE_CALL_PERMISSION_REQUIRED'})
  transport=provider.connect({accountId,person:{displayName:'Synthetic voice character',relationship:'friend',calledMe:'Traveler',story:'User-provided synthetic story',personality:['patient'],life:['synthetic biography'],unknowns:['birthplace'],conversationTone:'witty',voiceTimbre:'bright',photos:['PRIVATE_PHOTO_SENTINEL'],voiceSample:'PRIVATE_VOICE_SENTINEL',accountId:'PRIVATE_OWNER_SENTINEL'}},{ready:async source=>{assert.equal(source.sessionId,'sess_synthetic_voice');assert.equal(source.voice,'coral');initializing=true;await authority;readyResolve()},audio:bytes=>audio.push(bytes),speech:()=>{},caption:(text,id)=>captions.push({text,id}),closed:()=>{},failed:code=>failures.push(code)})
  await until(()=>initializing);await new Promise(r=>setImmediate(r));assert.equal(audio.length,0,'no provider audio crosses the unconfirmed authority boundary');assert.equal(requests[0].type,'session.update');const encoded=JSON.stringify(requests[0]);for(const secret of ['PRIVATE_PHOTO_SENTINEL','PRIVATE_VOICE_SENTINEL','PRIVATE_OWNER_SENTINEL','synthetic-private-key'])assert.equal(encoded.includes(secret),false)
  assert.ok(encoded.includes('witty'));assert.ok(encoded.includes('unknownsToExploreNotFacts'));assert.equal(requests[0].session.audio.input.transcription,null);assert.equal(requests[0].session.audio.output.voice,'coral');assert.deepEqual(requests[0].session.tools,[]);assert.equal(requests[0].session.store,undefined)
  const instructions=requests[0].session.instructions
  assert.match(instructions,/本通电话已说的话/u);assert.match(instructions,/分清用户明说的感受/u)
  assert.match(instructions,/没有旧聊天/u);assert.match(instructions,/每次至多三句话/u)
  assert.doesNotMatch(instructions,/lifeContinuity|worldEvents|earlierTurnCount/u)
  release();await ready;await until(()=>requests.some(r=>r.type==='response.create'));transport.audio(Buffer.from([3,0,4,0]));upstream.send(JSON.stringify({type:'response.output_audio.delta',delta:Buffer.from([5,0,6,0]).toString('base64')}));upstream.send(JSON.stringify({type:'response.output_audio_transcript.delta',delta:'Actual transient caption',response_id:'resp_synthetic'}));await until(()=>audio.length===1&&captions.length===1&&requests.some(r=>r.type==='input_audio_buffer.append'));assert.deepEqual(audio,[Buffer.from([5,0,6,0])]);assert.equal(requests.some(r=>r.type==='input_audio_buffer.append'),true);assert.deepEqual(captions,[{text:'Actual transient caption',id:'resp_synthetic'}]);assert.deepEqual(failures,[])
  transport.interrupt();await until(()=>requests.some(r=>r.type==='response.cancel'));assert.equal(requests.some(r=>r.type==='response.cancel'),true)
 }finally{release?.();transport?.close();for(const socket of peer.clients)socket.terminate();await new Promise(r=>peer.close(r));for(const[k,v]of Object.entries(old))v===undefined?delete process.env[k]:process.env[k]=v}
})

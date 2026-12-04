import {createHash} from 'node:crypto'

type Episode = {id:string; worldId:string; worldVersion:number; occurredAt:string; summary:string; memory:string}
type Scene = {world:{id:string};worldVersion:number}

// Recognise a repeated main action even when the model changes its wording.
// The summary describes this episode; its recollection can mention entirely different earlier actions.
const actions = {
  shape: /折(?:叠|起|成|出|了)|摆(?:出|成)|拼(?:成|出)|编织|比画|\b(?:fold(?:ed|ing)?|arrang(?:ed|ing)|weav(?:e|ing))\b/iu,
  draw: /画(?:了|出|起|线|个|下|成)|素描|描(?:摹|画|了|出)|勾勒|\b(?:sketch(?:ed|ing)?|draw(?:ing)?|drew|trac(?:ed|ing))\b/iu,
  sing: /哼(?:唱|起|了|出)|唱(?:歌|了|出)|打.{0,4}拍子|\b(?:hum(?:med|ming)?|sang|sing(?:ing)?|tapp?ed a rhythm)\b/iu,
  words: /起.{0,3}名字|编.{0,4}(?:句|故事)|念(?:出|了)|取.{0,3}名|\b(?:nam(?:e|ed|ing)|recit(?:e|ed)|invented a line)\b/iu,
  listen: /听|聆听|侧耳|辨.{0,8}[声音响]|[声音响].{0,8}(?:短|长|久|分辨)|\b(?:listen(?:ed|ing)?|hear(?:d|ing)?|heard|sound(?:s|ed)?|rustl(?:e|ing))\b/iu,
  walk: /散步|散.{0,2}步|漫步|踱|溜达|走(?:了|过|到|完|动|走|回|一圈|了会)|兜.{0,2}圈|转.{0,2}圈|绕(?:行|了|着|过|回)|沿.{0,12}[走行]|\b(?:walk(?:ed|ing)?|stroll(?:ed|ing)?|wander(?:ed|ing)?|pace[ds]?|ambl(?:e|ed)|took a lap)\b/iu,
  watch: /观察|注视|端详|凝望|盯着|看(?:着|了|见)|\b(?:watch(?:ed|ing)?|observ(?:e|ed|ing)|gaz(?:e|ed|ing))\b/iu,
}
function actionText(summary:string) {
  const clauses=summary.normalize('NFKC').toLowerCase().split(/改为|转而|改去|改成|instead (?:of [^,.]{1,50},\s*|decided to )/iu)
  return clauses.at(-1)!.replace(/(?:没再|不再|没有|不去|没去)(?:听|看|走|绕|观察|散步)[^，,。;；]{0,24}[，,。;；]/gu,'')
}
function mainAction(summary:string) {
  const text=actionText(summary)
  return (Object.keys(actions) as (keyof typeof actions)[]).find(action=>actions[action].test(text))
}
function phrases(summary:string) {
  const text=actionText(summary).replace(/日光庭院|潮汐回廊|折光星屿|这一次|今天|这回|昨天/gu,'')
  const words=new Set<string>()
  for(const [word] of text.matchAll(/\p{Script=Han}+|[a-z]{3,}/gu)){
    if(/[a-z]/u.test(word))words.add(word)
    else for(let i=1;i<word.length;i++)words.add(word.slice(i-1,i+1))
  }
  return words
}
function sameAction(a:string,b:string) {
  const kind=mainAction(a),other=mainAction(b)
  if(kind&&other)return kind===other
  const x=phrases(a),y=phrases(b),shorter=Math.min(x.size,y.size)
  if(shorter<4)return actionText(a)===actionText(b)
  return [...x].filter(term=>y.has(term)).length/shorter>=0.62
}
export function recentLocalEpisodes(events:readonly Episode[],scene:Scene) {
  return events.filter(e=>e.worldId===scene.world.id&&e.worldVersion===scene.worldVersion)
    .sort((a,b)=>Date.parse(b.occurredAt)-Date.parse(a.occurredAt)||a.id.localeCompare(b.id))
}
export function wouldRepeatEpisode(summary:string,recent:readonly Episode[]) {
  return recent.length>=2 && sameAction(recent[0].summary,recent[1].summary) &&
    (sameAction(summary,recent[0].summary)||sameAction(summary,recent[1].summary))
}

const opportunities = [
  ['shape','若手边条件合适，动手试一个临时的小把戏，允许弄砸并收手。'],
  ['draw','用指尖在空中比出一个形状，发现不像时可改成别的，也可放弃。'],
  ['sing','自己试一段节奏或半句小调，合不合拍都算一次尝试。'],
  ['words','把刚想到的一个比喻说出口，若不贴切就换个说法或作罢。'],
  ['walk','若有适合走动的地方，试试另一种步幅或路线，也可以中途折返。'],
  ['watch','换个位置看看原先忽略的一处，没发现什么也可以收尾。'],
  ['rest','停下手里的尝试，换个舒服的姿势歇一会儿，允许今天平静过去。'],
] as const
export function offlineOpportunity(jobId:string,recent:readonly Episode[]) {
  const last=recent[0],repeat=recent.length>=2&&sameAction(last.summary,recent[1].summary)
  const lastKind=last&&mainAction(last.summary)
  // A retry sees the same choices; no fabricated occurrence or external model call is needed.
  const seed=[jobId,...recent.slice(0,2).map(e=>e.id)].join('/')
  const choices=opportunities.filter(([kind])=>kind!==lastKind)
    .map(([kind,hint])=>({hint,order:createHash('sha256').update(seed+'/'+kind).digest('hex')}))
    .sort((a,b)=>a.order.localeCompare(b.order)).slice(0,2).map(item=>item.hint)
  return {possibleDirections:choices,...(last?{previousEpisode:{did:last.summary,alreadyRecorded:last.memory},changeOfActionRequired:repeat}:{})}
}

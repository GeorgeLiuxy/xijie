import {chatEvidenceMatcher,chatEvidenceQuery,evidenceTerms,normalize} from './search.js'

const limit = 1200
export type ImportEdge = 'first'|'last'

// Only resolve a positional reference when the speaker identifies their latest
// import. “The last paragraph” by itself has no attached document in chat.
export function latestImportEdge(query:string):ImportEdge|'unspecified'|undefined {
  const value=normalize(query)
  if (/^(?:开头|首段|第一段|结尾|最后一段|末段)(?:呢|写了什么|是什么|说了什么)?$|^(?:(?:what does|what did) )?(?:the )?(?:first|last|final) paragraph(?: say)?$/u.test(value)) return 'unspecified'
  const first=/开头|首段|第一段|第一行|\b(?:beginning|opening|first (?:paragraph|line|section))\b/u.test(value)
  const last=/结尾|末尾|末段|最后一段|最后一行|\b(?:ending|end|last (?:paragraph|line|section)|final (?:paragraph|section))\b/u.test(value)
  if (first===last) return
  const document=/(?:刚(?:才|刚)?|最近|最新|上次)(?:我)?(?:导入|上传|添加)(?:的)?(?:那份|这份|那篇|这篇|那段|这段|一份)?(?:背景资料|背景|资料|材料|文件|文档|内容|记忆)|\b(?:(?:last|latest|recent|just) (?:uploaded|imported) (?:file|document|notes?|background)|(?:file|document|notes?|background)(?: that)? i (?:last|just|recently) (?:imported|uploaded)|(?:last|latest|most recent) import)\b/u
  if (!document.test(value)) return
  if (/(?:他|她|别人|同事|朋友|其他人)(?:们)?(?:刚|最近|上次)|(?:共享|投稿)(?:的)?(?:资料|文件)|\b(?:someone else|shared (?:file|document)|(?:his|her|their) (?:last|latest|most recent) import)\b/u.test(value)) return 'unspecified'
  return first?'first':'last'
}

const questionWords=new Set('what when where which how tell say said file document notes background'.split(' '))
const boundary=(char:string)=>/[\n\r。！？.!?]/u.test(char)
const sentences=new Intl.Segmenter('zh-CN',{granularity:'sentence'})
const words=new Intl.Segmenter('zh-CN',{granularity:'word'})
const wholeDocument=/全文|完整(?:的)?(?:原文|内容|材料)|(?:看|念|读|复述|引用).{0,12}原文|\b(?:full|entire|whole) (?:text|note|document|passage)\b/iu
const dependent=/^(?:它|这(?:个|件事|东西)|那里|那儿|这个地方|其(?:中|上|下)|\b(?:it|they|these|those|this|that|the latter)\b)/iu
const correction=/^(?:其实|更正|准确地说|确切地说|现在改|后来改|而是|也就是说|\b(?:actually|more precisely|correction|rather|instead)\b)/iu
const facets=[
  {ask:/哪[里儿]|什么地方|位置|地点|\bwhere\b/iu,answer:/放|存|藏|位于|在.{1,18}(?:里|内|旁|边|面|处|上|下)|\b(?:in|at|under|behind|beside|inside|on)\b/iu},
  {ask:/什么(?:名字|名)|叫什么|\b(?:name|named|called)\b/iu,answer:/叫|名为|取名|\b(?:name|named|called)\b/iu},
  {ask:/什么(?:形状|颜色)|\b(?:shape|colou?r)\b/iu,answer:/色|形|状|\b(?:shaped?|colou?red?)\b/iu},
]

// Each requested subject gets one excerpt. Coordinated questions can refer to
// separate facts in the same file, with unrelated sentences between them.
function requestedParts(query:string) {
  const parts:string[]=[]
  for(const clause of chatEvidenceQuery(query).split('，')) {
    let current=''
    for(const {segment} of words.segment(clause)) {
      if(/^(?:和|以及|and)$/iu.test(segment)) {if(current.trim())parts.push(current);current=''}
      else current+=segment
    }
    if(current.trim())parts.push(current)
  }
  return parts
}

function sourceSentences(body:string) {
  const result:string[]=[]
  for(const {segment} of sentences.segment(body)) {
    const text=segment.trim()
    if(!text)continue
    if(result.length && /\b(?:Dr|Mr|Mrs|Ms|Prof|St|e\.g|i\.e)\.$/iu.test(result[result.length-1])) result[result.length-1]+=' '+text
    else result.push(text)
  }
  return result
}

function matchingSentences(body:string,query:string) {
  const source=sourceSentences(body)
  if(source.length<=1)return
  const chosen=new Set<number>()
  for(const part of requestedParts(query)) {
    const match=chatEvidenceMatcher(part)
    const wanted=evidenceTerms(part).filter(word=>!questionWords.has(word))
    const facet=facets.find(item=>item.ask.test(part))
    let best=0,index=-1
    for(const [i,text] of source.entries()) {
      const normalized=normalize(text)
      const shared=wanted.filter(word=>normalized.includes(word)).length
      // A location question can legitimately be answered by a negative fact.
      // Keep the original polarity; use subject overlap only as a secondary
      // signal inside a document that has already been admitted.
      const score=match(text) || (shared>=2 && shared/wanted.length>=0.4 ? shared/wanted.length : 0)
      if(!score)continue
      const rank=score+shared/(wanted.length+1)+(facet?.answer.test(text)?1:0)
      if(rank>best){best=rank;index=i}
    }
    if(index<0)continue
    chosen.add(index)
    const text=source[index],next=source[index+1]
    // Keep the named antecedent of an answer or a following correction. A
    // neighbouring sentence about an independent attribute is a different fact.
    if(index>0 && dependent.test(text))chosen.add(index-1)
    if(next && (correction.test(next) || (facet && !facet.answer.test(text) && dependent.test(next) && facet.answer.test(next))))chosen.add(index+1)
  }
  if(chosen.size)return [...chosen].sort((a,b)=>a-b).map(index=>source[index]).join('\n')
}

// Return one contiguous slice of the authoritative original. Coordinates use
// Unicode code points, including when the source contains supplementary Han.
export function backgroundExcerpt(body:string,query:string,edge?:ImportEdge):string {
  if(!edge && query.trim() && !wholeDocument.test(query))body=matchingSentences(body,query)??body
  const chars=Array.from(body)
  if (chars.length<=limit) return body
  if (edge) return (edge==='first'?chars.slice(0,limit):chars.slice(-limit)).join('')
  const wanted=evidenceTerms(chatEvidenceQuery(query)).filter(word=>!questionWords.has(word))
  if (!wanted.length) return chars.slice(0,limit).join('')
  const matches=chatEvidenceMatcher(query)
  // Overlap covers words across scan boundaries and unbroken paragraphs.
  let best=0,from=0,to=0
  const needles=wanted.map(word=>/\p{Script=Han}/u.test(word)?word:' '+word+' ')
  for(let paraStart=0;paraStart<chars.length;){
    let paraEnd=paraStart
    while(paraEnd<chars.length && chars[paraEnd]!=='\n' && chars[paraEnd]!=='\r') paraEnd++
    for (let start=paraStart;start<paraEnd;start+=96) {
      const end=Math.min(start+192,paraEnd)
      const piece=chars.slice(start,end).join('')
      const normalized=' '+normalize(piece)+' '
      const overlap=needles.filter(word=>normalized.includes(word)).length
      if (!overlap) continue
      const score=matches(piece)+overlap/needles.length
      if (score>best) {
        best=score
        from=paraEnd-paraStart<=limit?paraStart:start
        to=paraEnd-paraStart<=limit?paraEnd:end
      }
    }
    paraStart=paraEnd+1
  }
  if (best===0) return chars.slice(0,limit).join('')
  let start=Math.min(Math.max(0,from-Math.floor((limit-(to-from))/2)),chars.length-limit)
  let end=start+limit
  // Prefer complete neighbouring sentences if we can keep the matching text.
  for (let cut=start;start>0 && cut<from;cut++) {
    if (boundary(chars[cut])) {start=cut+1;break}
  }
  for (let cut=end-1;end<chars.length && cut>=to;cut--) {
    if (boundary(chars[cut])) {end=cut+1;break}
  }
  return chars.slice(start,end).join('').trim()
}

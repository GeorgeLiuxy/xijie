import { useEffect, useState } from 'react'

const inputs = {
  story: ['private_story_storage'],
  personPhoto: ['private_person_photo_storage'],
  post: ['private_story_storage','private_photo_storage'],
  gift: ['virtual_gift_storage'],
} as const
type Field = keyof typeof inputs
type MaterialScope = 'personal_material' | 'synthetic_only' | 'unknown'
const names = {
  private_story_storage: ['文字','text'],
  private_person_photo_storage: ['人物照片','character photos'],
  private_photo_storage: ['动态配图','post photos'],
  virtual_gift_storage: ['赠言','gift notes'],
} as const

export function materialGuidance(field:Field, records:unknown, zh:boolean):string {
  const scopes = inputs[field].map(kind => {
    const matches = Array.isArray(records) ? records.filter(row => row?.kind === kind) : []
    const scope = matches.length === 1 && matches[0].materialScope
    return scope === 'personal_material' || scope === 'synthetic_only' ? scope : 'unknown'
  })
  if (field === 'post' && scopes.every(scope => scope === 'synthetic_only'))
    return zh ? '本版本的动态仅限虚构文字和合成测试图。' : 'Use fictional text and synthetic test images for posts in this version.'
  if (field === 'post' && scopes.every(scope => scope === 'personal_material'))
    return zh ? '请使用你有权在此保存的文字和照片。' : 'Use text and photos you have permission to store here.'
  return inputs[field].map((kind,index) => {
    const scope:MaterialScope = scopes[index]
    const [cn,en] = names[kind]
    const photo = kind === 'private_person_photo_storage' || kind === 'private_photo_storage'
    if (scope === 'personal_material') {
      if (photo) return zh ? cn+'请选择你有权保存的图片。' : 'Choose '+en+' you have permission to store.'
      return zh ? '请只填写你有权在此保存的'+cn+'。' : 'Include only '+en+' you have permission to store here.'
    }
    const permitted = photo ? (zh ? '合成测试图' : 'synthetic test images') : (zh ? '虚构内容' : 'fictional text')
    if (scope === 'synthetic_only' && field === 'story') return zh ? '此版本仅限填写虚构内容。' : 'Use fictional text only in this version.'
    if (scope === 'synthetic_only') return zh ? cn+'仅限'+permitted+'。' : 'Use '+permitted+' only for '+en+' in this version.'
    return zh ? cn+'的使用范围尚未确认，请先使用'+permitted+'。' : 'The policy for '+en+' is unconfirmed. Use '+permitted+' for now.'
  }).join(zh ? '' : ' ')
}

export function MaterialGuidance({field, zh, id}:{field:Field; zh:boolean; id?:string}) {
  const [policy,setPolicy] = useState<{data?:unknown; failed?:boolean}>({})
  const [attempt,setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    const timer = window.setTimeout(() => { controller.abort(); setPolicy({failed:true}) },12_000)
    setPolicy({})
    void fetch('/v1/policies/current?locale=' + (zh ? 'zh-CN' : 'en'), {
      signal:controller.signal,credentials:'omit',mode:'same-origin',redirect:'error',cache:'no-store',referrerPolicy:'no-referrer',
    }).then(async response => {
      if (!response.ok) throw Error('Policy unavailable')
      const {data} = await response.json()
      if (!Array.isArray(data)) throw Error('Invalid policy list')
      if (!controller.signal.aborted) setPolicy({data})
    }).catch(() => { if (!controller.signal.aborted) setPolicy({failed:true}) }).finally(() => clearTimeout(timer))
    return () => { clearTimeout(timer); controller.abort() }
  }, [zh,attempt])
  return <div className="my-2 text-[13px] leading-relaxed text-ink-soft">
    <p id={id} aria-live="polite">{materialGuidance(field,policy.data,zh)}</p>
    {policy.failed && <button type="button" className="min-h-11 underline" onClick={()=>setAttempt(v=>v+1)}>{zh ? '重试读取资料范围' : 'Check the policy again'}</button>}
  </div>
}

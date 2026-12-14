import { useEffect, useRef, useState } from 'react'
import { isZh, useI18n } from '../i18n'
import type { VoiceTimbre } from '../model'
import { I } from '../ui'
import { readOffline, stopReading } from './offlineModels'
import { roleVoice, type ReadingVoice, type VoiceProfile } from './roleVoice'

export function ReadingVoicePicker({ profile, onChange, onTimbre }: {
  profile: VoiceProfile; onChange: (choice: ReadingVoice) => void; onTimbre?: (timbre: VoiceTimbre | null) => void
}) {
  const { lang, t } = useI18n()
  const zh = isZh(lang)
  const [playing, setPlaying] = useState(false)
  const [failed, setFailed] = useState(false)
  const current = useRef<symbol | undefined>(undefined)
  const voice = roleVoice(profile)
  const selected = profile.readingVoice ?? 'auto'
  const selectedTimbre = profile.voiceTimbre ?? 'auto'
  const labels = zh ? { auto: '自动', female: '女声', male: '男声' } : { auto: 'Auto', female: 'Female', male: 'Male' }
  useEffect(() => () => {
    if (current.current) { current.current = undefined; stopReading() }
  }, [])
  function stop() {
    current.current = undefined
    stopReading()
    setPlaying(false)
    setFailed(false)
  }
  function preview() {
    if (playing) { stop(); return }
    const id = Symbol()
    current.current = id
    setPlaying(true)
    setFailed(false)
    readOffline('你回来啦。今天过得怎么样？坐一会儿，慢慢跟我说。',
      'zh-CN', () => { if (id === current.current) setFailed(true) }, voice, () => {
        if (id !== current.current) return
        current.current = undefined
        setPlaying(false)
      })
  }
  return <div className="py-2.5">
    <div className="flex items-center justify-between gap-2">
      <span className="text-[14px] text-ink">{zh ? '中文朗读声音' : 'Mandarin reading voice'}</span>
      <button type="button" onClick={preview} className="inline-flex min-h-11 items-center gap-1.5 px-2 text-[14px] text-sky-deep">
        <I.Speaker className="size-4" />{playing ? (zh ? '停止' : 'Stop') : (zh ? '试听' : 'Preview')}
      </button>
    </div>
    <div role="group" aria-label={zh ? '中文朗读声音' : 'Mandarin reading voice'} className="grid grid-cols-3 gap-1 rounded-2xl bg-black/[0.04] p-1">
      {(['auto','female','male'] as const).map(choice => <button key={choice} type="button"
        aria-pressed={choice === selected} onClick={() => { if (choice !== selected) { stop(); onChange(choice) } }}
        className={'min-h-11 rounded-xl px-1 text-[14px] ' + (selected === choice ? 'bg-paper text-sky-deep shadow-sm' : 'text-ink-soft')}>
        {labels[choice]}
      </button>)}
    </div>
    {onTimbre && <div role="group" aria-label={zh ? '音色' : 'Timbre'} className="mt-1 grid grid-cols-4 gap-1">
      {(['auto','warm','bright','deep'] as const).map(timbre => <button type="button" key={timbre}
        aria-pressed={selectedTimbre === timbre} onClick={() => {
          if (selectedTimbre !== timbre) { stop(); onTimbre(timbre === 'auto' ? null : timbre) }
        }}
        className={'min-h-11 text-[13.5px] ' + (selectedTimbre === timbre ? 'font-semibold text-sky-deep' : 'text-ink-soft')}>
        {timbre === 'auto' ? labels.auto : t('refine.timbre.' + timbre)}
        {selectedTimbre === timbre && <I.Check aria-hidden className="ml-1 inline size-3.5" />}
      </button>)}
    </div>}
    {failed ? <p role="status" className="mt-2 text-[13px] text-ink-soft">{zh ? '暂时无法试听，请稍后再试。' : 'Unable to preview. Try again later.'}</p>
      : (selected === 'auto' || selectedTimbre === 'auto') && <p className="mt-2 text-[12.5px] text-muted">
        {voice.source === 'default' ? (zh ? '默认女声' : 'Default female voice') : labels[voice.voice]}
        {' · '}{t('refine.timbre.' + voice.timbre)}
        {selectedTimbre === 'auto' && (profile.age || profile.years) && (zh ? '（随年龄调整）' : ' (by age)')}
      </p>}
  </div>
}

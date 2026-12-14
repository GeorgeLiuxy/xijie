import { useEffect, useRef, useState } from 'react'
import { isZh, useI18n } from '../i18n'
import { createPersonVoiceRecorder, type VoiceRecorderState } from '../personVoiceRecorder'
import { beginChatRecording, endChatRecording, isChatRecording } from './audioFocus'
import { localClone, localTranscription, decodeSpeech, localCall, manageReference, referenceKey, stopReading, transcribePcm } from './offlineModels'

export function ReferenceVoice({ owner, localId }: { owner?: string; localId?: string }) {
  const key = referenceKey(owner, localId)
  return key ? <VoiceSetup key={key} roleKey={key} /> : null
}

function VoiceSetup({ roleKey }: { roleKey: string }) {
  const zh = isZh(useI18n().lang)
  const [ready, setReady] = useState(false)
  const [open, setOpen] = useState(false)
  const [consent, setConsent] = useState(false)
  const [recording, setRecording] = useState<VoiceRecorderState>('idle')
  const [pcm, setPcm] = useState('')
  const [text, setText] = useState('')
  const [tested, setTested] = useState(false)
  const [busy, setBusy] = useState<'load' | 'play' | 'save' | ''>('load')
  const [notice, setNotice] = useState('')
  const [removing, setRemoving] = useState(false)
  const recorder = useRef<ReturnType<typeof createPersonVoiceRecorder> | null>(null)
  const operation = useRef(new AbortController())
  const focus = useRef({})
  const action = 'min-h-11 px-2 text-[14px] text-sky-deep disabled:opacity-45'
  const blocked = !!busy || recording !== 'idle'
  const sample = { referencePcm: pcm, referenceText: text.trim(), authorized: true as const }

  function reset() {
    operation.current.abort()
    operation.current = new AbortController()
    recorder.current?.dispose()
    endChatRecording(focus.current)
    stopReading()
    setPcm(''); setText(''); setTested(false); setConsent(false); setOpen(false)
    setRecording('idle'); setBusy(''); setNotice(''); setRemoving(false)
  }
  useEffect(() => {
    const token = focus.current
    const controller = operation.current = new AbortController()
    void manageReference(roleKey, 'status').then(result => {
      if (!controller.signal.aborted) setReady(result.ready)
    }).catch(() => {
      if (!controller.signal.aborted) setNotice(zh ? '无法读取本机声音。' : 'Could not read this voice.')
    }).finally(() => { if (!controller.signal.aborted) setBusy('') })
    return () => {
      operation.current.abort()
      recorder.current?.dispose()
      endChatRecording(token)
      stopReading()
    }
  }, [roleKey])

  async function prepare(blob: Blob) {
    if (!consent) return
    stopReading()
    setNotice(''); setBusy('load'); setPcm(''); setText(''); setTested(false)
    const { signal } = operation.current
    try {
      const data = await decodeSpeech(blob, signal, true)
      signal.throwIfAborted()
      setPcm(data)
      const transcript = await transcribePcm(data, signal)
      if (!signal.aborted) setText(transcript)
    } catch {
      if (!signal.aborted) setNotice(zh ? '请选择 3–12 秒的清晰单人录音。若文字未识别，可手动填写。' : 'Use a clear 3–12 second clip of one speaker. You can type the transcript.')
    } finally { if (!signal.aborted) setBusy('') }
  }
  function record() {
    if (recording !== 'idle') { recorder.current?.stop(); return }
    if (!consent || busy || isChatRecording()) return
    stopReading(); setNotice('')
    recorder.current?.dispose()
    recorder.current = createPersonVoiceRecorder({
      mediaDevices: navigator.mediaDevices, Recorder: window.MediaRecorder, maximumMs: 10500,
      onBlob: blob => void prepare(blob),
      onState: state => {
        if (state === 'idle') endChatRecording(focus.current)
        else beginChatRecording(focus.current)
        setRecording(state)
      },
      onError: () => { endChatRecording(focus.current); setNotice(zh ? '无法录音，请检查麦克风权限。' : 'Check microphone access.') },
    })
    void recorder.current.start()
  }
  async function preview() {
    if (busy === 'play') { stopReading(); return }
    if (blocked || isChatRecording() || (open && (!consent || !pcm || !text.trim()))) return
    const { signal } = operation.current
    stopReading(); setNotice(''); setBusy('play')
    try {
      const result = await localCall<{ engine: string }>('LocalSpeech', 'speak', {
        text: '今天阳光很好，我们一起去花园散步吧。', lang: 'zh-CN', requireClone: true,
        ...(open ? sample : { referenceKey: roleKey }),
      })
      if (result.engine !== 'zipvoice-distill') throw Error('Unexpected voice')
      if (!signal.aborted && open) setTested(true)
    } catch (error) {
      if (!signal.aborted && (error as { code?: string })?.code !== 'SPEECH_CANCELLED')
        setNotice(zh ? '合成失败，请检查录音与文字是否一致，或换一段录音。' : 'Check the transcript or try a different clip.')
    } finally { if (!signal.aborted) setBusy('') }
  }
  async function persist(remove: boolean) {
    if (blocked || (!remove && (!consent || !tested))) return
    const { signal } = operation.current
    setBusy('save'); setNotice('')
    try {
      const result = await manageReference(roleKey, remove ? 'forget' : 'save', remove ? undefined : sample)
      if (result.ready === remove) throw Error('Voice was not updated')
      if (!signal.aborted) { setReady(result.ready); reset() }
    } catch {
      if (!signal.aborted) setNotice(zh ? '未能更新本机声音，请重试。' : 'Could not update the voice. Try again.')
    } finally { if (!signal.aborted) setBusy('') }
  }
  const play = <button type="button" className={action} disabled={blocked && busy !== 'play'} onClick={preview}>
    {busy === 'play' ? (zh ? '停止' : 'Stop') : (zh ? '试听克隆声音' : 'Preview clone')}</button>
  if (!ready && (!localClone || !localTranscription)) return null
  return <div className="border-b border-line py-2 text-[13px] leading-relaxed text-ink-soft">
    <div className="flex min-h-11 items-center justify-between gap-2">
      <span className="text-[14px] text-ink">{zh ? '本机克隆声音' : 'On-device voice clone'}</span>
      {localClone && localTranscription && !open && !removing && <button type="button" disabled={blocked} className={action} onClick={() => { setOpen(true); setNotice('') }}>
        {ready ? (zh ? '更换' : 'Replace') : (zh ? '添加声音' : 'Add voice')}</button>}
    </div>
    {ready && !open && !removing && <>
      {!localClone ? <p>{zh ? '本机仍保留声音样本，安装声音包后可继续使用。' : 'Your sample is still on this phone. Reinstall the voice packs to use it.'}</p> :
      <p>{zh ? '文字优先用克隆声音朗读，无法合成时使用下方音色。语音消息保留原声。' : 'Text uses the clone first, with the voice below as fallback. Voice messages stay original.'}</p>}
      <div className="flex justify-between">{localClone && play}<button type="button" className={action} disabled={blocked} onClick={() => setRemoving(true)}>{zh ? '删除声音' : 'Delete clone'}</button></div>
    </>}
    {removing && <><p>{zh ? '删除本机样本和文字，恢复下方音色？' : 'Delete the local clip and transcript and restore the preset?'}</p>
      <button type="button" disabled={blocked} className={action} onClick={() => void persist(true)}>{zh ? '确认删除' : 'Delete'}</button>
      <button type="button" disabled={blocked} className={action} onClick={reset}>{zh ? '取消' : 'Cancel'}</button></>}
    {open && <>
      <p>{zh ? '只用于本机合成这位角色的文字消息。样本和文字不上传，随时可删除。' : 'Only for reading this character’s text on this device. Remove the local clip and transcript anytime.'}</p>
      <label className="my-2 flex min-h-11 items-center gap-2">
        <input type="checkbox" checked={consent} disabled={blocked} onChange={e => {
          setConsent(e.target.checked)
          if (!e.target.checked) { setPcm(''); setText(''); setTested(false); setNotice('') }
        }} />
        {zh ? '这是我的声音，或我已获得本人同意用于声音克隆。' : 'This is my voice or I have the speaker’s consent to clone it.'}
      </label>
      {consent && <>
        <p>{zh ? '请用 3–12 秒的清晰单人录音，避开音乐和杂音。' : 'Use 3–12 seconds of one clear voice without music.'}</p>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={action} onClick={record} disabled={!!busy}>{recording === 'idle' ? (zh ? '开始录音' : 'Record') : (zh ? '结束录音' : 'Finish recording')}</button>
          <label className={action + ' inline-flex items-center'}>
            {zh ? '导入录音' : 'Import audio'}
            <input className="sr-only" type="file" accept="audio/*" disabled={blocked} onChange={e => {
              const file = e.target.files?.[0]; e.target.value = ''; if (file) void prepare(file)
            }} />
          </label>
        </div>
        {busy === 'load' && <p role="status">{zh ? '正在本机识别文字…' : 'Transcribing on device…'}</p>}
        {pcm && <label>{zh ? '请核对录音中的每一句话' : 'Match the transcript to the recording'}
          <textarea className="mt-2 block w-full rounded-xl bg-black/[0.04] p-3 text-[15px] text-ink" rows={3} maxLength={180} value={text} disabled={blocked} onChange={e => { setText(e.target.value); setTested(false) }} />
        </label>}
        {pcm && text.trim() && play}
        {tested && <button type="button" className={action + ' font-semibold'} disabled={blocked} onClick={() => void persist(false)}>{zh ? '启用克隆朗读' : 'Use this voice'}</button>}
      </>}
      <button type="button" className={action} disabled={busy === 'save'} onClick={reset}>{zh ? '取消' : 'Cancel'}</button>
    </>}
    {notice && <p role="status">{notice}</p>}
  </div>
}

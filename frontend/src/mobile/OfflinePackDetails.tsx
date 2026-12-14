import { useState } from 'react'
import { localCall, localChat, localClone, localReader, localTranscription } from './offlineModels'

export function OfflinePackDetails({ zh }: { zh: boolean }) {
  const [result, setResult] = useState<'busy' | 'done' | 'failed'>()
  const features = [
    [zh ? '语音转文字' : 'Transcription', localTranscription],
    [zh ? '角色朗读' : 'Character voices', localReader],
    [zh ? '声音克隆' : 'Voice cloning', localClone],
    [zh ? '离线回复' : 'Offline replies', localChat],
  ] as const
  const installed = features.filter(([, ready]) => ready).length
  async function clear() {
    setResult('busy')
    window.dispatchEvent(new Event('xijie:voice-transcripts-cleared'))
    try {
      await localCall('LocalSpeech', 'stop', {})
      setResult('done')
    } catch { setResult('failed') }
  }
  return <section>
    <h3>{zh ? '本机与离线' : 'On this device'}</h3>
    <div className="px-4">
      <details>
        <summary className="cursor-pointer py-3 text-[14px] text-ink">
          {zh ? '离线功能' : 'Offline features'} · {installed} / {features.length}
        </summary>
        <dl className="pb-2 text-[13px] text-ink-soft">
          {features.map(([label, ready]) => <div key={label} className="flex min-h-9 items-center justify-between gap-3">
            <dt>{label}</dt><dd>{ready ? zh ? '可用' : 'Available' : zh ? '未配备' : 'Unavailable'}</dd>
          </div>)}
        </dl>
        <p className="pb-3 text-[13px] leading-relaxed text-ink-soft">{zh
          ? '点语音听原声，点转文字才识别。临时字幕最多保留 5 分钟，普通朗读只暂存最近一条，最长 90 秒。清理不会删除原声或声音样本。'
          : 'Tap to hear the original. Transcription is on request. Temporary transcripts expire in 5 minutes and the last standard reading in 90 seconds. Clearing keeps recordings and voice samples.'}</p>
        <button type="button" className="min-h-11 text-[14px] text-sky-deep" disabled={result === 'busy'} onClick={clear}>
          {zh ? '清理临时语音缓存' : 'Clear temporary speech cache'}
        </button>
        {result && result !== 'busy' && <p role="status" className="pb-3 text-[13px] text-ink-soft">{result === 'done'
          ? zh ? '已清理临时缓存。' : 'Temporary cache cleared.'
          : zh ? '缓存未能全部清理，请稍后重试。' : 'Could not clear everything. Try again.'}</p>}
      </details>
    </div>
  </section>
}

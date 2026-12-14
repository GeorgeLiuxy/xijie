import { useEffect, useRef, useState } from 'react'
import { Desktop, DeviceMobile } from '@phosphor-icons/react'
import { RightsError, rightsData, uuid, type RightsContext } from './dataRightsClient'

type Device = {id: string; platform: 'android'|'ios'|'web'|'unknown'; createdAt: string; expiresAt: string; current: boolean}
type Snapshot = {devices: Device[]; canRevoke: boolean}
const path = '/v1/sessions/devices'

async function list(context: RightsContext, signal: AbortSignal) {
  const snapshot = await rightsData<Snapshot>(path,signal,context)
  if (typeof snapshot.canRevoke !== 'boolean' || !Array.isArray(snapshot.devices)
    || !snapshot.devices.every(d=>d && uuid.test(d.id) && ['android','ios','web','unknown'].includes(d.platform)
      && typeof d.current==='boolean' && d.current === (d.id===context.sessionId)
      && Number.isFinite(Date.parse(d.createdAt)) && Number.isFinite(Date.parse(d.expiresAt)))
    || new Set(snapshot.devices.map(d=>d.id)).size!==snapshot.devices.length
    || !snapshot.devices.some(d=>d.current)) throw new RightsError(502,'INVALID_RESPONSE')
  return snapshot
}

export function DeviceSessions({context,zh,onProof,notice}:{context:RightsContext; zh:boolean; onProof:()=>void; notice:string}) {
  const [snapshot,setSnapshot] = useState<Snapshot>()
  const [confirm,setConfirm] = useState<string>()
  const [message,setMessage] = useState(notice)
  const [busy,setBusy] = useState(true)
  const [retry,setRetry] = useState(0)
  const active = useRef<AbortController | undefined>(undefined)
  const latest = useRef(context)
  latest.current=context
  const names={android:'Android',ios:'iOS',web:zh?'网页浏览器':'Web browser',unknown:zh?'其他设备':'Other device'}
  const format = new Intl.DateTimeFormat(zh?'zh-CN':'en',{dateStyle:'medium',timeStyle:'short'})

  function failure(error: unknown, uncertain=false) {
    if(error instanceof RightsError && error.status===401) { latest.current.onUnauthorized();return }
    if(error instanceof RightsError && error.code==='REAUTHENTICATION_REQUIRED') { onProof();return }
    setMessage(uncertain ? zh?'尚未确认这台设备是否已退出，请刷新核对。':'The sign-out result is unknown. Refresh to check.'
      : zh?'暂时无法读取登录设备，请稍后刷新。':'Could not load your devices. Refresh to try again.')
  }
  useEffect(()=>{
    const controller = new AbortController()
    active.current=controller
    setBusy(true)
    setConfirm(undefined)
    void list(context,controller.signal).then(value=>{
      if (!controller.signal.aborted) setSnapshot(value)
    }).catch(error=>{if(!controller.signal.aborted)failure(error)})
      .finally(()=>{if(!controller.signal.aborted)setBusy(false)})
    return ()=>controller.abort()
  },[context.accountId,context.sessionId,retry])

  async function revoke(device:Device) {
    const signal = active.current?.signal
    if(!signal || signal.aborted || busy || device.current || confirm!==device.id) return
    if (!snapshot?.canRevoke) {onProof();return}
    setBusy(true); setConfirm(undefined); setMessage('')
    try {
      const result = await rightsData<{status:string}>(path+'/'+device.id,signal,context,
        {method:'DELETE',headers:{'Idempotency-Key':crypto.randomUUID()}})
      if(signal.aborted)return
      if(result.status!=='revoked')throw new RightsError(502,'INVALID_RESPONSE')
      const next = await list(context,signal)
      if(signal.aborted)return
      if(next.devices.some(d=>d.id===device.id))throw new RightsError(502,'INVALID_RESPONSE')
      setSnapshot(next)
      setMessage(zh?'该设备已退出登录。':'The device has been signed out.')
    } catch(error) {
      if(!signal.aborted) {setSnapshot(undefined);failure(error,true)}
    } finally {
      if(!signal.aborted)setBusy(false)
    }
  }

  return <section className="grid gap-3" aria-busy={busy}>
    <p className="text-sm text-(--color-ink-soft)">{zh?'这里列出当前有效的登录。退出其他设备不会删除云端资料。':'These are your active sessions. Signing out another device keeps your cloud data.'}</p>
    {message && <p className="text-sm" role="status">{message}</p>}
    <ul className="divide-y divide-(--color-line)">
      {snapshot?.devices.map(device=>{
        const Icon=device.platform==='web'?Desktop:DeviceMobile
        return <li key={device.id} className="py-3">
          <div className="flex items-center gap-3">
            <Icon size={23} className="shrink-0 text-(--color-sky-deep)" aria-hidden/>
            <div className="min-w-0 flex-1">
              <p className="font-medium">{names[device.platform]}</p>
              <time dateTime={device.createdAt} className="text-xs text-(--color-ink-soft)">{zh?'登录于 ':'Signed in '}{format.format(new Date(device.createdAt))}</time>
            </div>
            {device.current ? <span className="text-xs text-(--color-sky-deep)">{zh?'当前设备':'This device'}</span>
              : confirm!==device.id && <button type="button" className="min-h-11 px-2 text-sm text-(--color-sky-deep)" disabled={busy}
                  onClick={()=>snapshot.canRevoke ? setConfirm(device.id) : onProof()}>{zh?'退出':'Sign out'}</button>}
          </div>
          {confirm===device.id && <div className="mt-2 grid gap-2">
            <p>{zh?'确认退出这台设备？':'Sign out this device?'}</p>
            <div className="flex gap-2">
              <button className="me-secondary btn-ghost flex-1" disabled={busy} onClick={()=>setConfirm(undefined)}>{zh?'取消':'Cancel'}</button>
              <button className="me-primary btn-dark flex-1" disabled={busy} onClick={()=>void revoke(device)}>{zh?'确认退出':'Sign out'}</button>
            </div>
          </div>}
        </li>
      })}
    </ul>
    <button className="me-secondary btn-ghost" disabled={busy} onClick={()=>{setMessage('');setRetry(n=>n+1)}}>{busy?zh?'正在更新…':'Updating…':zh?'刷新设备列表':'Refresh devices'}</button>
  </section>
}

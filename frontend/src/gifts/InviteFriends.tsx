import { mediaRoot } from '../worlds'
import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { LangProvider, isZh, useI18n } from '../i18n'
import { I, NightCtx, useStatusTone } from '../ui'
import { PublicGiftFrame } from './PublicGiftFrame'
import { ContextSheet } from '../mobile/ContextSheet'
import { deferredPage } from '../deferredPage'
import { getPublicInvite, inviteStatus, inviteUrl, syncInviteRewards, type InviteStatus } from './client'
import {createReferralClient,publicReferral,joinReferral,ReferralError,type ReferralContext} from '../serviceReferrals'
import { foregroundReads, transientRead } from '../mobile/connectivity'
import { isPlayRelease } from '../commerce/freePlay'
import './goals.css'
import './invite.css'

const SunsetVisit = deferredPage(() => import('../world/GuestWorlds').then(module => module.GuestWorlds))

function useInvitationWait() {
  const [until, setUntil] = useState(0)
  useEffect(() => {
    if (!until) return
    const timer = window.setTimeout(() => setUntil(0), Math.max(0, until - Date.now()))
    return () => window.clearTimeout(timer)
  }, [until])
  return {
    waiting: until > Date.now(),
    wait(error: unknown) {
      if (error instanceof ReferralError && error.status === 429) setUntil(Date.now() + 1000 * error.retryAfter)
    },
  }
}

function RewardRules() {
  const { lang } = useI18n(), zh = isZh(lang)
  return <ol className="gi-rules">
    <li><span>1</span><p>{zh ? '朋友从邀请首次加入西界' : 'Your friend joins Elynear for the first time through the invitation.'}</p></li>
    <li><span>2</span><p>{zh ? '找到想念的 TA，保存第一段记忆' : 'They find someone they miss and save their first memory.'}</p></li>
  </ol>
}

export function InviteFriends({ owner, retryMemoryReward, onPreviewProgressSynced, nickname, onClose, onUseReward, rewardActionLabel, presentation = 'page',serviceContext }: {
  owner: string; retryMemoryReward?: () => Promise<void>; onPreviewProgressSynced?: (owner: string) => void; nickname?: string; onClose: () => void; onUseReward: () => void; rewardActionLabel?: string; presentation?: 'sheet' | 'page';serviceContext?:ReferralContext
}) {
  const { lang } = useI18n(), zh = isZh(lang)
  useStatusTone(useContext(NightCtx) ? 'light' : 'dark')
  const historyOnly = isPlayRelease()
  const [status, setStatus] = useState<InviteStatus | null>(null)
  const [synced, setSynced] = useState<number>()
  const [issue, setIssue] = useState<'closed'|'account'|'reauth'|'offline'|'unavailable'|'limited'>()
  const [retryingMemory, setRetryingMemory] = useState(false)
  const [name, setName] = useState((nickname || (zh ? '一位朋友' : 'A friend')).slice(0, 32))
  const [refresh, setRefresh] = useState(0), [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false), [stored, setStored] = useState(false)
  const [invalidName,setInvalidName] = useState(false)
  const [shareNote, setShareNote] = useState(''), [manual, setManual] = useState(false)
  const [ticketOpen, setTicketOpen] = useState(false), [ticketMessage, setTicketMessage] = useState('')
  const { waiting, wait } = useInvitationWait()
  const action = useRef(false), revision = useRef(0)
  const feedback = useRef<HTMLDivElement>(null), reveal = useRef(false)
  useEffect(()=>{
    if(!busy&&reveal.current){
      reveal.current=false
      feedback.current?.scrollIntoView({block:'center',behavior:'instant'})
    }
  },[busy,failed,invalidName])
  const back = useRef<HTMLButtonElement>(null)
  const service=useMemo(()=>serviceContext?createReferralClient(serviceContext):undefined,[serviceContext?.accountId,serviceContext?.sessionId])
  useEffect(()=>{service?.activate();return()=>{revision.current++;service?.dispose()}},[service])
  useEffect(() => { if (presentation === 'page') back.current?.focus({ preventScroll: true }) }, [presentation])
  useEffect(() => {
    if (waiting) return
    let current = false
    const reader = foregroundReads(async signal => {
      if (action.current) return 'done'
      const started = revision.current
      const active = () => !signal.aborted && started === revision.current
      try {
        const next = service ? await service.status(signal) : await inviteStatus(owner)
        if (!active()) return 'done'
        setStatus(next)
        if (!service) {
          await syncInviteRewards(owner, next)
          if (active()) onPreviewProgressSynced?.(owner)
        }
        if (active()) {
          current = true
          setIssue(undefined)
          setSynced(Date.now())
          setStored(true)
          setFailed(!historyOnly && !!service?.pendingName && !next.inviteId)
        }
        return 'done'
      } catch (error) {
        if (!active()) return 'done'
        current = false
        setFailed(true)
        setStored(false)
        if (!service) { wait(error); return 'stop' }
        const failure = error instanceof ReferralError ? error : undefined
        const code = failure?.status ?? 0
        const closed = failure?.code === 'FEATURE_DISABLED' || code === 404 || code === 410 || code === 501
        if (closed || !transientRead(code) || failure?.code === 'INVALID_RESPONSE') {
          setStatus(null)
          setSynced(undefined)
          setTicketOpen(false)
          setManual(false)
          setIssue(closed ? 'closed' : code === 401 ? 'reauth' : code === 403 ? 'account' : 'unavailable')
          return 'stop'
        }
        if (code === 429) { setIssue('limited'); wait(error); return 'stop' }
        setIssue('offline')
        return {retryAt: failure?.retryAfter ? Date.now() + 1000 * failure.retryAfter : 0}
      }
    }, {offline:true})
    const timer = historyOnly ? undefined : window.setInterval(() => { if (current) reader.retry() }, 3500)
    return () => { reader.stop(); window.clearInterval(timer) }
  }, [owner, refresh, service, onPreviewProgressSynced, historyOnly, waiting])
  async function create() {
    if (historyOnly || issue || action.current || waiting || !(service?.pendingName ?? name).trim()) return
    const started = ++revision.current
    action.current = true; setBusy(true);setInvalidName(false);setFailed(false)
    try {
      const next = service ? await service.create(name.trim()) : await inviteStatus(owner, name.trim())
      if (started !== revision.current) return
      setStatus(next); setFailed(false)
      if (service) setStored(true)
      else setRefresh(n => n + 1)
    } catch (error) {
      if (started === revision.current) {
        reveal.current=true
        if(error instanceof ReferralError&&error.status===400&&['INVALID_ARGUMENT','VALIDATION_FAILED'].includes(error.code))setInvalidName(true)
        else {wait(error);setFailed(true)}
      }
    }
    finally { action.current = false; setBusy(false) }
  }
  async function share(message?: string) {
    if (historyOnly || issue || !status?.inviteId) return
    const url = status.shareUrl??inviteUrl(status.inviteId)
    const title = zh ? status.publicName + '邀请你加入西界' : status.publicName + ' invites you to Elynear'
    const text = message === undefined ? undefined : [title, message.trim()].filter(Boolean).join('\n')
    try {
      if (navigator.share) await navigator.share({ title, url, ...(text && { text }) })
      else {
        await navigator.clipboard.writeText(text ? text + '\n' + url : url)
        setShareNote(text ? (zh ? '邀请船票已复制。' : 'Invitation ticket copied.')
          : (zh ? '邀请链接已复制。' : 'Invitation link copied.'))
      }
    } catch (error) { if ((error as Error).name !== 'AbortError') setManual(true) }
  }
  async function revoke(){
    if(!service||!status?.inviteId||!status.linkVersion||action.current||waiting)return
    const started=++revision.current
    action.current=true;setBusy(true);setFailed(false)
    try{
      const next=await service.revoke(status.inviteId,status.linkVersion)
      if(started!==revision.current)return
      setStatus(next);setShareNote('');setManual(false);setTicketOpen(false);setTicketMessage('');setFailed(false)
    }catch(error){if(started===revision.current){reveal.current=true;wait(error);setFailed(true)}}
    finally{action.current=false;setBusy(false)}
  }
  const friends = status?.friends ?? []
  const sheet = presentation === 'sheet'
  const title = historyOnly ? (zh ? '邀请与奖励' : 'Invitations & rewards') : (zh ? '邀请朋友' : 'Invite friends')
  const close = () => { if (!busy) onClose() }
  const content = <section className={sheet ? 'gi-page gi-sheet-layout' : 'gg-overlay gi-page'} role={sheet ? undefined : 'dialog'} aria-modal={sheet ? undefined : true} aria-label={sheet ? undefined : title} onKeyDown={sheet ? undefined : event => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); event.stopPropagation(); close() }
  }}>
    <header className="gg-header"><button ref={back} data-context-close disabled={busy} onClick={close} aria-label={zh ? '返回' : 'Back'}><I.Back /></button><span>{title}</span></header>
    <main className="gg-scroll gi-content">
      {historyOnly && <p className="text-sm leading-relaxed text-ink-soft">
        {zh ? '此版本不开放新邀请。' : 'New invitations are closed in this version.'}
        {status && !issue && (zh ? '这里可查询已有邀请和奖励。' : ' Check existing invitations and rewards here.')}
      </p>}
      {service && synced && status && <p className="gg-caption">{zh ? '上次同步 ' : 'Last synced '}
        <time dateTime={new Date(synced).toISOString()}>{new Date(synced).toLocaleString(lang, {month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})}</time></p>}
      {issue && <p className="my-3 rounded-xl bg-cloud p-3 text-sm leading-relaxed text-ink-soft" role="status">{
        issue === 'closed' ? zh ? '邀请服务暂未开放，当前无法查询记录。' : 'Invitation history is unavailable while the service is closed.'
        : issue === 'account' ? zh ? '当前账号暂时无法查看邀请记录。' : 'This account can’t access invitation history.'
        : issue === 'reauth' ? zh ? '正在核实登录状态。' : 'Checking your sign-in.'
        : issue === 'limited' ? zh ? '服务繁忙，稍后自动更新。' : 'The service is busy. We’ll check again shortly.'
        : issue === 'unavailable' ? zh ? '暂时无法核实邀请记录。请稍后再打开。' : 'We couldn’t verify the records. Come back later.'
        : zh ? '暂时连不上，恢复后会自动更新邀请记录。' : 'Invitation history will update when the connection returns.'
      }</p>}
      {!historyOnly && <>
      <h1>{zh ? '邀请朋友，得赠礼券' : 'Invite a friend. Share a gift.'}</h1>
      <p className="gi-benefit"><strong>{zh ? '你和朋友各得 1 张基础赠礼券。' : 'You each receive 1 basic gift voucher.'}</strong><span>{zh ? '可寄一件不超过 8 邮资的基础礼物。' : 'Each voucher sends one basic gift worth up to 8 postage.'}</span></p>
      <h2 className="gi-conditions-title">{service ? (zh ? '朋友完成这两步后，赠礼券经确认发放' : 'Vouchers are issued once both steps are confirmed') : (zh ? '朋友完成这两步后到账' : 'Awarded after your friend completes both steps')}</h2>
      <RewardRules />
      </>}
      {retryMemoryReward && <div className="gg-error" role="status">
        {zh ? '首段记忆的邀请进度暂未更新。' : 'Your invitation progress for the first memory is awaiting an update.'}
        <button type="button" className="gg-secondary" disabled={retryingMemory} onClick={async () => {
          setRetryingMemory(true)
          try { await retryMemoryReward(); setRefresh(value => value + 1) }
          finally { setRetryingMemory(false) }
        }}>{retryingMemory ? (zh ? '正在重试…' : 'Retrying…') : (zh ? '重试更新进度' : 'Retry progress update')}</button>
      </div>}
      {status && !issue && (!historyOnly || !!status.shareUrl) && <div className="gi-share">
        {!historyOnly && <>
        {!status.inviteId && <label className="gg-label">{zh ? '邀请中展示的称呼' : 'Your name on the invitation'}
          <input maxLength={32} value={service?.pendingName??name} disabled={busy||!!service?.pendingName} onChange={event => {setName(event.target.value);setInvalidName(false)}} /></label>}
        <div className="gi-preview"><I.Mail /><div><b>{(status.publicName || service?.pendingName || name.trim() || '…') + (zh ? '邀请你加入西界' : ' invites you to Elynear')}</b>
          <small>{zh ? '分享卡只展示这个称呼和参与规则。' : 'Only this name and the invitation rules are shared.'}</small></div></div>
        {status.inviteId
          ? <button className="gg-primary" disabled={busy} onClick={() => void share()}>{zh ? '分享邀请链接' : 'Share invitation'}</button>
          : <button className="gg-primary" disabled={busy || waiting || !(service?.pendingName ?? name).trim()} onClick={create}>{busy ? (zh ? '正在生成…' : 'Creating…') : service?.pendingName ? (zh ? '继续生成邀请' : 'Continue creating invitation') : (zh ? '生成我的邀请' : 'Create my invitation')}</button>}
        {service && status.inviteId && <button type="button" className="gg-secondary" aria-expanded={ticketOpen} onClick={() => setTicketOpen(!ticketOpen)}>
          {ticketOpen ? (zh ? '收起邀请船票' : 'Close ticket preview') : (zh ? '预览邀请船票' : 'Preview invitation ticket')}
        </button>}
        {service && status.inviteId && ticketOpen && <section className="gi-ticket" aria-label={zh ? '邀请船票预览' : 'Invitation ticket preview'}>
          <div className="gi-ticket__paper">
            <I.PaperBird aria-hidden />
            <p>{zh ? '西界 · 邀请船票' : 'Elynear · Invitation ticket'}</p>
            <h3>{status.publicName + (zh ? '邀请你来到西界' : ' invites you to Elynear')}</h3>
            {ticketMessage.trim() && <p className="gi-ticket__message">{ticketMessage.trim()}</p>}
          </div>
          <label className="gg-label">{zh ? '给朋友的留言（可选）' : 'Message for your friend (optional)'}
            <input value={ticketMessage} maxLength={120} onChange={event => setTicketMessage(event.target.value)} />
          </label>
          {!ticketMessage && <button type="button" className="gi-suggest-note" onClick={() => setTicketMessage(zh
            ? '想送你一场渡口的黄昏。等你有空，去水边坐一会儿吧。'
            : 'I saved you a sunset by the water. Come sit for a while whenever you like.')}>
            <I.PaperBird aria-hidden />{zh ? '用「送你一场黄昏」开头' : 'Start with a sunset invitation'}
          </button>}
          <small className="gg-caption">{zh ? '朋友可以先看风景。留言随分享文字发出，请别写入私人故事。' : 'Your friend can explore first. Your note travels with the link. Leave out private details.'}</small>
          <button type="button" className="gg-secondary" onClick={() => void share(ticketMessage)}>{zh ? '分享这张船票' : 'Share this ticket'}</button>
        </section>}
        </>}
        {service&&status.inviteId&&<button className="gg-secondary" disabled={busy||waiting} onClick={revoke}>{zh?'停止使用此邀请链接':'Stop using this invitation link'}</button>}
        {manual && status.inviteId && <label className="gg-label">{zh ? '复制此链接' : 'Copy this link'}<input readOnly value={status.shareUrl??inviteUrl(status.inviteId)} onFocus={e => e.currentTarget.select()} /></label>}
        {shareNote && <p role="status">{shareNote}</p>}
      </div>}
      {status ? <details className="gi-records" open={historyOnly || undefined}>
        <summary><span>{zh ? '邀请记录' : 'Your invitations'}</span><span className="gi-record-count">{friends.length}</span><I.Chevron aria-hidden /></summary>
        <div className="gi-record-content">
        {!friends.length && <p>{historyOnly ? (zh ? '还没有邀请记录。' : 'No invitations yet.') : (zh ? '朋友从邀请首次加入后，进度会出现在这里。' : 'Progress appears here when a new friend joins.')}</p>}
        {friends.map((friend, index) => <div className="gi-entry" key={friend.joinedAt + '-' + index}>
          {(service ? friend.rewardedAt != null : friend.memoryAt != null) ? <I.Check /> : <I.Time />}<span><b>{service
            ? friend.rewardedAt != null ? (zh ? '赠礼券已发放' : 'Voucher issued')
              : friend.memoryAt != null ? (zh ? '首段记忆已保存 · 赠礼券待确认' : 'First memory saved · voucher pending')
              : (zh ? '已加入 · 等待进度更新' : 'Joined · awaiting an update')
            : friend.memoryAt ? (zh ? '已保存第一段记忆' : 'First memory saved') : (zh ? '已加入 · 等待第一段记忆' : 'Joined · awaiting a first memory')}</b>
            <small>{new Date(friend.joinedAt).toLocaleDateString(lang)}</small></span></div>)}
        </div>
      </details> : !failed && <p role="status">{zh ? '正在读取邀请…' : 'Loading invitations…'}</p>}
      {stored && !!(status?.rewardedCount??status?.rewards.length) && <button className="gg-secondary gi-reward-action" onClick={onUseReward}>{rewardActionLabel ?? (zh ? '查看我的赠礼券' : 'View my gift vouchers')}</button>}
      {invalidName && !status?.inviteId && <div ref={feedback} className="gg-error" role="status">{zh?'请换一个能正常显示的称呼，再生成邀请。':'Please choose a name that displays clearly and try again.'}</div>}
      {failed && !issue && !invalidName && <div ref={feedback} className="gg-error" role="status">{waiting
        ? service?.pendingName ? (zh ? '称呼已保留，请稍后继续生成邀请。' : 'Your name is saved. Wait a moment before continuing.')
          : (zh ? '操作太频繁，请稍后再试。' : 'Too many requests. Please try again later.')
        : !historyOnly && service?.pendingName ? (zh ? '邀请链接暂时还没生成完成，称呼已保留。请点「继续生成邀请」。' : 'The invitation is not finished. Your name is kept. Select Continue creating invitation.') : (zh ? '邀请和赠礼券暂时更新不了，进度会保留。请刷新再试。' : 'Invitation and voucher updates are unavailable. Your progress is kept. Refresh to try again.')}
        <button className="gg-secondary" disabled={busy || waiting} onClick={() => setRefresh(n => n + 1)}>{zh ? '刷新' : 'Refresh'}</button></div>}
      {!historyOnly && <p className="gg-caption">{import.meta.env?.VITE_XIJIE_AUTH_MODE === 'service' || service ? (zh?'生成邀请后，只记录朋友是否首次加入、保存首段记忆和奖励到账进度。双方的故事不会公开。':'Creating an invitation records joining, first-memory and reward progress. Your stories stay private.'):(zh ? '本地体验：以首次使用的浏览器和演示登录身份记录邀请。' : 'Local preview: invitations use a new browser and its local demo login.')}</p>}
    </main>
  </section>
  return sheet ? <ContextSheet label={title} onClose={onClose} closeDisabled={busy} className="gi-context-sheet">{content}</ContextSheet> : content
}

function PublicInvite({ id }: { id: string }) {
  const { lang } = useI18n(), zh = isZh(lang)
  const [visiting, setVisiting] = useState(false)
  const invitation = useRef<HTMLElement>(null)
  function returnToTicket() {
    setVisiting(false)
    requestAnimationFrame(() => invitation.current?.querySelector<HTMLElement>('.gi-sunset')?.focus())
  }
  const [result, setResult] = useState<{ publicName: string } | null>(null), [failed, setFailed] = useState(false), [retry, setRetry] = useState(0)
  const service=import.meta.env.VITE_XIJIE_AUTH_MODE==='service'
  const [joining,setJoining]=useState(false),[joinFailed,setJoinFailed]=useState(false)
  const [full,setFull]=useState(false)
  const { waiting, wait } = useInvitationWait()
  const joinController=useRef<AbortController|undefined>(undefined)
  const joinFeedback=useRef<HTMLParagraphElement>(null)
  useEffect(()=>{if(joinFailed)joinFeedback.current?.scrollIntoView({block:'center',behavior:'instant'})},[joinFailed])
  useEffect(()=>()=>joinController.current?.abort(),[])
  useEffect(() => {
    let live = true; setFailed(false)
    const controller=new AbortController()
    void (service?publicReferral(id,controller.signal):getPublicInvite(id)).then(info => { if (live) setResult(info) }).catch(error => { if (live) {wait(error);setFailed(true)} })
    return () => { live = false;controller.abort() }
  }, [id, retry])
  async function enter(){
    if(joinController.current||waiting||full)return
    setJoining(true);setJoinFailed(false)
    const controller=new AbortController();joinController.current=controller
    try{
      await joinReferral(id,controller.signal)
      if(!controller.signal.aborted)location.assign(import.meta.env.BASE_URL)
    }catch(error){
      if(!controller.signal.aborted){
        wait(error);setFull(error instanceof ReferralError&&error.status===409&&error.code==='REFERRAL_CAPACITY_REACHED')
        setJoinFailed(true);setJoining(false);joinController.current=undefined
      }
    }
  }
  return <><main className="gg-overlay gi-page" hidden={visiting} inert={visiting} ref={invitation}><div className="gg-scroll gi-content gi-public">
    {result ? <>
      <p className="gi-sender"><I.PaperBird aria-hidden /><span>{result.publicName || (zh ? '一位朋友' : 'A friend')}{zh ? '邀请你来到西界' : ' invites you to Elynear'}</span></p>
      <button type="button" className="gi-sunset" disabled={joining} onClick={() => setVisiting(true)}>
        <img src={mediaRoot + 'world-themes/builtin/tide-sunset.webp'} alt="" referrerPolicy="no-referrer" />
        <span><strong>{zh ? '去渡口看一场黄昏' : 'Watch the sunset'}</strong>
          <small>{zh ? '免登录体验 · 不参与邀请' : 'Preview without signing in or joining'}</small></span>
        <I.Chevron aria-hidden />
      </button>
      <h1>{zh ? '为想念的人，留下一段记忆。' : 'Keep a memory of someone you miss.'}</h1><RewardRules />
      <p>{service ? (zh ? '两步都确认后，你和邀请人各得一张基础赠礼券。确认可能需要一些时间。' : 'Once both steps are confirmed, you each receive a basic gift voucher. Confirmation may take time.') : (zh ? '完成后，你和邀请人各得一张基础赠礼券。' : 'After both steps, you and your friend each receive a basic gift voucher.')}</p>
      {full ? <a className="gg-primary gi-link" href={import.meta.env.BASE_URL}>{zh ? '回到西界' : 'Open Elynear'}</a>
        : service?<button className="gg-primary gi-link" disabled={joining||waiting} onClick={enter}>{joining?(zh?'正在进入…':'Entering…'):(zh?'进入西界':'Enter Elynear')}</button>:<a className="gg-primary gi-link" href={import.meta.env.BASE_URL + '?invite=' + encodeURIComponent(id)}>{zh ? '进入西界' : 'Enter Elynear'}</a>}
      {joinFailed&&<p ref={joinFeedback} role="status" className="gg-error">{full ? (zh?'这份邀请的名额已满，你仍可以直接登录。':'This invitation is full. You can still sign in directly.')
        : waiting ? (zh?'操作太频繁，请稍后再试。':'Too many requests. Please try again later.')
        : (zh?'暂时无法记录邀请，请再试一次。':'We could not record this invitation. Please try again.')}</p>}
      <p className="gg-caption">{service?(zh?'进入即参与邀请：记录首次加入与首段正式记忆的保存进度，不公开故事。已有账号也可进入，奖励仅面向首次加入的新用户。':'Entering records invitation progress without sharing stories. Existing accounts can enter; rewards are for new users.'):(zh ? '已有演示账号也可以进入西界。邀请奖励面向首次加入的本机用户。' : 'Existing accounts can also enter. The offer is for first-time local preview users.')}</p>
    </> : failed ? <><h1>{waiting ? (zh?'操作太频繁，请稍后再试。':'Too many requests. Please try again later.') : (zh ? '暂时无法打开邀请' : 'Invitation unavailable')}</h1><button className="gg-secondary" disabled={waiting} onClick={() => setRetry(n => n + 1)}>{zh ? '重新读取' : 'Try again'}</button><a className="gi-link" href={import.meta.env.BASE_URL}>{zh ? '回到西界' : 'Open Elynear'}</a></> : <p role="status">{zh ? '正在读取邀请…' : 'Opening invitation…'}</p>}
  </div></main>
    {visiting && <SunsetVisit sunsetInvitation onBack={returnToTicket} onSignIn={returnToTicket} />}
  </>
}
export function InviteEntry() {
  const id = location.pathname.match(/\/invite\/([^/]+)\/?$/)?.[1] ?? ''
  return <LangProvider><PublicGiftFrame><PublicInvite id={id} /></PublicGiftFrame></LangProvider>
}

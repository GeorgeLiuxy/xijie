import { useEffect, useRef, useState } from 'react'
import { ArcRing, Lens } from './fx'
import { extract, FACE_ALBUM, isZh, TONES, type Tone, useI18n, worldWeather, WORLD_IDS, type WorldId } from './i18n'
import { clarity, fileToDataUrl, nid, type Person } from './model'
import { I, Sheet, Switch, Toast, haptic } from './ui'
import { MemoryImport } from './MemoryImport'
import { useFeatureRequest } from './auth/FeatureConsent'
import { PersonVoiceInput } from './PersonVoiceInput'
import { ReadingVoicePicker } from './mobile/ReadingVoicePicker'
import { ReferenceVoice } from './mobile/ReferenceVoice'
import { offlineModels, localReader } from './mobile/offlineModels'
import { PersonStoryReader, Row, type PersonManagement } from './person'
import { MaterialGuidance } from './auth/MaterialGuidance'
import { mediaReviewMessage, socialPhotoDataUrl } from './serviceMedia'
import type { MemoryImportService } from './serviceMemoryImports'
import type { PhotoChoice } from './servicePersonPhotos'

// A person can launch the picker at the very bottom of a scrollable sheet.
// Reveal just the new block when it mounts, without scrolling on later renders.
function revealPhotoStep(node: HTMLDivElement | null) {
  if (!node) return
  node.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
  if (node.hasAttribute('data-photo-selection')) node.focus({ preventScroll: true })
}

type ManagementFailure = { kind: 'conflict' | 'missing' | 'other'; text: string }
function managementFailure(error: unknown, zh: boolean, editing = true): ManagementFailure {
  const problem = error && typeof error === 'object' ? error as { code?: unknown; status?: unknown } : {}
  const review = mediaReviewMessage(typeof problem.code === 'string' ? problem.code : undefined, zh)
  if (review) return { kind: 'other', text: review }
  if (problem.code === 'VERSION_CONFLICT' || problem.status === 412) return {
    kind: 'conflict', text: editing
      ? zh ? '资料已在另一处修改。你刚填写的内容还在；点击「查看最新资料」会用最新资料替换当前未保存的内容。' : 'This profile changed elsewhere. Your edits are kept. View latest profile will replace these unsaved edits with the latest saved information.'
      : zh ? '资料已在另一处修改，请先查看最新资料，再决定是否移除。' : 'This profile changed elsewhere. View the latest profile before deciding whether to remove it.',
  }
  if (problem.code === 'NOT_FOUND' || problem.status === 404) return {
    kind: 'missing', text: zh ? '这位人物已被移除，或暂时无法访问。' : 'This person was removed or is no longer available.',
  }
  if (problem.code === 'UNAUTHENTICATED' || problem.status === 401) return {
    kind: 'other', text: zh ? '登录已失效，请重新登录后再试。' : 'Your session has expired. Sign in again to continue.',
  }
  if (problem.code === 'FORBIDDEN' || problem.status === 403) return {
    kind: 'other', text: editing
      ? zh ? '请在「我 → 隐私与 AI 说明」核对人物资料保存授权。' : 'Check character storage permissions in Me → Privacy & AI.'
      : zh ? '当前没有权限移除这位人物，请重新登录后再试。' : 'You cannot remove this person right now. Sign in again and retry.',
  }
  if (problem.code === 'INVALID_ARGUMENT' || problem.status === 400) return {
    kind: 'other', text: zh ? '请检查填写的内容，生日请使用有效的月-日格式。' : 'Check the profile fields and use a valid MM-DD birthday.',
  }
  if (problem.code === 'REQUEST_IN_PROGRESS') return {
    kind: 'other', text: zh ? '上次操作仍在处理，请稍后重试。' : 'The previous request is still processing. Try again shortly.',
  }
  return { kind: 'other', text: editing
    ? zh ? '还没能确认是否保存成功，填写内容已保留。请检查网络后重试。' : 'We could not confirm whether it was saved. Your input is kept. Check your connection and retry.'
    : zh ? '还没能确认是否移除成功，请检查网络后重试。' : 'We could not confirm whether it was removed. Check your connection and retry.' }
}

export function GearSheet({ voiceOwner, person, people, large, readAloud, managed, serviceAccount = false, onClose, onUpdate, onDelete, onToggleLarge, onToggleRead,memoryImports }: {
  voiceOwner?: string
  person: Person; people: Person[]; large: boolean; readAloud: boolean; onClose: () => void; onUpdate: (p: Partial<Person>) => void
  managed?: PersonManagement; serviceAccount?: boolean
  memoryImports?:MemoryImportService
  onDelete: () => void; onToggleLarge: () => void; onToggleRead: () => void
}) {
  const { t, lang } = useI18n()
  const [edit, setEdit] = useState(false)
  const [storyOpen, setStoryOpen] = useState(false)
  const [importOpen,setImportOpen]=useState(false),importLayer=useRef<HTMLDivElement>(null)
  const requestPhoto = useFeatureRequest(person.serverId)
  const [selectedPhoto, setSelectedPhoto] = useState<number | null>(null)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [photoFailure, setPhotoFailure] = useState<ManagementFailure | null>(null)
  const photoPending = useRef<PhotoChoice[] | null>(null)
  const photoActive = useRef(false)
  const photoInput = useRef<HTMLInputElement>(null)
  const [photoPreview, setPhotoPreview] = useState<string[]>([])
  // Kept only while this sheet and the same session are still active. A
  // postponed review is a local selection, never a pending server write.
  const [reviewSelection, setReviewSelection] = useState<string[]>([])
  const photoEpoch = useRef(0)
  const [confirmDel, setConfirmDel] = useState(false)
  const [adding, setAdding] = useState<null | 'personality' | 'life' | 'unknowns'>(null)
  const [originalTrait, setOriginalTrait] = useState<string | null>(null)
  const [detailFailure, setDetailFailure] = useState<ManagementFailure | null>(null)
  const [val, setVal] = useState('')
  const [sample, setSample] = useState<{ kind: 'photos' | 'voice' | 'video' | 'chat'; data: ReturnType<typeof extract> } | null>(null)
  const pendingSample = useRef<typeof sample>(null)
  const [msg, setMsg] = useState<string | null>(null)
  const [removing, setRemoving] = useState<'remove' | 'reload' | null>(null)
  const [removeError, setRemoveError] = useState<ManagementFailure | null>(null)
  const removalActive = useRef(false)
  const editorBusy = useRef(false)
  const voiceBusy=useRef(false)
  const [moving, setMoving] = useState<WorldId | 'reload' | null>(null)
  const [moveError, setMoveError] = useState<ManagementFailure | null>(null)
  const movementActive = useRef(false)
  const mounted = useRef(true)
  useEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const zh = isZh(lang)
  const lit = clarity(person)
  const say = (m: string) => { setMsg(m); window.setTimeout(() => setMsg(null), 2200) }
  const serviceMode = serviceAccount || !!managed
  // The app keys this sheet's ancestors by account/session and person. Keep
  // previews here only, never in Person.photos or the selectable portrait list.
  useEffect(() => {
    if (!serviceMode) return
    const clear = (event: Event & { featureGranted?: string }) => {
      if (photoActive.current && event?.featureGranted === 'profilePhoto') return
      photoEpoch.current++
      photoPending.current = null
      setReviewSelection([]); setPhotoPreview([]); setSelectedPhoto(null); setPhotoFailure(null)
    }
    window.addEventListener('xijie:consents-changed', clear)
    return () => { window.removeEventListener('xijie:consents-changed', clear) }
  }, [serviceMode])
  useEffect(() => {
    if (!photoBusy && !photoPending.current && person.photoUpdate !== 'pending' && photoPreview.length) setPhotoPreview([])
  }, [photoBusy, person.photoUpdate, photoPreview])
  const unavailable = () => say(zh ? '这项功能暂时无法使用，资料未作修改。' : 'This feature is not connected yet. Your information has not changed.')
  const closeSample = () => { pendingSample.current = null; setSample(null) }
  const feed = (k: 'photos' | 'voice' | 'video' | 'chat') => {
    if (serviceMode) return
    const next = { kind: k, data: extract(lang, k) }
    pendingSample.current = next; setSample(next)
  }
  const confirmSample = () => {
    if (serviceMode) { unavailable(); return }
    const current = pendingSample.current
    if (!current) return
    closeSample()
    const e = current.data; const patch: Partial<Person> = {}; let added = 0
    if (e.personality) { const f = e.personality.filter((x) => !person.personality.includes(x)); if (f.length) { patch.personality = [...person.personality, ...f]; added += f.length } }
    if (e.life) { const f = e.life.filter((x) => !person.life.includes(x)); if (f.length) { patch.life = [...person.life, ...f]; added += f.length } }
    if (e.memory && !person.memories.some((m) => m.title === e.memory!.title)) { patch.memories = [{ ...e.memory, id: nid() }, ...person.memories]; added++ }
    if (e.voice && !person.hasVoice) { patch.hasVoice = true; added++ }
    if (!added) { say(isZh(lang) ? '这份示例已在资料中' : 'This sample is already in their profile.'); return }
    onUpdate(patch); say(isZh(lang) ? '已添加这份示例' : 'Sample added'); haptic([8, 30, 8])
  }
  const [profileBusy,setProfileBusy]=useState(false)
  const [toneChange, setToneChange] = useState<{ value: Tone | null; reload: boolean; error?: string } | null>(null)
  const toneLabel = (tone: Tone | null) => t(tone ? `tone.${tone}` : 'gear.tone.auto')
  async function changeTone(value: Tone | null, reload = false) {
    if (profileBusy || (!reload && value === (person.conversationTone ?? null))) return
    if (serviceMode && !managed) { unavailable(); return }
    setProfileBusy(true)
    setToneChange({ value, reload })
    try {
      if (managed) {
        if (reload) await managed.reload()
        else await managed.save({ conversationTone: value })
      } else onUpdate({ conversationTone: value })
      if (mounted.current) {
        setToneChange(null)
        if (!reload) say(t('gear.saved'))
      }
    } catch (error) {
      if (!mounted.current) return
      const failure = managementFailure(error, zh)
      const conflict = failure.kind === 'conflict'
      const message = reload ? (zh ? '暂时无法读取最新资料。' : 'Could not load the latest profile.')
        : conflict ? (zh ? '资料已在另一处修改。请读取最新资料后重新选择语气。' : 'This profile changed elsewhere. Reload it before choosing a tone again.')
        : failure.text
      setToneChange({ value, reload: reload || conflict, error: message })
    } finally { if (mounted.current) setProfileBusy(false) }
  }
  function openDetail(field: 'personality' | 'life' | 'unknowns', trait: string | null = null) {
    setAdding(field); setOriginalTrait(trait); setVal(trait ?? ''); setDetailFailure(null)
  }
  async function saveDetail(key: 'personality' | 'life' | 'unknowns', remove = false) {
    if (profileBusy || (remove && (key !== 'personality' || originalTrait === null))) return
    const value = val.trim(), entries = person[key]
    if (!remove && !value) return
    const editing = key === 'personality' && originalTrait !== null
    if (editing && !entries.includes(originalTrait)) {
      setDetailFailure({kind:'conflict',text:zh?'这条习惯刚被更改。请重新选取要调整的习惯。':'This habit has changed. Select the current habit to edit it.'})
      return
    }
    if (!remove && entries.includes(value) && value !== originalTrait) {
      setDetailFailure({kind:'other',text:zh?'这条描述已经在资料里了。':'This description is already in the profile.'})
      return
    }
    const next = remove ? entries.filter(entry => entry !== originalTrait)
      : editing ? entries.map(entry => entry === originalTrait ? value : entry) : [...entries,value]
    const patch = { [key]: next } as Partial<Person>
    if (serviceMode && !managed) { unavailable(); return }
    setProfileBusy(true); setDetailFailure(null)
    try {
      if (serviceMode) await managed!.save(patch)
      else onUpdate(patch)
      if (mounted.current) { setAdding(null); setOriginalTrait(null); setVal(''); say(t('gear.saved')) }
    } catch (error) {
      if (mounted.current) setDetailFailure(managementFailure(error,zh))
    } finally { if (mounted.current) setProfileBusy(false) }
  }
  async function move(w: WorldId) {
    if (movementActive.current) return
    if (!managed) {
      if (serviceMode) { unavailable(); return }
      onUpdate({ world: w, weather: worldWeather(lang, w) }); haptic([10, 40, 10]); say(t('gear.world.moved', { world: t(`world.${w}`) })); return
    }
    movementActive.current = true; setMoving(w); setMoveError(null)
    try {
      await managed.move(w)
      if (mounted.current) { haptic([10, 40, 10]); say(t('gear.world.moved', { world: t(`world.${w}`) })) }
    } catch (error) {
      if (!mounted.current || error instanceof DOMException && error.name === 'AbortError') return
      const problem = error && typeof error === 'object' ? error as { code?: unknown; status?: unknown } : {}
      const failure = problem.code === 'WORLD_CHANGED' ? { kind: 'conflict' as const, text: managementFailure({ status: 412 }, zh).text }
        : problem.code === 'WORLD_UNAVAILABLE' || problem.code === 'INVALID_ARGUMENT' || problem.status === 400 ? { kind: 'other' as const, text: zh ? '这个世界暂时无法迁入，请重新选择。' : 'This world is not available to move into. Choose another.' }
          : managementFailure(error, zh)
      setMoveError(failure); say(failure.text)
    } finally { movementActive.current = false; if (mounted.current) setMoving(null) }
  }
  async function reloadForMove() {
    if (!managed || movementActive.current) return
    movementActive.current = true; setMoving('reload')
    try { await managed.reload(); if (mounted.current) setMoveError(null) }
    catch (error) { if (mounted.current && !(error instanceof DOMException && error.name === 'AbortError')) { const failure = managementFailure(error, zh); setMoveError(failure); say(failure.text) } }
    finally { movementActive.current = false; if (mounted.current) setMoving(null) }
  }
  async function savePhotos(selection: PhotoChoice[]) {
    if (!managed || photoActive.current) return
    const epoch = photoEpoch.current
    const local = selection.filter(item => typeof item === 'string')
    if (local.length) setPhotoPreview(local)
    photoActive.current = true; setPhotoBusy(true); setPhotoFailure(null); photoPending.current = selection
    try {
      await managed.replacePhotos(selection)
      if (mounted.current && photoEpoch.current === epoch) {
        photoPending.current = null; setSelectedPhoto(null)
        if (!local.length) { setPhotoPreview([]); say(t('gear.saved')) }
      }
    } catch (error) {
      if (!mounted.current || photoEpoch.current !== epoch) return
      const problem = error as { status?: number; code?: string } | undefined
      const aborted = error instanceof DOMException && error.name === 'AbortError'
      if (aborted || [401, 403, 404].includes(problem?.status ?? 0) || problem?.code === 'AUTHORIZATION_CHANGED' || problem?.code === 'CONTENT_REJECTED') {
        photoPending.current = null; setPhotoPreview([])
      }
      if (aborted) return
      if (problem?.code === 'CONTENT_REJECTED') {
        setPhotoFailure({ kind: 'other', text: zh ? '有照片未通过审核，请换图。' : 'A photo did not pass review. Choose different photos.' })
      } else if (problem?.code === 'AUTHORIZATION_CHANGED') {
        setPhotoFailure({ kind: 'other', text: zh ? '照片保存权限已变更，请确认权限后重新选图。' : 'Photo permissions changed. Check your permissions and choose photos again.' })
      } else setPhotoFailure(managementFailure(error, zh))
    } finally { photoActive.current = false; if (mounted.current) setPhotoBusy(false) }
  }
  async function reviewPhotos(urls: string[], epoch: number) {
    if (!managed || !mounted.current || photoEpoch.current !== epoch) return
    setReviewSelection(urls)
    if (!await requestPhoto('profilePhoto') || !mounted.current || photoEpoch.current !== epoch) return
    if ((person.photoMedia?.length ?? 0) + urls.length > 6) {
      say(zh ? '最多保存六张人物照片。' : 'Save up to six character photos.')
      return
    }
    setReviewSelection([])
    photoActive.current = false
    await savePhotos([...(person.photoMedia ?? []), ...urls])
  }
  async function continuePhotos() {
    if (!reviewSelection.length || photoActive.current || photoPending.current) return
    photoActive.current = true; setPhotoBusy(true)
    try { await reviewPhotos(reviewSelection, photoEpoch.current) }
    finally { photoActive.current = false; if (mounted.current) setPhotoBusy(false) }
  }
  const addPhotos = async (files: FileList | null) => {
    if (serviceMode) {
      if (!managed || !files?.length || photoActive.current) return
      const epoch = photoEpoch.current
      const selected = Array.from(files)
      if ((person.photoMedia?.length ?? 0) + selected.length > 6) { say(zh ? '最多保存六张人物照片。' : 'Save up to six character photos.'); return }
      photoActive.current = true; setPhotoBusy(true)
      try {
        const urls = await Promise.all(selected.map(socialPhotoDataUrl))
        await reviewPhotos(urls, epoch)
      } catch { if (mounted.current && photoEpoch.current === epoch) say(zh ? '请选择 JPEG、PNG 或 WebP 照片，每张不超过 10 MiB。' : 'Choose JPEG, PNG or WebP photos, each up to 10 MiB.') }
      finally { photoActive.current = false; if (mounted.current) setPhotoBusy(false) }
      return
    }
    if (!files) return
    const urls: string[] = []
    for (const f of Array.from(files).slice(0, 4)) { try { urls.push(await fileToDataUrl(f)) } catch { /* 跳过 */ } }
    if (urls.length) onUpdate({ photos: [...(person.photos ?? []), ...urls], avatar: person.avatar || urls[0] })
  }
  const photos = [...new Set([...(person.photos ?? []), person.avatar].filter(Boolean))]
  const uploadingPhotos = photoBusy && photoPending.current?.some(item => typeof item === 'string')
  const closeGear = () => { if (!removalActive.current && !editorBusy.current && !voiceBusy.current && !movementActive.current && !photoActive.current && !photoPending.current && !profileBusy) onClose() }
  const closeDelete = () => { if (!removalActive.current) { setConfirmDel(false); setRemoveError(null) } }
  async function remove() {
    if (removalActive.current) return
    if (!managed) { if (serviceMode) unavailable(); else onDelete(); return }
    removalActive.current = true
    setRemoving('remove')
    setRemoveError(null)
    try { await managed.remove(); setConfirmDel(false); onClose() }
    catch (error) { setRemoveError(managementFailure(error, zh, false)) }
    finally { removalActive.current = false; setRemoving(null) }
  }
  async function reloadForDelete() {
    if (!managed || removalActive.current) return
    removalActive.current = true
    setRemoving('reload')
    try { await managed.reload(); setConfirmDel(false); setRemoveError(null) }
    catch (error) { setRemoveError(managementFailure(error, zh, false)) }
    finally { removalActive.current = false; setRemoving(null) }
  }

  async function reloadDetail() {
    if (!managed || profileBusy) return
    setProfileBusy(true)
    try { await managed.reload(); if (mounted.current) setDetailFailure(null) }
    catch (error) { if (mounted.current) setDetailFailure(managementFailure(error,zh)) }
    finally { if (mounted.current) setProfileBusy(false) }
  }
  const detailFeedback = detailFailure && <div role="alert" className="mt-2 text-sm text-coral">{detailFailure.text}
    {detailFailure.kind === 'conflict' && managed && <button disabled={profileBusy} className="ml-2 min-h-11 text-sky-deep" onClick={()=>void reloadDetail()}>{zh?'读取最新资料':'Reload profile'}</button>}
  </div>

  return (
    <Sheet tall onClose={closeGear} title={<div className="flex items-center gap-3"><Lens world={person.world} avatar={person.avatar} name={person.name} size={46} arcs={lit} /><div className="ml-1 min-w-0"><div className="truncate">{t('gear.title', { name: person.name })}</div><div className="truncate font-sans text-[12.5px] text-ink-soft">{person.relation} · {t(`world.${person.world}`)}</div></div></div>}>
      <div inert={edit || confirmDel || (!serviceMode && !!sample) || selectedPhoto !== null||importOpen || storyOpen}>
      <GearGroup title={t('gear.profile')} action={<button disabled={!!moving || photoBusy || !!photoPending.current} onClick={() => serviceMode && !managed ? unavailable() : setEdit(true)} className="min-h-11 px-2 text-[13px] text-sky-deep disabled:opacity-50">{t('common.edit')}</button>}>
        <Row k={t('gear.called')} v={person.name} />
        {person.realName && <Row k={t('gear.realName')} v={person.realName} />}
        <Row k={t('gear.relation')} v={person.relation} />
        {person.calledMe && <Row k={t('gear.calledMe')} v={person.calledMe} />}
        {person.birthday && <Row k={t('gear.birthday')} v={person.birthday} />}
        {person.years && <Row k={t('gear.years')} v={person.years} />}
        {person.place && <Row k={t('gear.place')} v={person.place} />}
      </GearGroup>

      <GearGroup title={t('gear.material')} action={!serviceMode && <span className="text-[12px] text-muted">{isZh(lang) ? '预览示例' : 'Preview samples'}</span>}>
        <div className="px-4 py-3.5 flex items-center gap-4">
          <div className="relative h-14 w-14 shrink-0"><ArcRing size={56} lit={lit} track="rgba(52,66,122,0.14)" stroke={2} /><span className="absolute inset-0 flex items-center justify-center font-mono text-[12px] text-ink">{lit.filter(Boolean).length}/6</span></div>
          <div><div className="text-[15px] text-ink">{t('gear.clarity')}</div><div className="text-[12.5px] text-muted mt-0.5">{t('gear.clarity.note')}</div></div>
        </div>
        {!serviceMode && <div className="px-3 pb-3 grid grid-cols-4 gap-2">
          {(['photos', 'voice', 'video', 'chat'] as const).map((k) => {
            const Icon = { photos: I.Photo, voice: I.Voice, video: I.Video, chat: I.Story }[k]
            return (
              <button key={k} onClick={() => feed(k)} className="flex flex-col items-center gap-1.5 rounded-2xl bg-black/[0.03] py-3 active:scale-95 transition-transform">
                <span className="h-10 w-10 flex items-center justify-center rounded-full bg-paper text-sky-deep"><Icon className="h-5 w-5" /></span>
                <span className="text-[11.5px] text-ink-soft">{t(`media.${k}`)}</span>
              </button>
            )
          })}
        </div>}
        {serviceMode&&memoryImports&&person.serverId&&person.serverVersion&&<MemoryImport personId={person.serverId} personVersion={person.serverVersion} personName={person.name} service={memoryImports} layer={importLayer} onOpen={setImportOpen} onBusy={busy=>{editorBusy.current=busy}} onChanged={say} reload={managed?.reload}/>}
      </GearGroup>

      <GearGroup title={t('gear.face')}>
        <div className="px-4 py-3.5">
          {serviceMode && <MaterialGuidance field="personPhoto" zh={zh} id="gear-photo-scope" />}
          {serviceMode && person.photoUpdate && !photoPending.current && <div role="status" className="mb-2 flex items-center justify-between gap-2 text-sm text-ink-soft">
            <span>{person.photoUpdate === 'pending'
              ? (zh ? '照片处理好后会自动加入。重新选图将替换本次选择。' : 'Photos will be added when ready. A new selection replaces this one.')
              : person.photoUpdate === 'rejected' ? (zh ? '这组照片中有图片违规，未添加新照片。请换图。' : 'A photo violated our rules. No new photos were added. Choose different photos.')
              : (zh ? '新照片未能添加，请重新选择。' : 'Photos couldn’t be added. Please choose again.')}</span>
            <button type="button" className="min-h-11 shrink-0 text-sky-deep" disabled={photoBusy || !!photoPending.current} onClick={() => void savePhotos(person.photoMedia ?? [])}>{person.photoUpdate === 'pending' ? (zh ? '取消添加' : 'Cancel') : (zh ? '知道了' : 'Dismiss')}</button>
          </div>}
          <div className="flex gap-3 overflow-x-auto scroll-quiet pb-1">
            {(serviceMode ? (person.photoMedia ?? []).map((_, index) => person.photos?.[index] ?? '') : photos).map((src, index) => <button disabled={photoBusy || !!photoPending.current} key={serviceMode ? person.photoMedia?.[index].id : src.slice(-30)} onClick={() => serviceMode ? setSelectedPhoto(index) : onUpdate({ avatar: src })} aria-label={isZh(lang) ? `选择第${index + 1}张照片` : `Choose photo ${index + 1}`} aria-pressed={serviceMode ? index === 0 : person.avatar === src} className={`h-14 w-14 shrink-0 rounded-full overflow-hidden ring-2 transition-all ${(serviceMode ? index === 0 : person.avatar === src) ? 'ring-sun scale-105' : 'ring-line'}`}>{src ? <img src={src} alt="" className="h-full w-full object-cover" /> : <I.Photo className="mx-auto h-5 w-5" />}</button>)}
            {!serviceMode && FACE_ALBUM.filter((a) => !photos.includes(a.src)).slice(0, 3).map((a, index) => <button key={a.src} onClick={() => serviceMode ? unavailable() : onUpdate({ avatar: a.src, photos: [...(person.photos ?? []), a.src] })} aria-label={isZh(lang) ? `选择第${photos.length + index + 1}张照片` : `Choose photo ${photos.length + index + 1}`} aria-pressed={person.avatar === a.src} className="h-14 w-14 shrink-0 rounded-full overflow-hidden ring-2 ring-line opacity-60"><img src={a.src} alt="" className="h-full w-full object-cover" /></button>)}
            <label className="relative h-14 w-14 shrink-0 rounded-full border border-dashed border-line flex items-center justify-center text-muted cursor-pointer focus-within:ring-2 focus-within:ring-sky"><I.Plus className="h-5 w-5" /><input type="file" ref={photoInput} aria-label={zh ? '添加人物照片' : 'Add character photos'} aria-describedby={serviceMode ? 'gear-photo-scope' : undefined} accept={serviceMode ? 'image/jpeg,image/png,image/webp' : 'image/*'} multiple disabled={photoBusy || !!photoPending.current} className="sr-only" onChange={(e) => { void addPhotos(e.target.files); e.target.value = '' }} /></label>
          </div>
          <p className="mt-2 text-[12px] text-muted">{t('gear.face.note')}</p>
          {!!reviewSelection.length && !photoBusy && <div className="mt-2 scroll-my-4 rounded-xl focus-visible:outline-sky-deep"
            ref={revealPhotoStep} data-photo-selection="" role="group" tabIndex={-1} aria-label={zh ? '待保存的照片' : 'Unsaved photos'}>
            <div className="flex gap-2 overflow-x-auto">
              {reviewSelection.map((src, index) => <img key={index} src={src} alt={zh ? `待保存的照片 ${index + 1}` : `Unsaved photo ${index + 1}`} className="size-14 shrink-0 rounded-xl object-cover" />)}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 text-sm">
              <button type="button" className="min-h-12 font-semibold text-sky-deep" onClick={() => void continuePhotos()}>
                {zh ? '继续保存照片' : 'Continue saving photos'}
              </button>
              <button type="button" className="min-h-12 text-ink-soft" onClick={() => {
                setReviewSelection([])
                photoInput.current?.focus()
              }}>
                {zh ? '移除所选' : 'Clear selection'}
              </button>
            </div>
          </div>}
          {!!photoPreview.length && (photoPending.current || person.photoUpdate === 'pending') && <div ref={revealPhotoStep} className="mt-2 scroll-my-4">
            <div className="flex flex-wrap gap-2">
              {photoPreview.map((src, index) => <img key={index} src={src} alt={zh ? `本机预览第${index + 1}张照片` : `Local preview of photo ${index + 1}`} className="h-14 w-14 rounded-full object-cover" />)}
            </div>
            <p role="status" className="mt-1.5 text-[13px] text-ink-soft">{uploadingPhotos
              ? zh ? '本机预览 · 正在上传…' : 'Local preview · Uploading…'
              : zh ? '仅在本机预览' : 'Local preview only'}</p>
          </div>}
          {photoBusy && !uploadingPhotos && <p role="status" className="mt-2 text-[13px] text-ink-soft">{zh ? '正在保存照片…' : 'Saving photos…'}</p>}
          {photoFailure && <div ref={revealPhotoStep} role="alert" className="mt-2 scroll-my-4 text-[13px] text-ink-soft"><p>{photoFailure.text}</p>
            {photoPending.current && <button disabled={photoBusy} className="min-h-11 text-sky-deep" onClick={() => { if (photoPending.current) void savePhotos(photoPending.current) }}>{zh ? '重试保存照片' : 'Retry photo save'}</button>}
            <button disabled={photoBusy} className="ml-4 min-h-11 text-sky-deep" onClick={() => { void managed?.reload().then(() => { photoPending.current = null; setPhotoFailure(null); setPhotoPreview([]) }).catch(error => setPhotoFailure(managementFailure(error, zh))) }}>{zh ? '查看最新资料' : 'View latest profile'}</button>
          </div>}
        </div>
        {offlineModels && !serviceMode ? <div className="px-4 pb-2">
          <ReferenceVoice owner={voiceOwner} localId={person.localId} />
          {localReader ? <ReadingVoicePicker profile={person} onChange={readingVoice => onUpdate({ readingVoice })}
            onTimbre={voiceTimbre => onUpdate({ voiceTimbre })} />
            : <p className="py-2 text-[13px] text-ink-soft">{zh ? '朗读使用手机已安装的离线声音。' : 'Reading uses offline voices installed on this phone.'}</p>}
        </div> : <Row k={t('gear.voice')} v={serviceMode ? person.hasVoice ? managed?.voiceContext && person.readyVoice ? (zh ? '原声已保存 · 可在此聆听' : 'Original recording saved · listen here') : (zh ? '原声已保存' : 'Original recording saved') : (zh ? '暂无保存的原声' : 'No original recording saved') : person.hasVoice ? t('gear.voice.on') : t('gear.voice.off')} />}
        {serviceMode&&managed?.voiceContext&&<details className="px-4 pb-4"><summary onClick={event=>{if(voiceBusy.current)event.preventDefault()}} className="cursor-pointer min-h-11 py-3 text-[13px] text-sky-deep">{zh?'保存或管理原声':'Save or manage original voice'}</summary><PersonVoiceInput context={managed.voiceContext} targetId={managed.voiceContext.draftId} readyVoice={person.readyVoice} ensureTarget={async()=>managed.voiceContext!} onBind={async id=>{await managed.save({voiceId:id})}} onBusy={busy=>{voiceBusy.current=busy}}/></details>}
      </GearGroup>

      <GearGroup title={t('gear.tone')} action={<button disabled={profileBusy} onClick={() => openDetail('personality')} className="text-[13px] text-sky-deep">{t('gear.add')}</button>}>
        <div className="px-4 py-1">
          <label className="flex min-h-11 items-center justify-between gap-3 text-[14px] text-ink-soft">
            {t('gear.tone.label')}
            <select className="min-h-11 min-w-0 cursor-pointer bg-transparent text-right text-[14.5px] text-sky-deep disabled:opacity-60"
              disabled={profileBusy || !!toneChange?.reload || !!moving || photoBusy || !!photoPending.current}
              value={person.conversationTone ?? ''} onChange={event => {
                const value = event.target.value
                if (!value) void changeTone(null)
                else {
                  const tone = TONES.find(option => option === value)
                  if (tone) void changeTone(tone)
                }
              }}>
              <option value="">{toneLabel(null)}</option>
              {TONES.map(tone => <option key={tone} value={tone}>{toneLabel(tone)}</option>)}
            </select>
          </label>
          {toneChange && (toneChange.error
            ? <div role="alert" className="text-sm text-coral">{toneChange.error}
                <button type="button" disabled={profileBusy} className="ml-2 min-h-11 text-sky-deep" onClick={() => void changeTone(toneChange.value, toneChange.reload)}>
                  {toneChange.reload ? zh ? '读取最新资料' : 'Reload profile' : t('gear.tone.retry', { tone: toneLabel(toneChange.value) })}
                </button>
              </div>
            : <p role="status" className="pb-2 text-sm text-ink-soft">{toneChange.reload ? zh ? '正在读取…' : 'Loading…' : t('gear.tone.saving', { tone: toneLabel(toneChange.value) })}</p>)}
        </div>
        {(person.personality.length > 0 || !!person.catchphrase || adding === 'personality') && <div className="px-4 py-3.5">
          <div className="flex flex-wrap gap-2">{person.personality.map((trait, index) => <button key={index} disabled={profileBusy} aria-label={(zh?'调整习惯，':'Edit habit, ')+trait} onClick={()=>openDetail('personality',trait)} className="min-h-11 rounded-full bg-black/[0.04] px-3 py-1.5 text-left text-[13.5px] text-ink-soft">{trait}</button>)}</div>
          {person.catchphrase && <p className="mt-2.5 text-[14px] text-ink-soft">“{person.catchphrase}”</p>}
          {adding === 'personality' && <><AddInline serviceMode={serviceMode} busy={profileBusy} value={val} setValue={setVal} onDone={() => void saveDetail('personality')} placeholder={t('gear.tone.ph')} />
            {originalTrait !== null && <div className="flex gap-4"><button disabled={profileBusy} onClick={()=>setAdding(null)} className="min-h-11 text-sm text-muted">{t('common.cancel')}</button><button disabled={profileBusy} onClick={()=>void saveDetail('personality',true)} className="min-h-11 text-sm text-coral">{zh?'移除这条习惯':'Remove this habit'}</button></div>}</>}
          {adding === 'personality' && detailFeedback}
        </div>}
      </GearGroup>

      <GearGroup title={t('gear.life')} action={<button disabled={profileBusy} onClick={() => openDetail('life')} className="text-[13px] text-sky-deep">{t('gear.add')}</button>}>
        <div className="px-4 py-3.5">
          {(serviceMode || person.sourceStory?.trim()) && <button type="button" className="mb-1 min-h-11 text-[14.5px] text-sky-deep underline" onClick={() => setStoryOpen(true)}>{zh ? '查看你写的人物故事原文' : 'Read your original story'}</button>}
          <ul className="space-y-1.5">{person.life.map((l, i) => <li key={i} className="flex gap-2 text-[14.5px] text-ink-soft"><span className="text-sun-deep">·</span>{l}</li>)}</ul>
          {adding === 'life' && <AddInline serviceMode={serviceMode} busy={profileBusy} value={val} setValue={setVal} onDone={() => void saveDetail('life')} placeholder={t('gear.life.ph')} />}
          {adding === 'life' && detailFeedback}
        </div>
      </GearGroup>

      <GearGroup title={t('gear.unknown')} action={<button disabled={profileBusy} onClick={() => openDetail('unknowns')} className="text-[13px] text-sky-deep">{t('gear.add')}</button>}>
        <div className="px-4 py-3.5">
          <p className="text-[12.5px] text-muted">{t('gear.unknown.note')}</p>
          <ul className="mt-1.5 space-y-1">{person.unknowns.map((l, i) => <li key={i} className="flex gap-2 text-[14px] text-muted"><span>·</span>{l}</li>)}</ul>
          {adding === 'unknowns' && <AddInline serviceMode={serviceMode} busy={profileBusy} value={val} setValue={setVal} onDone={() => void saveDetail('unknowns')} placeholder={t('gear.unknown.ph')} />}
          {adding === 'unknowns' && detailFeedback}
        </div>
      </GearGroup>

      <GearGroup title={t('gear.world')} action={managed && (moveError?.kind === 'conflict' || moveError?.kind === 'missing') ? <button disabled={!!moving || photoBusy || !!photoPending.current} onClick={() => { void reloadForMove() }} className="min-h-11 text-[13px] text-sky-deep disabled:opacity-50">{moving === 'reload' ? zh ? '正在读取…' : 'Loading…' : zh ? '查看最新资料' : 'View latest profile'}</button> : undefined}>
        {WORLD_IDS.map((w) => {
          const here = person.world === w
          const others = people.filter((p) => p.world === w && p.id !== person.id)
          return (
            <div key={w} className="flex items-center gap-3 px-4 py-3">
              <Lens world={w} size={42} name=" " />
              <div className="flex-1 min-w-0">
                <div className="font-serif text-[17px] text-ink">{t(`world.${w}`)}</div>
                <div className="text-[12px] text-muted truncate">{others.length ? t('gear.world.with', { names: others.map((p) => p.name).join('、') }) : t(`world.${w}.law`)}</div>
              </div>
              {here ? <span className="font-mono text-[10px] tracking-[0.16em] text-sun-deep">{t('gear.world.here')}</span> : <button disabled={!!moving || photoBusy || !!photoPending.current || moveError?.kind === 'conflict' || moveError?.kind === 'missing'} aria-busy={moving === w} onClick={() => { void move(w) }} className="rounded-full ring-1 ring-line px-3.5 py-1.5 text-[13px] text-ink-soft active:bg-black/[0.04] disabled:opacity-50">{t('gear.world.move')}</button>}
            </div>
          )
        })}
      </GearGroup>


      <GearGroup title={t('gear.a11y')}>
        <Switch on={large} onToggle={onToggleLarge} label={t('me.large')} desc={t('me.large.desc')} />
        <Switch on={readAloud} onToggle={onToggleRead} label={t('me.read')} desc={t('me.read.desc')} />
      </GearGroup>

      <GearGroup title={t('gear.privacy')}>
        <Row k={t('gear.privacy.chat')} v={serviceMode ? zh ? '保存在当前账号，仅自己可见' : 'Saved in your current account, visible only to you' : t('gear.privacy.chat.v')} />
        <Row k={t('gear.privacy.material')} v={t('gear.privacy.material.v')} />
        <p className="px-4 py-3.5 text-[13px] leading-relaxed text-ink-soft">{t('ai.body')}</p>
      </GearGroup>

      <button disabled={!!moving || photoBusy || !!photoPending.current} onClick={() => { setRemoveError(null); setConfirmDel(true) }} className="mt-2 w-full rounded-2xl ring-1 ring-line py-3.5 text-[14px] text-muted active:bg-black/[0.03] disabled:opacity-50">{t('gear.delete')}</button>
      </div>

      <div ref={importLayer}/>
      {storyOpen && <PersonStoryReader person={person} managed={managed} serviceAccount={serviceMode} onClose={() => setStoryOpen(false)} />}

      {selectedPhoto !== null && managed && <Sheet onClose={() => { if (!photoBusy) setSelectedPhoto(null) }} title={zh ? '人物照片' : 'Character photo'}>
        <div className="space-y-3">
          {person.photos?.[selectedPhoto] && <img src={person.photos[selectedPhoto]} alt="" className="mx-auto max-h-64 max-w-full rounded-2xl object-contain" />}
          <button disabled={photoBusy || !!photoPending.current} className="w-full rounded-full btn-dark py-3.5 text-[15px]" onClick={() => { const items = person.photoMedia ?? []; void savePhotos([items[selectedPhoto], ...items.filter((_, index) => index !== selectedPhoto)]) }}>{zh ? '用作头像' : 'Use as portrait'}</button>
          <button disabled={photoBusy || !!photoPending.current} className="w-full rounded-full ring-1 ring-line py-3.5 text-[15px]" onClick={() => { void savePhotos((person.photoMedia ?? []).filter((_, index) => index !== selectedPhoto)) }}>{zh ? '移除照片' : 'Remove photo'}</button>
          {photoFailure && <p role="alert" className="text-[13px] text-ink-soft">{photoFailure.text}</p>}
          {photoFailure && photoPending.current && <button disabled={photoBusy} className="w-full py-3 text-sky-deep" onClick={() => { if (photoPending.current) void savePhotos(photoPending.current) }}>{zh ? '重试保存照片' : 'Retry photo save'}</button>}
        </div>
      </Sheet>}
      {edit && <EditProfile person={person} managed={managed} onBusyChange={busy => { editorBusy.current = busy }} onClose={() => setEdit(false)} onSave={(p) => { onUpdate(p); setEdit(false); say(t('gear.saved')) }} onSaved={() => { setEdit(false); say(t('gear.saved')) }} />}
      {!serviceMode && sample && (
        <Sheet onClose={closeSample} title={`${t(`media.${sample.kind}`)} · ${isZh(lang) ? '本地示例' : 'Local sample'}`}
          footer={<div className="flex gap-2.5"><button onClick={closeSample} className="rounded-full px-6 py-3 text-[15px] text-ink-soft">{t('common.cancel')}</button><button onClick={confirmSample} className="flex-1 rounded-full btn-dark py-3 text-[16px] font-semibold">{isZh(lang) ? '添加这份示例' : 'Add this sample'}</button></div>}>
          <p className="text-[13px] leading-relaxed text-muted">{isZh(lang) ? '仅用于体验，不来自你上传的资料。' : 'For trying the app, not taken from your uploaded material.'}</p>
          <div className="mt-4 space-y-4 text-[15px] leading-relaxed text-ink-soft">
            {sample.data.personality && <section><h3 className="mb-1 text-[12px] text-muted">{t('gear.tone')}</h3><p>{sample.data.personality.join(isZh(lang) ? '、' : ', ')}</p></section>}
            {sample.data.life && <section><h3 className="mb-1 text-[12px] text-muted">{t('gear.life')}</h3>{sample.data.life.map((item) => <p key={item}>{item}</p>)}</section>}
            {sample.data.memory && <section><h3 className="mb-1 font-serif text-[18px] text-ink">{sample.data.memory.title}</h3><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{sample.data.memory.body}</p></section>}
            {sample.data.voice && <section><h3 className="mb-1 text-[12px] text-muted">{t('gear.voice')}</h3><p>{isZh(lang) ? '启用示例声音' : 'Enable the sample voice'}</p></section>}
          </div>
        </Sheet>
      )}
      {confirmDel && (
        <Sheet onClose={closeDelete} title={t('del.title', { name: person.name })}
          footer={<div className="flex gap-2.5"><button disabled={!!removing} onClick={closeDelete} className="flex-1 rounded-full ring-1 ring-line py-3 text-[16px] text-ink disabled:opacity-50">{t('del.cancel')}</button><button disabled={!!removing || removeError?.kind === 'conflict' || removeError?.kind === 'missing'} aria-busy={removing === 'remove'} onClick={() => { void remove() }} className="rounded-full bg-coral text-white px-7 py-3 text-[15px] font-semibold disabled:opacity-50">{removing === 'remove' ? zh ? '正在删除…' : 'Deleting…' : t('del.confirm')}</button></div>}>
          <div aria-busy={!!removing}>
            <p className="text-[14.5px] leading-relaxed text-ink-soft">{t('del.body')}</p>
            {removeError && <p role="alert" className="mt-3 text-[13px] leading-relaxed text-coral">{removeError.text}</p>}
            {managed && (removeError?.kind === 'conflict' || removeError?.kind === 'missing') && <button disabled={!!removing} onClick={() => { void reloadForDelete() }} className="mt-2 min-h-11 text-[14px] text-sky-deep disabled:opacity-50">{removing === 'reload' ? zh ? '正在读取…' : 'Loading…' : zh ? '查看最新资料' : 'View latest profile'}</button>}
          </div>
        </Sheet>
      )}
      {msg && <Toast text={msg} />}
    </Sheet>
  )
}
function GearGroup({ title, action, children }: { title: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="person-settings-group mb-5">
      <header className="mb-1 px-1 flex items-center justify-between"><h3 className="text-[13px] font-medium tracking-[0.04em] text-ink-soft">{title}</h3>{action}</header>
      <div className="rounded-2xl glass-light divide-y divide-line overflow-hidden">{children}</div>
    </section>
  )
}
function AddInline({ value, setValue, onDone, placeholder, busy=false, serviceMode }: { value: string; setValue: (v: string) => void; onDone: () => void; placeholder: string; busy?:boolean; serviceMode: boolean }) {
  const {t,lang}=useI18n()
  return (
    <>
    {serviceMode && <MaterialGuidance field="story" zh={isZh(lang)} id="gear-detail-scope" />}
    <div className="mt-3 flex items-center gap-2 animate-rise">
      <input autoFocus disabled={busy} aria-describedby={serviceMode ? 'gear-detail-scope' : undefined} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) { e.preventDefault(); onDone() } }} placeholder={placeholder} className="flex-1 rounded-xl bg-paper ring-1 ring-sky/40 px-3.5 py-2.5 text-[15px] text-ink outline-none" />
      <button disabled={busy} onClick={onDone} aria-label={t('common.save')} className="h-10 w-10 rounded-xl btn-dark flex items-center justify-center"><I.Check className="h-4 w-4" /></button>
    </div>
    </>
  )
}
export function EditProfile({ person, managed, onSave, onSaved, onBusyChange, onClose }: {
  person: Person; managed?: PersonManagement; onSave: (p: Partial<Person>) => void; onSaved: () => void
  onBusyChange: (busy: boolean) => void; onClose: () => void
}) {
  const { t, lang } = useI18n()
  const zh = isZh(lang)
  const [f, setF] = useState({ name: person.name, realName: person.realName ?? '', relation: person.relation, calledMe: person.calledMe ?? '', birthday: person.birthday ?? '', years: person.years ?? '', place: person.place ?? '',catchphrase:person.catchphrase })
  const [pending, setPending] = useState<'save' | 'reload' | null>(null)
  const [failure, setFailure] = useState<ManagementFailure | null>(null)
  const active = useRef(false)
  const close = () => { if (!active.current) onClose() }
  async function save() {
    if (active.current || failure?.kind === 'conflict' || failure?.kind === 'missing') return
    const values = Object.fromEntries(Object.entries(f).map(([key, value]) => [key, value.trim()])) as typeof f
    if (managed) {
      const limits = { name: 80, relation: 40, realName: 80, calledMe: 80, birthday: 5, years: 120, place: 200,catchphrase:500 }
      if (!values.name || !values.relation || (Object.keys(limits) as (keyof typeof f)[]).some(key => [...values[key]].length > limits[key])) {
        setFailure({ kind: 'other', text: zh ? '请填写称呼与关系，并检查各项内容是否过长。' : 'Enter a name and relationship, and check that the fields are not too long.' })
        return
      }
      if (values.birthday) {
        const match = /^(\d{2})-(\d{2})$/.exec(values.birthday)
        const month = Number(match?.[1]), day = Number(match?.[2])
        const days = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
        if (!match || month < 1 || month > 12 || day < 1 || day > days[month - 1]) {
          setFailure({ kind: 'other', text: zh ? '生日请填写有效的月-日，例如 03-15。' : 'Enter a valid MM-DD birthday, for example 03-15.' })
          return
        }
      }
    }
    const patch: Partial<Person> = {
      name: values.name || person.name, relation: values.relation || person.relation,
      realName: values.realName || undefined, calledMe: values.calledMe || undefined,
      birthday: values.birthday || undefined, years: values.years || undefined, place: values.place || undefined,
      catchphrase:values.catchphrase,
    }
    if (!managed) { onSave(patch); return }
    active.current = true
    onBusyChange(true)
    setPending('save')
    setFailure(null)
    try { await managed.save(patch); onSaved() }
    catch (error) { setFailure(managementFailure(error, zh)) }
    finally { active.current = false; onBusyChange(false); setPending(null) }
  }
  async function reload() {
    if (!managed || active.current) return
    active.current = true
    onBusyChange(true)
    setPending('reload')
    try { await managed.reload(); onClose() }
    catch (error) { setFailure(managementFailure(error, zh)) }
    finally { active.current = false; onBusyChange(false); setPending(null) }
  }
  const field = (k: keyof typeof f, label: string, ph?: string) => (
    <label className="block"><span className="text-[12px] text-muted">{label}</span>
      <input disabled={!!pending} aria-describedby={managed ? 'gear-profile-scope' : undefined} value={f[k]} onChange={(e) => { setF({ ...f, [k]: e.target.value }); if (failure?.kind === 'other') setFailure(null) }} placeholder={ph} className="mt-1.5 w-full rounded-2xl bg-paper ring-1 ring-line px-4 py-3 text-[15.5px] text-ink outline-none focus:ring-sky/50 placeholder:text-muted disabled:opacity-60" /></label>
  )
  return (
    <Sheet tall onClose={close} title={t('edit.title')}
      footer={<div className="flex gap-2.5"><button disabled={!!pending} onClick={close} className="rounded-full px-6 py-3 text-[15px] text-ink-soft disabled:opacity-50">{t('common.cancel')}</button><button disabled={!!pending || failure?.kind === 'conflict' || failure?.kind === 'missing'} aria-busy={pending === 'save'} onClick={() => { void save() }} className="flex-1 rounded-full btn-dark py-3 text-[16px] font-semibold disabled:opacity-50">{pending === 'save' ? zh ? '正在保存…' : 'Saving…' : t('common.save')}</button></div>}>
      <div className="space-y-4" aria-busy={!!pending}>
        {managed && <MaterialGuidance field="story" zh={zh} id="gear-profile-scope" />}
        {field('name', t('gear.called'))}
        {field('realName', t('gear.realName'))}
        {field('relation', t('gear.relation'))}
        {field('calledMe', t('gear.calledMe'))}
        {field('birthday', t('gear.birthday'), t('seek.time.birthday.ph'))}
        {field('catchphrase', zh?'口头禅':'Catchphrase')}
        {field('years', t('gear.years'), t('seek.time.years.ph'))}
        {field('place', t('gear.place'), t('seek.place.ph'))}
        {failure && <p role="alert" className="text-[13px] leading-relaxed text-coral">{failure.text}</p>}
        {managed && (failure?.kind === 'conflict' || failure?.kind === 'missing') && <button disabled={!!pending} onClick={() => { void reload() }} className="min-h-11 text-[14px] text-sky-deep disabled:opacity-50">{pending === 'reload' ? zh ? '正在读取…' : 'Loading…' : zh ? '查看最新资料' : 'View latest profile'}</button>}
      </div>
    </Sheet>
  )
}

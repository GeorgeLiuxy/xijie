import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type ComponentProps,
} from "react"
import { Sheet as BaseSheet } from "./ui"
import { isZh, useI18n } from "./i18n"
import {
  createReportClient,
  ContentReportError,
  type ReportContext,
  type ReportTarget,
  type ReportAction,
  type ContentReport,
} from "./serviceReports"
type ReportPreview = { at?: number; text?: string; photo?: boolean }
const reference = (id: string) => '#' + id.replace(/-/g, '').slice(-8).toUpperCase()
const Reports = createContext<{
  open: (target: ReportTarget, preview?: ReportPreview) => void
  history: () => void
} | undefined>(undefined)
function Sheet(props: ComponentProps<typeof BaseSheet>) {
  return (
    <div className="absolute inset-0 z-[155]">
      <BaseSheet {...props} />
    </div>
  )
}
export const useContentReports = () => useContext(Reports)
export function ReportHistoryButton() {
  const reports = useContentReports(),
    { lang } = useI18n()
  return reports ? (
    <button
      onClick={reports.history}
      className="my-3 w-full rounded-xl ring-1 ring-line px-4 py-3 text-left text-sm text-ink"
    >
      {isZh(lang) ? "举报记录与处理进度" : "Your reports and progress"}
    </button>
  ) : null
}
export function ContentReports({
  context,
  children,
  onRestricted,
}: {
  context?: ReportContext
  children: ReactNode
  onRestricted?: (type: ReportTarget["subjectType"]) => void
}) {
  const { lang } = useI18n(),
    zh = isZh(lang),
    client = useMemo(
      () => (context ? createReportClient(context) : undefined),
      [context?.accountId, context?.sessionId],
    ),
    alive = useRef(true), stateOwner = useRef(client), currentClient = useRef(client)
  currentClient.current = client
  const restricted = useRef(onRestricted)
  restricted.current = onRestricted
  const seenRestrictions = useMemo(() => new Set<string>(), [client])
  const [target, setTarget] = useState<ReportAction | null>(null),
    [summary, setSummary] = useState(""),
    [showHistory, setHistory] = useState(false),
    [reason, setReason] = useState(""),
    [note, setNote] = useState(""),
    [pending, setPending] = useState(false),
    [frozen, setFrozen] = useState(false),
    [error, setError] = useState(""),
    [saved, setSaved] = useState<ContentReport | null>(null),
    [rows, setRows] = useState<ContentReport[]>([]),
    [cursor, setCursor] = useState<string | null>(null)
  const appeal = target?.subjectType === "appeal"
  const subjects = {
    message: zh ? "对话消息" : "Message",
    post: zh ? "动态" : "Post",
    comment: zh ? "评论" : "Comment",
    contribution: zh ? "共创投稿" : "Contribution",
  }
  const reasons = {
    harmful: zh ? "有害内容" : "Harmful content",
    privacy: zh ? "隐私问题" : "Privacy",
    impersonation: zh ? "冒用身份" : "Impersonation",
    spam: zh ? "垃圾内容" : "Spam",
    other: zh ? "其他" : "Other",
  }
  // Reset only report UI during render, without remounting the application's children.
  if (stateOwner.current !== client) {
    stateOwner.current = client
    setTarget(null); setSummary(''); setHistory(false); setReason(''); setNote(''); setPending(false)
    setFrozen(false); setError(''); setSaved(null); setRows([]); setCursor(null)
  }
  const current = () => alive.current && currentClient.current === client
  useEffect(() => {
    alive.current = true
    client?.activate()
    return () => {
      alive.current = false
      client?.dispose()
    }
  }, [client])
  const load = async (append = false) => {
    if (!client) return
    setPending(true)
    setError("")
    try {
      const result = await client.list(
        append ? (cursor ?? undefined) : undefined,
      )
      if (current()) {
        const affected = new Set(result.data.flatMap(row => {
          if (row.decision !== "restrict_visibility" || !row.subjectType || seenRestrictions.has(row.id)) return []
          seenRestrictions.add(row.id)
          return [row.subjectType]
        }))
        for (const type of affected) restricted.current?.(type)
        setRows((old) => (append ? [...old, ...result.data] : result.data))
        setCursor(result.nextCursor)
      }
    } catch (problem) {
      if (current())
        setError(
          problem instanceof ContentReportError && problem.status === 401
            ? zh ? '登录已过期，请重新登录后查看举报进度。' : 'Your session expired. Sign in again to view report progress.'
            : zh ? '暂时没能打开举报记录，请点「刷新进度」再试一次。' : 'Reports could not be opened. Select Refresh progress to try again.',
        )
    } finally {
      if (current()) setPending(false)
    }
  }
  const api = useMemo(
    () =>
      client
        ? {
            open(t: ReportAction, preview?: ReportPreview) {
              // Only the local confirmation sheet sees this description. Never add
              // excerpts or image data to the request, retry journal or history.
              const length = Array.from(preview?.text?.trim() ?? '').length
              setSummary([
                preview?.at && Number.isFinite(preview.at) ? new Date(preview.at).toLocaleString(lang, {dateStyle:"short", timeStyle:"short"}) : '',
                preview?.photo ? (zh ? '含图片' : 'Includes photo') : '',
                length ? (zh ? length + ' 字' : length + ' characters') : '',
              ].filter(Boolean).join(' · '))
              setTarget(t)
              setHistory(false)
              setSaved(null)
              setError("")
              setNote("")
              setReason("")
              try {
                const old = client.pending(t)
                setReason(old?.body.reason ?? "")
                setNote(old?.body.note ?? "")
                setFrozen(!!old)
              } catch {
                setFrozen(true)
                setError(
                  zh
                    ? "暂时无法恢复提交记录，请稍后重试。"
                    : "The pending report could not be recovered. Please retry later.",
                )
              }
            },
            history() {
              setSummary('')
              setTarget(null)
              setHistory(true)
              setRows([])
              setCursor(null)
              void load()
            },
          }
        : undefined,
    [client, zh, lang],
  )
  const submit = async () => {
    if (!client || !target || pending || (appeal ? !note.trim() : !reason)) return
    setPending(true)
    setError("")
    setFrozen(true)
    try {
      const result = await client.submit(target, reason, note)
      if (current()) setSaved(result)
    } catch (problem) {
      if (current()) {
        try { setFrozen(!!client.pending(target)) } catch { setFrozen(true) }
        setError(
          problem instanceof ContentReportError && problem.status === 429
            ? zh ? "提交次数较多，请稍后再试。" : "Too many requests. Please try again later."
            : problem instanceof ContentReportError && ["APPEAL_NOT_ALLOWED", "APPEAL_ALREADY_EXISTS"].includes(problem.code)
            ? zh ? "这条举报已不能再次复核。请返回并刷新进度。" : "Another review is no longer available. Go back and refresh your reports."
            : problem instanceof ContentReportError && problem.status === 412
            ? zh ? "内容已发生变化，请返回后查看最新记录。" : "The content has changed. Go back to check the latest report."
            : problem instanceof ContentReportError && problem.code === "RECOVERY_STORAGE_UNAVAILABLE"
            ? zh ? "无法安全保存提交记录，请检查浏览器存储后重试。" : "Unable to store the submission securely. Check your browser storage and retry."
            : problem instanceof ContentReportError && problem.code === "CONTENT_REPORTS_UNAVAILABLE"
            ? zh ? "暂时无法受理，请稍后重试。你的说明已保留。" : "Reporting is temporarily unavailable. Your note is kept for retry."
            :
          problem instanceof ContentReportError && problem.status === 400
            ? zh ? '请检查举报原因和补充说明，再试一次。' : 'Review the reason and note, then submit again.'
            : problem instanceof ContentReportError && problem.status === 401
              ? zh ? '登录已过期，说明已保留，请重新登录后再试。' : 'Your session expired. Your note is kept; sign in again and retry.'
              : problem instanceof ContentReportError && problem.status === 404
                ? zh ? '暂时无法打开这条内容。请返回后查看举报记录。' : 'This content is unavailable. Go back and check your reports.'
                : zh ? '还没收到提交结果，说明已保留。点「重试这次提交」即可，不会重复提交。' : 'Submission is not yet confirmed. Your note is kept. Select Retry submission; it will not create a duplicate report.',
        )
      }
    } finally {
      if (current()) setPending(false)
    }
  }
  const close = () => {
    if (!pending) {
      setTarget(null)
      setSummary('')
      setSaved(null)
      setError("")
      setNote("")
      if (appeal) api?.history()
      else setHistory(false)
    }
  }
  return (
    <Reports.Provider value={api}>
      <div className="contents" inert={!!target || showHistory}>
        {children}
      </div>
      {client && target && (
        <Sheet
          title={appeal ? zh ? "申请复核" : "Request another review" : zh ? "举报与反馈" : "Report content"}
          onClose={close}
          footer={
            !saved ? (
              <>
              {error && <p role="alert" className="mb-3 text-sm leading-relaxed text-coral">{error}</p>}
              <button
                disabled={pending || (appeal ? !note.trim() : !reason)}
                onClick={() => void submit()}
                className="btn-dark w-full rounded-full py-3 disabled:opacity-50"
              >
                {pending
                  ? zh
                    ? "正在提交…"
                    : "Submitting…"
                  : frozen
                    ? zh
                      ? "重试这次提交"
                      : "Retry submission"
                    : appeal ? zh ? "提交复核申请" : "Submit review request"
                    : zh
                      ? "提交"
                      : "Submit"}
              </button>
              </>
            ) : (
              <button
                onClick={() => {
                  setTarget(null)
                  api?.history()
                }}
                className="btn-dark w-full rounded-full py-3"
              >
                {zh ? "查看处理进度" : "View progress"}
              </button>
            )
          }
        >
          {saved ? (
            <p role="status" className="text-sm leading-relaxed text-ink-soft">
              <strong className="mb-2 block text-ink">{zh ? '受理编号 ' : 'Reference '}{reference(saved.id)}</strong>
              {appeal ? zh ? "复核申请已收到，可在举报记录中查看进度。" : "Your review request was received. Follow it in your reports." : zh
                ? "已收到，会依据内容与相关规则处理。你可以在举报记录中查看进度。"
                : "Received. You can follow its progress in your reports."}
            </p>
          ) : (
            <div className="space-y-4">
              <div className="rounded-2xl bg-cloud px-4 py-3 text-sm text-ink">
                <strong>{target.subjectType === 'appeal' ? (zh ? '原举报' : 'Original report') : subjects[target.subjectType]} {reference(target.subjectId)}</strong>
                {summary && <p className="mt-1 text-xs text-ink-soft">{summary}</p>}
              </div>
              {appeal && <p className="text-sm leading-relaxed text-ink">
                {zh ? "每条举报可申请一次复核。请说明你认为需要重新考虑的地方。" : "You can request one more review per report. Tell us what we should reconsider."}
              </p>}
              {!appeal && <fieldset disabled={frozen || pending} className="min-w-0">
                <legend className="mb-2 text-sm font-medium text-ink">{zh ? "原因" : "Reason"}</legend>
                <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,8.75rem),1fr))] gap-2">
                  {Object.entries(reasons).map(([value, label]) => (
                    <label key={value} className={`flex min-h-12 min-w-0 items-center gap-2 rounded-xl border px-3 py-2 text-sm text-ink [overflow-wrap:anywhere] ${reason === value ? 'border-sky-deep bg-cloud' : 'border-line'}`}>
                      <input type="radio" name="report-reason" value={value} checked={reason === value}
                        className="size-4 shrink-0 accent-sky-deep" onChange={() => setReason(value)} />
                      {label}
                    </label>
                  ))}
                </div>
              </fieldset>}
              <p className="text-sm leading-relaxed text-ink-soft">
                {zh
                  ? "仅获授权的审核人员可按需查看。请勿填写密码、联系方式或无关的私人资料。"
                  : "Only authorized reviewers can access this report as needed. Leave out passwords, contact details and unrelated private information."}
              </p>
              <label className="block text-sm text-ink">
                {appeal ? zh ? "复核理由" : "Reason for another review" : zh ? "补充说明（选填）" : "Note (optional)"}
                <textarea
                  required={appeal}
                  disabled={frozen || pending}
                  value={note}
                  maxLength={500}
                  onChange={(e) => setNote(e.target.value)}
                  className="mt-2 min-h-28 w-full rounded-xl bg-cloud p-3"
                />
              </label>
              <p className="text-right text-xs text-muted">{note.length} / 500</p>
            </div>
          )}
        </Sheet>
      )}
      {client && showHistory && (
        <Sheet title={zh ? "举报记录" : "Your reports"} onClose={close} tall>
          <div className="space-y-3">
            {rows.map((row) => (
              <article key={row.id} className="border-b border-line py-3 [overflow-wrap:anywhere]">
                <header className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-[15px] font-semibold text-ink">
                    {row.appealOf && (zh ? "复核 · " : "Review · ")}
                    {row.subjectType ? subjects[row.subjectType] : zh ? "内容举报" : "Content report"}
                    {row.reason && " · " + reasons[row.reason]}
                  </h3>
                  <span className="rounded-full bg-cloud px-2.5 py-1 text-xs font-medium text-sky-deep">
                    {row.status === "resolved" ? zh ? "已处理" : "Resolved"
                      : row.status === "reviewing" ? zh ? "处理中" : "In review"
                      : zh ? "已收到" : "Received"}
                  </span>
                </header>
                <time className="mt-1 block text-xs text-muted" dateTime={row.createdAt}>
                  {new Date(row.createdAt).toLocaleString(lang, {dateStyle:"medium", timeStyle:"short"})}
                  {' · '}{reference(row.id)}
                  {row.appealOf && (zh ? ' · 原举报 ' : ' · Original ') + reference(row.appealOf)}
                </time>
                {row.decision && <p className="mt-3 text-sm font-medium text-ink">
                  {rows.some(other => other.appealOf === row.id) && (zh ? "初次审核 · " : "Initial review · ")}
                  {row.decision === "restrict_visibility" ? zh ? "已限制内容展示" : "Content visibility restricted"
                    : zh ? "未限制内容展示" : "No restriction applied"}
                </p>}
                {row.resolution && <p className="mt-1 whitespace-pre-wrap text-sm leading-relaxed text-ink-soft">{row.resolution}</p>}
                {row.canAppeal && !rows.some(other => other.appealOf === row.id) && <button
                  className="mt-1 min-h-11 text-sm font-semibold text-sky-deep active:opacity-70"
                  disabled={pending}
                  onClick={() => api?.open({subjectType:"appeal",subjectId:row.id})}
                >{zh ? "申请复核" : "Request another review"}</button>}
              </article>
            ))}
            {!pending && !rows.length && !error && (
              <p className="text-sm text-muted">
                {zh ? "还没有举报记录。" : "No reports yet."}
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm text-coral">
                {error}
              </p>
            )}
            {cursor && <button
              disabled={pending}
              onClick={() => void load(true)}
              className="w-full min-h-11 rounded-full ring-1 ring-line py-3 text-sm text-ink disabled:opacity-50"
            >{zh ? '查看更多记录' : 'Load more reports'}</button>}
            <button
              disabled={pending}
              onClick={() => void load(false)}
              className="w-full rounded-full ring-1 ring-line py-3 text-sm text-ink disabled:opacity-50"
            >
              {pending
                ? zh
                  ? "正在读取…"
                  : "Loading…"
                : zh ? '刷新进度' : 'Refresh progress'}
            </button>
          </div>
        </Sheet>
      )}
    </Reports.Provider>
  )
}

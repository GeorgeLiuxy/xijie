import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react"
import { ShieldWarning } from "@phosphor-icons/react"
import { isZh, useI18n } from "./i18n"
import { I, NightCtx, Sheet } from "./ui"
import type { ReportContext } from "./serviceReports"
import {
  createGovernanceClient,
  GovernanceError,
  type Measure,
  type Standing,
} from "./serviceGovernance"

const AccountStatus = createContext<{
  open: () => void
  notice: string
} | undefined>(undefined)
export const useAccountStatus = () => useContext(AccountStatus)

export function StandingNotice() {
  const status = useAccountStatus(),
    zh = isZh(useI18n().lang),
    night = useContext(NightCtx)
  if (!status?.notice) return null
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      onClick={status.open}
      className={
        "my-3 flex w-full items-center gap-3 rounded-2xl px-4 py-3 text-left " +
        (night ? "bg-white/10 text-pearl" : "bg-[#FFF0EB] text-[#843C34]")
      }
    >
      <ShieldWarning aria-hidden size={24} className="shrink-0" />
      <span className="min-w-0 flex-1 text-sm font-semibold">
        {status.notice}
        <span className="mt-0.5 block text-xs font-normal">
          {zh ? "查看原因与申诉进度" : "View details and appeals"}
        </span>
      </span>
      <I.Chevron aria-hidden className="h-4 w-4" />
    </button>
  )
}

export function Governance({
  context,
  children,
}: {
  context?: ReportContext
  children: ReactNode
}) {
  const zh = isZh(useI18n().lang),
    night = useContext(NightCtx)
  const client = useMemo(
    () => (context ? createGovernanceClient(context) : undefined),
    [context?.accountId, context?.sessionId],
  )
  const [state, setState] = useState<Standing>(),
    [disabled, setDisabled] = useState(false)
  const [open, setOpen] = useState(false),
    [edit, setEdit] = useState<string>(),
    [drafts, setDrafts] = useState<Record<string, string>>({})
  const [error, setError] = useState(""),
    [receipt, setReceipt] = useState(false),
    [busy, setBusy] = useState(false)
  const scope = useRef(client),
    generation = useRef(0),
    saving = useRef(false),
    isOpen = useRef(false)
  isOpen.current = open
  if (scope.current !== client) {
    scope.current = client
    generation.current++
    saving.current = false
    isOpen.current = false
    setOpen(false)
    setDisabled(false)
    setState(undefined)
    setEdit(undefined)
    setDrafts({})
    setError("")
    setBusy(false)
    setReceipt(false)
  }
  const selected = state?.data.find((r) => r.id === edit)
  const load = async (cursor?: string, quiet = false) => {
    if (!client || saving.current) return
    const id = ++generation.current
    if (!quiet) {
      setBusy(true)
      setError("")
      setReceipt(false)
    }
    try {
      const result = await client.list(cursor)
      if (id !== generation.current) return
      setDisabled(false)
      setState((old) =>
        cursor && old
          ? {
              ...result,
              data: [
                ...new Map(
                  [...old.data, ...result.data].map((r) => [r.id, r]),
                ).values(),
              ],
            }
          : result,
      )
    } catch (e) {
      if (id !== generation.current) return
      if (
        e instanceof GovernanceError &&
        e.status === 404 &&
        e.code === "GOVERNANCE_DISABLED"
      ) {
        setDisabled(true)
        setState(undefined)
        setOpen(false)
        setDrafts({})
        setEdit(undefined)
      } else if (!quiet)
        setError(
          zh
            ? "暂时无法获取最新状态，请稍后刷新。"
            : "Could not load the latest status. Try refreshing shortly.",
        )
    } finally {
      if (id === generation.current && !quiet) setBusy(false)
    }
  }
  useEffect(() => {
    if (!client || disabled) return
    client.activate()
    let lastSeen = Date.now()
    const update = (event: Event) => {
      if (document.hidden || isOpen.current) return
      const fromService = event.type === "xijie:governance-change"
      if (fromService && (event as CustomEvent).detail !== context?.sessionId)
        return
      if (Date.now() - lastSeen < (fromService ? 1500 : 5000)) return
      lastSeen = Date.now()
      void load(undefined, true)
    }
    void load(undefined, true)
    document.addEventListener("visibilitychange", update)
    window.addEventListener("xijie:governance-change", update)
    const timer = window.setInterval(() => update(new Event("refresh")), 120000)
    return () => {
      generation.current++
      client.dispose()
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", update)
      window.removeEventListener("xijie:governance-change", update)
    }
  }, [client, disabled])
  useEffect(() => {
    if (!state || open) return
    const now = Date.now()
    const ends = state.data.flatMap((r) =>
      r.expiresAt &&
      ["active", "appealed"].includes(r.status) &&
      Date.parse(r.expiresAt) > now
        ? [Date.parse(r.expiresAt)]
        : [],
    )
    if (!ends.length) return
    const timer = window.setTimeout(
      () => {
        if (!isOpen.current) void load(undefined, true)
      },
      Math.min(2147483647, Math.min(...ends) - now + 1000),
    )
    return () => window.clearTimeout(timer)
  }, [client, state, open])
  const notice = state?.enforcement.suspended
    ? zh
      ? "账号已暂停使用"
      : "Account suspended"
    : state?.enforcement.publishingRestricted
      ? zh
        ? "发布与图片上传受限"
        : "Posting and image uploads restricted"
      : state?.data.some(
            (r) =>
              r.action === "warning" &&
              ["active", "appealed"].includes(r.status),
          )
        ? zh
          ? "账号收到警告"
          : "Account warning"
        : ""
  const api =
    client && !disabled
      ? {
          notice,
          open() {
            setOpen(true)
            setEdit(undefined)
            void load()
          },
        }
      : undefined
  const submit = async () => {
    if (!client || !selected || !selected.canAppeal || saving.current || busy)
      return
    const id = ++generation.current
    saving.current = true
    setBusy(true)
    setError("")
    try {
      const row = await client.appeal(selected.id, drafts[selected.id] ?? "")
      if (id !== generation.current) return
      setState(
        (old) =>
          old && {
            ...old,
            data: old.data.map((r) => (r.id === row.id ? row : r)),
          },
      )
      setDrafts((old) => ({ ...old, [row.id]: "" }))
      setEdit(undefined)
      setReceipt(row.status === "appealed")
      if (row.status !== "appealed") {
        saving.current = false
        void load()
      }
    } catch (e) {
      if (id !== generation.current) return
      setError(
        e instanceof GovernanceError && e.status === 400
          ? zh
            ? "请填写 1 到 500 字的说明，并移除特殊控制字符。"
            : "Enter 1 to 500 characters and remove any control characters."
          : e instanceof GovernanceError && [404, 409, 412].includes(e.status)
            ? zh
              ? "此记录已更新，请返回并刷新状态。"
              : "This record has changed. Go back and refresh your status."
            : zh
              ? "尚未确认提交成功。说明已保留，可重试或返回刷新。"
              : "Submission is unconfirmed. Your draft is kept here. Retry or go back and refresh.",
      )
    } finally {
      if (id === generation.current) {
        saving.current = false
        setBusy(false)
      }
    }
  }
  const close = () => {
    if (saving.current) return
    setError("")
    setReceipt(false)
    if (edit) setEdit(undefined)
    else {
      setOpen(false)
      isOpen.current = false
    }
  }
  const labels = {
    warning: zh ? "账号警告" : "Account warning",
    restrict: zh ? "限制发布和上传" : "Posting and upload restriction",
    suspend: zh ? "暂停使用账号" : "Account suspension",
    active: zh ? "生效中" : "Active",
    appealed: zh ? "申诉审核中" : "Appeal pending",
    released: zh ? "已解除" : "Lifted",
    expired: zh ? "已到期" : "Expired",
    overturned: zh ? "已撤销" : "Overturned",
  }
  const detail = (r: Measure) =>
    r.action === "warning"
      ? zh
        ? "此提醒不限制账号功能。"
        : "This warning does not restrict account features."
      : r.action === "restrict"
        ? zh
          ? "限制期间无法发布动态、评论或上传图片。"
          : "You cannot post, comment or upload images during this period."
        : zh
          ? "暂停期间仍可登录、申诉、管理隐私、下载资料和注销账号。"
          : "You can still sign in, appeal, manage privacy, download your data and delete your account."
  const date = (s: string) =>
    new Date(s).toLocaleString(zh ? "zh-CN" : "en", {
      dateStyle: "medium",
      timeStyle: "short",
    })
  const reference = (id: string) => "#" + id.slice(-8).toUpperCase()
  const secondary =
    "w-full min-h-11 rounded-full ring-1 ring-line text-sm disabled:opacity-50"
  return (
    <AccountStatus.Provider value={api}>
      {children}
      {open && api && (
        <div className="absolute inset-0 z-[156]">
          <Sheet
            dark={night}
            onClose={close}
            title={
              selected
                ? zh
                  ? "提交申诉"
                  : "Submit an appeal"
                : zh
                  ? "账号状态与申诉"
                  : "Account status and appeals"
            }
          >
            <div className="space-y-4 pb-3 pt-2 text-sm leading-relaxed wrap-anywhere">
              {receipt && (
                <p role="status">
                  {zh
                    ? "申诉已提交。审核结果会显示在这里。"
                    : "Appeal submitted. The decision will appear here."}
                </p>
              )}
              {selected ? (
                <form
                  className="space-y-4"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void submit()
                  }}
                >
                  <h3 className="font-semibold">{labels[selected.action]}</h3>
                  <p className="text-xs opacity-80">
                    {reference(selected.id)} · {date(selected.createdAt)}
                  </p>
                  <p dir="auto" className="whitespace-pre-wrap">
                    {selected.reason}
                  </p>
                  <label className="block">
                    {zh ? "申诉说明" : "Why should we review this decision?"}
                    <textarea
                      rows={5}
                      required
                      maxLength={500}
                      autoComplete="off"
                      disabled={busy}
                      className="mt-2 w-full rounded-2xl bg-transparent px-4 py-3 text-base ring-1 ring-line"
                      value={drafts[selected.id] ?? ""}
                      onChange={(e) => {
                        setError("")
                        setDrafts({ ...drafts, [selected.id]: e.target.value })
                      }}
                    />
                  </label>
                  <p className="text-xs opacity-80">
                    {zh
                      ? "每条记录可申诉一次。请勿填写密码、联系方式或他人的个人信息。"
                      : "You can appeal once per decision. Omit passwords, contact details and other people’s personal information."}
                  </p>
                  {error && <p role="alert">{error}</p>}
                  <button
                    className="btn-dark min-h-12 w-full rounded-full disabled:opacity-50"
                    disabled={busy || !drafts[selected.id]?.trim()}
                  >
                    {busy
                      ? zh
                        ? "正在提交…"
                        : "Submitting…"
                      : zh
                        ? "提交申诉"
                        : "Submit appeal"}
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={close}
                    className={secondary}
                  >
                    {zh ? "返回记录" : "Back to records"}
                  </button>
                </form>
              ) : (
                <>
                  {!busy &&
                    !error &&
                    state &&
                    state.data.length > 0 &&
                    !state.enforcement.suspended &&
                    !state.enforcement.publishingRestricted && (
                      <p role="status">
                        {zh
                          ? "账号目前没有生效中的功能限制。"
                          : "No account features are currently restricted."}
                      </p>
                    )}
                  {!busy && !error && state && !state.data.length && (
                    <p>
                      {zh
                        ? "目前没有警告或限制记录。"
                        : "No warnings or restrictions on record."}
                    </p>
                  )}
                  {state?.data.map((r) => (
                    <article
                      key={r.id}
                      className="space-y-2 border-b border-line pb-4"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <h3 className="font-semibold">{labels[r.action]}</h3>
                        <span className="shrink-0 text-xs">
                          {labels[r.status]}
                        </span>
                      </div>
                      <p className="text-xs opacity-80">
                        {r.sourceType === "image"
                          ? zh
                            ? "图片审核"
                            : "Image review"
                          : zh
                            ? "内容举报"
                            : "Content report"}{" "}
                        · {date(r.createdAt)} · <bdi>{reference(r.id)}</bdi>
                      </p>
                      <p dir="auto" className="whitespace-pre-wrap">
                        {r.reason}
                      </p>
                      {r.expiredWhilePending && (
                        <p>
                          {zh
                            ? "这项限制已到期。申诉仍在审核中，结果会显示在这里。"
                            : "This restriction has ended. The appeal is still under review. The decision will appear here."}
                        </p>
                      )}
                      {!r.expiredWhilePending && ["active", "appealed"].includes(r.status) &&
                        (r.action === "warning" ||
                          (r.action === "suspend"
                            ? state.enforcement.suspended
                            : state.enforcement.publishingRestricted)) && (
                          <p>{detail(r)}</p>
                        )}
                      {r.expiresAt && (
                        <p className="text-xs opacity-80">
                          {zh ? "原定结束时间 " : "Scheduled end "}
                          {date(r.expiresAt)}
                        </p>
                      )}
                      {r.appealNote && (
                        <details>
                          <summary className="cursor-pointer py-1">
                            {zh ? "我的申诉说明" : "My appeal"}
                          </summary>
                          <p className="whitespace-pre-wrap" dir="auto">
                            {r.appealNote}
                          </p>
                        </details>
                      )}
                      {r.resolutionReason && (
                        <div className="rounded-xl bg-current/5 p-3">
                          <b>
                            {r.status === "released"
                              ? zh ? "解除说明" : "Release reason"
                              : r.appealDecision === "accept"
                              ? zh
                                ? "申诉通过"
                                : "Appeal accepted"
                              : r.appealDecision === "reject"
                                ? zh
                                  ? "申诉未通过"
                                  : "Appeal denied"
                                : zh
                                  ? "解除说明"
                                  : "Review outcome"}
                          </b>
                          <p className="whitespace-pre-wrap" dir="auto">
                            {r.resolutionReason}
                          </p>
                        </div>
                      )}
                      {r.canAppeal && (
                        <button
                          disabled={busy}
                          onClick={() => {
                            setEdit(r.id)
                            setError("")
                            setReceipt(false)
                          }}
                          className={secondary}
                        >
                          {zh ? "提出申诉" : "Appeal this decision"}
                        </button>
                      )}
                    </article>
                  ))}
                  {error && <p role="alert">{error}</p>}
                  {state?.page.nextCursor && (
                    <button
                      className={secondary}
                      disabled={busy}
                      onClick={() => void load(state.page.nextCursor!)}
                    >
                      {zh ? "查看更多记录" : "Load more"}
                    </button>
                  )}
                  <button
                    className={secondary}
                    disabled={busy}
                    onClick={() => void load()}
                  >
                    {busy
                      ? zh
                        ? "正在读取…"
                        : "Loading…"
                      : zh
                        ? "刷新状态"
                        : "Refresh status"}
                  </button>
                </>
              )}
            </div>
          </Sheet>
        </div>
      )}
    </AccountStatus.Provider>
  )
}

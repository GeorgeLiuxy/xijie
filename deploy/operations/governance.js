export async function mountPage(page) {
  const $ = page.byId
  const main = page.root.querySelector("main"),
    dialog = $("confirm")
  const labels = {
    image: "图片审核",
    report: "举报审核",
    warning: "发出警告",
    restrict: "限制发布和上传",
    suspend: "暂停使用账号",
    accept: "申诉通过",
    reject: "维持原决定",
    release: "主动解除",
    active: "生效中",
    appealed: "待复核",
    expired: "已到期",
    released: "已解除",
    overturned: "已撤销",
    closed: "已结束",
  }
  const consequences = {
    warning: "用户将收到警告，账号功能保持可用。警告记录可主动解除。",
    restrict: "用户将暂时无法发布动态、评论或上传图片。",
    suspend:
      "用户将暂停使用业务功能，仍可登录、申诉、管理隐私、导出资料和注销账号。",
    release: "本条处置立即解除，其他处置不受影响。",
    accept: "撤销本条账号处置，其他处置和原内容的审核结果不变。",
    reject: "原决定保持不变，限制期限不会延长。用户无法再次申诉本条记录。",
  }
  const time = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  })
  const reference = id => "#" + id.slice(-8).toUpperCase()
  const date = (value) => time.format(new Date(value))
  const source =
    /^#(image|report)\/([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(
      page.url.hash,
    )
  if (page.url.hash) page.clearHash()
  let creating = source
    ? { sourceType: source[1].toLowerCase(), sourceId: source[2].toLowerCase() }
    : null
  let current,
    status = "appealed",
    pages = [null],
    next,
    busy = false,
    locked = false,
    proposal,
    pending
  function notify(message, kind = "") {
    $("notice").textContent = message
    $("notice").className = kind
  }
  function clear() {
    current = pending = proposal = null
    if (dialog.open) dialog.close()
    $("reply").value = ""
    $("count").textContent = "0 / 300"
    $("choice").replaceChildren()
    $("days").value = ""
    for (const id of [
      "preview",
      "metadata",
      "origin",
      "original",
      "appealNote",
      "resolution",
      "detailNotice",
      "consequence",
    ])
      $(id).textContent = ""
    $("desk").hidden = $("decision").hidden = $("uncertain").hidden = true
  }
  const session = page.session
  page.onDispose(() => {
    locked = true
    main.hidden = true
    clear()
    $("queue").replaceChildren()
  })
  async function request(payload) {
    const response = await session.fetch("governance", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(25000),
    })
    const value = await response.json().catch(() => null)
    if (locked) throw Error()
    if (!response.ok) {
      if (response.status === 403) {
        clear()
        $("queue").replaceChildren()
      }
      throw Object.assign(
        Error(
          typeof value?.error === "string" ? value.error : "暂时无法处理请求。",
        ),
        { status: response.status },
      )
    }
    if (!value?.data) throw Error()
    return value
  }
  async function run(task) {
    if (locked || busy) return
    busy = main.inert = true
    main.setAttribute("aria-busy", "true")
    notify("")
    $("detailNotice").textContent = ""
    try {
      await task()
    } catch (e) {
      if (!locked)
        notify(e.status ? e.message : "暂时无法获取治理记录，请重试。", "error")
    } finally {
      busy = main.inert = false
      main.removeAttribute("aria-busy")
    }
  }
  function leave() {
    if (pending)
      return confirm("处理结果尚未确认。离开后请先核对记录，再决定是否继续。")
    return !($("reply").value.trim() || $("choice").value) || confirm("离开并放弃尚未提交的处置决定？")
  }
  function choices() {
    const choice = $("choice").value
    const duration = ["restrict", "suspend"].includes(choice)
    $("duration").hidden = !duration
    $("days").required = duration
    $("impact").textContent = consequences[choice] ?? ""
    $("submit").disabled = !choice
  }
  function select(item) {
    clear()
    current = item
    for (const button of $("queue").children)
      button.setAttribute("aria-pressed", String(button.dataset.id === item?.id))
    $("layout").classList.toggle("creating", !!creating)
    $("inbox").hidden = !!creating
    $("reload").textContent = creating ? "返回队列" : "刷新队列"
    if (!creating && !item) return
    $("desk").hidden = false
    const subject = creating ?? item
    $("origin").textContent =
      labels[subject.sourceType] + " · " + subject.sourceId
    $("subject").textContent = creating ? "发起账号处置" : labels[item.action]
    $("state").textContent = creating ? "待确认" : labels[item.status]
    $("state").dataset.state = creating
      ? "new"
      : ["active", "appealed"].includes(item.status)
        ? item.status
        : "closed"
    $("existing").hidden = !!creating
    if (creating) {
      $("metadata").textContent =
        "请先核对下方审核编号。提交时系统将核实原记录及责任归属。"
    } else {
      $("metadata").textContent =
        "编号 " +
        reference(item.id) +
        " · " +
        date(item.createdAt) +
        " 生效" +
        (item.expiresAt ? " · 原定 " + date(item.expiresAt) + " 结束" : "") +
        "（北京时间）" + (item.expiredWhilePending ? " · 本条限制已到期，申诉仍需答复。" : "")
      $("original").textContent = item.reason
      $("appealDetail").hidden = !item.appealNote
      $("appealNote").textContent = item.appealNote ?? ""
      $("outcome").hidden = !item.resolutionReason
      $("resolutionTitle").textContent =
        item.status === "released"
          ? "解除说明"
          : (labels[item.appealDecision] ?? "处理结果")
      $("resolution").textContent = item.resolutionReason ?? ""
    }
    if (!creating && item.needsAnotherReviewer) {
      $("detailNotice").textContent = "原处理人不能复核自己的决定。请由另一位审核员登录并处理该申诉。"
      return
    }
    const available = creating
      ? ["warning", "restrict", "suspend"]
      : item.status === "appealed"
        ? ["accept", "reject"]
        : item.status === "active"
          ? ["release"]
          : []
    if (!available.length) return
    $("decisionTitle").textContent = creating
      ? "处置方式"
      : item.status === "appealed"
        ? "复核决定"
        : "调整处置"
    $("choice").replaceChildren(
      new Option("请选择", ""),
      ...available.map((key) => new Option(labels[key], key)),
    )
    $("decision").hidden = false
    choices()
  }
  async function load(filter = status, stack = pages, selected = current?.id) {
    const cursor = stack.at(-1)
    const result = await request({
      action: "list",
      status: filter,
      ...(cursor ? { cursor } : {}),
    })
    creating = null
    status = filter
    pages = stack
    next = result.page.nextCursor
    for (const button of $("filters").children)
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.status === filter),
      )
    $("queue").replaceChildren()
    for (const item of result.data) {
      const button = document.createElement("button")
      button.dataset.id = item.id
      const title = document.createElement("b"),
        caption = document.createElement("small")
      title.textContent = labels[item.action] + " · " + labels[item.sourceType]
      caption.textContent =
        reference(item.id) +
        " · " +
        date(item.createdAt) +
        (status === "closed" ? " · " + labels[item.status] : "")
      button.append(title, caption)
      if (item.needsAnotherReviewer) {
        const hint = document.createElement("small")
        hint.className = "handoff"
        hint.textContent = "需换人复核"
        button.append(hint)
      }
      button.onclick = () => {
        if (item.id === current?.id || !leave()) return
        notify("")
        select(item)
        if (matchMedia("(max-width:760px)").matches) $("desk").focus()
      }
      $("queue").append(button)
    }
    $("empty").textContent = result.data.length
      ? ""
      : "暂无" + labels[status] + "的记录"
    $("pager").hidden = !next && pages.length === 1
    $("page").textContent = "第 " + pages.length + " 页"
    $("prev").disabled = pages.length === 1
    $("next").disabled = !next
    select(result.data.find((r) => r.id === selected) ?? result.data[0])
  }
  function review(event) {
    event.preventDefault()
    if (busy || pending || locked || !session || current?.needsAnotherReviewer) return
    const decision = $("choice").value,
      reason = $("reply").value.trim()
    if (!reason || /\p{C}/u.test(reason.replace(/[\r\n\t]/g, ""))) {
      $("detailNotice").textContent = "请填写处理说明，删除特殊控制字符后重试。"
      $("reply").focus()
      return
    }
    const days = decision === "warning" ? 0 : Number($("days").value)
    proposal = {
      key: crypto.randomUUID(),
      reason,
      ...(creating
        ? { action: "issue", ...creating, penalty: decision, days }
        : {
            action: "resolve",
            id: current.id,
            version: current.version,
            decision,
          }),
    }
    $("confirmTitle").textContent =
      "确认" + labels[decision] + (days ? " " + days + " 天" : "") + "？"
    $("consequence").textContent =
      $("origin").textContent + "。" + consequences[decision]
    $("preview").textContent = reason
    $("approve").dataset.restrict = String(
      ["restrict", "suspend", "reject"].includes(decision),
    )
    dialog.showModal()
  }
  async function submit() {
    if (!pending) {
      if (!proposal || !dialog.open) return
      pending = proposal
      dialog.close()
    }
    let row
    try {
      row = (await request(pending)).data
      if (
        pending.action === "issue"
          ? row.sourceId !== pending.sourceId || row.action !== pending.penalty
          : row.id !== pending.id || row.version <= pending.version
      )
        throw Error()
    } catch (e) {
      if (locked || e.status === 403) throw e
      if (!e.status || e.status >= 500) {
        $("decision").hidden = true
        $("uncertain").hidden = false
        return
      }
      pending = null
      $("uncertain").hidden = true
      $("decision").hidden = false
      $("detailNotice").textContent = e.message
      return
    }
    const success = "决定已提交，用户可在「账号状态与申诉」查看结果。"
    creating = null
    select(null)
    $("queue").replaceChildren()
    const filter = ["active", "appealed"].includes(row.status)
      ? row.status
      : "closed"
    try {
      await load(filter, [null], row.id)
      notify(success, "success")
    } catch {
      if (!locked) notify(success + " 队列尚未更新，请刷新。", "error")
    }
    $("notice").scrollIntoView({ block: "nearest" })
  }

  main.hidden = false
  for (const button of $("filters").children)
    button.onclick = () => {
      if (status !== button.dataset.status && leave())
        run(() => load(button.dataset.status, [null], null))
    }
  $("reload").onclick = () => {
    if (leave()) run(() => load())
  }
  $("next").onclick = () => {
    if (leave()) run(() => load(status, [...pages, next], null))
  }
  $("prev").onclick = () => {
    if (leave()) run(() => load(status, pages.slice(0, -1), null))
  }
  $("choice").onchange = () => {
    $("days").value = ""
    choices()
  }
  $("reply").oninput = () => {
    $("count").textContent = [...$("reply").value].length + " / 300"
  }
  $("decision").onsubmit = review
  $("cancel").onclick = () => dialog.close()
  dialog.onclose = () => {
    proposal = null
    $("preview").textContent = ""
    $("consequence").textContent = ""
  }
  $("approve").onclick = $("retry").onclick = () => run(submit)
  page.canLeave(leave)
  if (creating) select(null)
  else await run(() => load())
}

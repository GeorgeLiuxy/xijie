import type { ReportContext } from "./serviceReports"

export type Measure = {
  id: string
  version: number
  action: "warning" | "restrict" | "suspend"
  sourceType: "image" | "report"
  status: "active" | "appealed" | "released" | "expired" | "overturned"
  reason: string
  createdAt: string
  expiresAt: string | null
  expiredWhilePending?: boolean
  appealNote: string | null
  appealDecision: "accept" | "reject" | null
  resolutionReason: string | null
  canAppeal: boolean
}
export type Standing = {
  data: Measure[]
  page: { nextCursor: string | null }
  enforcement: { suspended: boolean; publishingRestricted: boolean }
}
const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
export class GovernanceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code)
  }
}
function invalid(): never {
  throw new GovernanceError(502, "INVALID_RESPONSE")
}
const validDate = (s: unknown) =>
  typeof s === "string" && Number.isFinite(Date.parse(s))
function measure(v: any): Measure {
  if (
    !v ||
    !uuid.test(v.id) ||
    !Number.isSafeInteger(v.version) ||
    v.version < 1 ||
    !["image", "report"].includes(v.sourceType) ||
    !["warning", "restrict", "suspend"].includes(v.action) ||
    !["active", "appealed", "released", "expired", "overturned"].includes(
      v.status,
    ) ||
    typeof v.reason !== "string" ||
    !v.reason.trim() ||
    !validDate(v.createdAt) ||
    (v.action === "warning" ? v.expiresAt !== null : !validDate(v.expiresAt)) ||
    ![null, "accept", "reject"].includes(v.appealDecision) ||
    (v.resolutionReason !== null && typeof v.resolutionReason !== "string") ||
    (v.appealNote !== null && typeof v.appealNote !== "string") ||
    (v.expiredWhilePending !== undefined &&
      (typeof v.expiredWhilePending !== "boolean" ||
        (v.expiredWhilePending && (v.status !== "appealed" || v.expiresAt === null)))) ||
    typeof v.canAppeal !== "boolean" ||
    (v.canAppeal && (v.status !== "active" || v.appealNote !== null))
  )
    invalid()
  return v
}

export function createGovernanceClient(context: ReportContext) {
  let active = true,
    generation = 0,
    saving = false
  const pending = new Set<AbortController>()
  // Keep contact with the server idempotent without writing the appeal text to disk.
  const intents = new Map<string, { note: string; key: string }>()
  async function request(path: string, intent?: { key: string; note: string }) {
    const c = new AbortController(),
      own = generation
    const check = () => {
      if (!active || generation !== own || c.signal.aborted)
        throw new DOMException("Canceled", "AbortError")
    }
    pending.add(c)
    const timer = globalThis.setTimeout?.(() => c.abort(), 20000)
    try {
      check()
      const response = await fetch("/v1/accounts/me/governance" + path, {
        method: intent ? "POST" : "GET",
        redirect: "error",
        credentials: "same-origin",
        cache: "no-store",
        signal: c.signal,
        headers: {
          "X-Xijie-Expected-Session": context.sessionId,
          ...(intent
            ? {
                "Content-Type": "application/json",
                "Idempotency-Key": intent.key,
              }
            : {}),
        },
        ...(intent ? { body: JSON.stringify({ note: intent.note }) } : {}),
      })
      check()
      const result = await response.json().catch(() => null)
      check()
      if (!response.ok) {
        if (response.status === 401) context.onUnauthorized()
        throw new GovernanceError(
          response.status,
          result?.error?.code ?? "REQUEST_FAILED",
        )
      }
      if (!result) invalid()
      return result
    } finally {
      globalThis.clearTimeout?.(timer)
      pending.delete(c)
    }
  }
  return {
    activate() {
      active = true
    },
    dispose() {
      active = false
      generation++
      pending.forEach((c) => c.abort())
      pending.clear()
      intents.clear()
    },
    async list(cursor?: string): Promise<Standing> {
      if (cursor !== undefined && !uuid.test(cursor))
        throw new GovernanceError(400, "INVALID_ARGUMENT")
      const value = await request(
        "?limit=20" + (cursor ? "&cursor=" + cursor : ""),
      )
      if (
        !Array.isArray(value.data) ||
        value.data.length > 20 ||
        (value.page?.nextCursor !== null &&
          (!uuid.test(value.page?.nextCursor) ||
            value.page.nextCursor === cursor)) ||
        typeof value.enforcement?.suspended !== "boolean" ||
        typeof value.enforcement?.publishingRestricted !== "boolean"
      )
        invalid()
      const data: Measure[] = value.data.map(measure)
      for (const item of data) if (!item.canAppeal) intents.delete(item.id)
      return { data, enforcement: value.enforcement, page: value.page }
    },
    async appeal(id: string, value: string) {
      const note = value.trim()
      if (
        !uuid.test(id) ||
        !note ||
        [...note].length > 500 ||
        /\p{C}/u.test(note.replace(/[\n\r\t]/g, ""))
      )
        throw new GovernanceError(400, "INVALID_ARGUMENT")
      if (saving) throw new GovernanceError(409, "IN_PROGRESS")
      saving = true
      try {
        let intent = intents.get(id)
        if (!intent || intent.note !== note) {
          intent = { key: crypto.randomUUID(), note }
          intents.set(id, intent)
        }
        const result = measure(
          (await request("/" + id + "/appeal", intent)).data,
        )
        // An idempotent retry can race with a reviewer who already answered this appeal.
        if (
          result.id !== id ||
          (result.status !== "appealed" && !result.appealDecision) ||
          result.canAppeal ||
          result.appealNote !== note
        )
          invalid()
        intents.delete(id)
        return result
      } finally {
        saving = false
      }
    },
  }
}

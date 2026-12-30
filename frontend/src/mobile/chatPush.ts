export type PushPrefs = { quietHours: { start: string; end: string } | null; mutedPersonIds: string[] }
export type PushState = PushPrefs & { unavailableReason?: 'device' | 'service'; enabled: boolean; available: boolean; permission: 'granted' | 'prompt' | 'denied' }
export type PushTarget = { conversationId: string; messageId: string; personId: string }
export type ChatPushClient = {
  platform: 'ios' | 'android'
  settings?: () => Promise<void>
  start: (onTarget: (target: PushTarget) => void) => () => void
  read: () => Promise<PushState>
  enable: (prefs: PushPrefs) => Promise<PushState>
  save: (prefs: PushPrefs) => Promise<PushState>
  disable: () => Promise<PushState>
  forget: () => Promise<void>
}
type Owner = { accountId: string; sessionId: string }
type Device = Pick<PushState, 'available' | 'permission'> & {
  installationId?: string; bindingId?: string; token?: string; tokenChanged?: boolean
  environment?: 'sandbox' | 'production'
}
type Settings = PushPrefs & { available: boolean; configured: boolean; bindingId?: string; enabled?: boolean }
type Tap = { bindingId: string; deliveryId: string }
type Bridge = {
  isNativePlatform?(): boolean
  isPluginAvailable?(name: string): boolean
  getPlatform?(): string
  nativePromise?(name: string, method: string, data: Record<string, unknown>): Promise<unknown>
}

const uuid = (id: unknown): id is string => typeof id === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)
const failure = () => new Error('Notifications unavailable')
const defaults = (): PushPrefs => ({ quietHours: { start: '22:00', end: '08:00' }, mutedPersonIds: [] })
function state(device: Device, settings?: Settings): PushState {
  const enabled = !!settings?.configured && settings.enabled === true && uuid(settings.bindingId) &&
    settings.bindingId === device.bindingId
  const { mutedPersonIds, quietHours } = enabled ? settings! : defaults()
  if (!Array.isArray(mutedPersonIds) || !mutedPersonIds.every(uuid) || (quietHours !== null &&
      (!quietHours || ![quietHours.start, quietHours.end].every(time => /^([01]\d|2[0-3]):[0-5]\d$/.test(time))))) throw failure()
  if (typeof device.available !== 'boolean' || !['granted','prompt','denied'].includes(device.permission) ||
      settings && typeof settings.available !== 'boolean') throw failure()
  const available = device.available && settings?.available === true
  return { enabled, available, permission: device.permission,
    ...(!available ? { unavailableReason: device.available ? 'service' as const : 'device' as const } : {}),
    mutedPersonIds, quietHours }
}

export function chatPushClient(owner: Owner, onUnauthorized: () => void): ChatPushClient | undefined {
  if (typeof window === 'undefined') return
  const bridge = (window as Window & { Capacitor?: Bridge }).Capacitor
  const platform = bridge?.getPlatform?.()
  if (!bridge?.isNativePlatform?.() || (platform !== 'android' && platform !== 'ios') ||
      bridge.isPluginAvailable?.('ChatPush') !== true || typeof bridge.nativePromise !== 'function') return
  const call = bridge.nativePromise.bind(bridge)
  let environment: Device['environment']
  let lifetime = new AbortController()
  let pending: Tap | undefined
  let removal: { installationId: string; bindingId: string } | undefined
  let queue = Promise.resolve()
  // Serialize token rotation and settings writes. Invalidate callbacks from an old login or mount.
  function serial<T>(work: (signal: AbortSignal) => Promise<T>) {
    const { signal } = lifetime
    const result = queue.then(() => { check(signal); return work(signal) })
    queue = result.then(() => {}, () => {})
    return result
  }
  function check(signal: AbortSignal) { if (signal.aborted) throw failure() }
  async function native<T>(signal: AbortSignal, method: string, data?: Record<string, unknown>) {
    check(signal)
    const result = await call('ChatPush', method, { ...owner, ...data })
    check(signal)
    if (platform === 'ios' && (method === 'status' || method === 'enable')) {
      const value = (result as Device)?.environment
      if ((value !== 'sandbox' && value !== 'production') || (environment && environment !== value)) throw failure()
      environment = value
    }
    return result as T
  }
  async function request<T>(signal: AbortSignal, path: string, method = 'GET', body?: object, match?: string) {
    check(signal)
    const headers: Record<string, string> = { 'X-Xijie-Expected-Session': owner.sessionId }
    if (method !== 'GET') headers['Idempotency-Key'] = crypto.randomUUID()
    if (body) headers['Content-Type'] = 'application/json'
    if (match) headers['If-Match'] = '"' + match + '"'
    const controller = new AbortController()
    const cancel = () => controller.abort()
    signal.addEventListener('abort', cancel)
    const timer = setTimeout(cancel, 15000)
    try {
      // A server with only FCM routes cannot accept an iOS registration.
      if (platform === 'ios' && !environment) throw failure()
      const channel = platform === 'ios' ? 'apns/' + environment + '/' : ''
      const response = await fetch('/v1/conversations/push/' + channel + path, {
        signal: controller.signal, method, credentials: 'same-origin', redirect: 'error', cache: 'no-store',
        headers, body: body && JSON.stringify(body),
      })
      check(signal)
      if (response.status === 401) onUnauthorized()
      if (platform === 'ios' && path === 'availability' && response.status === 404) return { available:false } as T
      if (!response.ok) throw Object.assign(failure(), { status: response.status, response })
      const { data } = await response.json()
      check(signal)
      if (!data || typeof data !== 'object') throw failure()
      return data as T
    } finally {
      signal.removeEventListener('abort', cancel)
      clearTimeout(timer)
    }
  }
  function path(device: Device) {
    if (!uuid(device.installationId)) throw failure()
    return 'devices/' + device.installationId
  }
  async function remove(signal: AbortSignal) {
    if (!removal) return
    const { installationId, bindingId } = removal
    await request(signal, 'devices/' + installationId, 'DELETE', undefined, bindingId)
    removal = undefined
  }
  async function stop(signal: AbortSignal, device: Device) {
    await native(signal, 'disable')
    pending = undefined
    if (uuid(device.installationId) && uuid(device.bindingId)) {
      removal = { installationId: device.installationId, bindingId: device.bindingId }
    }
    await remove(signal)
  }
  async function bind(signal: AbortSignal, device: Device, prefs: PushPrefs) {
    if (!device.available || device.permission !== 'granted' || !device.token ||
        (device.bindingId && !uuid(device.bindingId))) throw failure()
    const settings = await request<Settings>(signal, path(device), 'PUT', {
      token: device.token, expectedBindingId: device.bindingId,
      quietHours: prefs.quietHours, mutedPersonIds: prefs.mutedPersonIds,
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    })
    if (!settings.configured || !uuid(settings.bindingId) || settings.enabled !== true) throw failure()
    const bound = { ...device, bindingId: settings.bindingId }
    try {
      const next = state(bound, settings)
      await native(signal, 'bind', { bindingId: settings.bindingId, token: device.token })
      return next
    } catch (error) {
      if (!signal.aborted && settings.bindingId !== device.bindingId) await stop(signal, bound)
      throw error
    }
  }
  async function resume(signal: AbortSignal, onTarget: (target: PushTarget) => void) {
    if (removal) await remove(signal)
    const device = await native<Device>(signal, 'status')
    if (!uuid(device.bindingId) || !device.available || device.permission !== 'granted') return
    const tap = await native<Partial<Tap>>(signal, 'consume')
    if (tap.bindingId === device.bindingId && uuid(tap.deliveryId)) {
      pending = { bindingId: device.bindingId, deliveryId: tap.deliveryId }
    }
    if (pending && pending.bindingId !== device.bindingId) pending = undefined
    if (pending) {
      try {
        const target = await request<PushTarget>(signal, 'resolve', 'POST', pending)
        pending = undefined
        if (uuid(target?.personId) && uuid(target?.conversationId) && uuid(target?.messageId)) onTarget(target)
      } catch (error) {
        const status = (error as { status?: number }).status
        if (status && status >= 400 && status < 500 && status !== 429) pending = undefined
        else throw error
        if (status === 401) return
      }
    }
    if (!device.tokenChanged) return
    const current = await request<Settings>(signal, path(device))
    const prefs = state(device, current)
    if (prefs.available && prefs.enabled) await bind(signal, device, prefs)
  }
  return {
    platform,
    settings: platform === 'ios' ? () => serial(async signal => { await native(signal, 'settings') }) : undefined,
    start(onTarget) {
      if (lifetime.signal.aborted) lifetime = new AbortController()
      const scope = lifetime
      const wake = () => {
        if (!scope.signal.aborted && document.visibilityState !== 'hidden') {
          void serial(signal => resume(signal, onTarget)).catch(() => { /* Retry on reconnect or foreground. */ })
        }
      }
      document.addEventListener('visibilitychange', wake)
      window.addEventListener('online', wake)
      window.addEventListener('xijie:push-changed', wake)
      wake()
      return () => {
        scope.abort()
        pending = undefined
        document.removeEventListener('visibilitychange', wake)
        window.removeEventListener('online', wake)
        window.removeEventListener('xijie:push-changed', wake)
      }
    },
    read: () => serial(async signal => {
      const device = await native<Device>(signal, 'status')
      if (uuid(device.bindingId) && uuid(device.installationId)) {
        const remote = await request<Settings>(signal, path(device))
        // A revoked or expired binding must not block a later explicit opt-in.
        // Never clear the local record on an outage or delete a different binding.
        if (remote.available === true && remote.configured === false) {
          await native(signal, 'disable')
          pending = undefined
        }
        return state(device, remote)
      }
      return state(device, device.available ? await request<Settings>(signal, 'availability') : undefined)
    }),
    enable: prefs => serial(async signal => {
      if (platform === 'ios' && !environment) await native<Device>(signal, 'status')
      await remove(signal)
      if ((await request<Settings>(signal, 'availability')).available !== true) throw failure()
      const device = await native<Device>(signal, 'enable')
      return bind(signal, device, prefs)
    }),
    save: prefs => serial(async signal => {
      const device = await native<Device>(signal, 'status')
      if (!uuid(device.bindingId)) throw failure()
      return bind(signal, device, prefs)
    }),
    disable: () => serial(async signal => {
      const device = await native<Device>(signal, 'status')
      await stop(signal, device)
      return state(device, { available: device.available, configured: false, ...defaults() })
    }),
    async forget() {
      lifetime.abort()
      pending = undefined
      await call('ChatPush', 'disable', owner).catch(() => {})
    },
  }
}

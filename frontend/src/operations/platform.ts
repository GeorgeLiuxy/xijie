export function platform() {
  try {
    if (/^\/mini(?:\/|$)/.test(location.pathname)) return null
    if (!('Capacitor' in window)) return 'web'
    const bridge = window.Capacitor as { getPlatform(): string; isNativePlatform(): boolean }
    const name = bridge.getPlatform()
    const native = bridge.isNativePlatform()
    if (native === true && (name === 'ios' || name === 'android')) return name
    if (native === false && name === 'web') return name
  } catch { /* A broken native bridge must not opt into browser campaigns. */ }
  return null
}

export async function clientInfo(name: 'android' | 'ios' | 'web') {
  const missing = { appVersion: null, build: null, channel: name === 'web' ? 'browser' : 'unknown' }
  if (name === 'web') return missing
  let timer: number | undefined
  try {
    type Bridge = { nativePromise(plugin: string, method: string, options: object): Promise<Record<string, unknown>> }
    const bridge = (window as Window & { Capacitor?: Bridge }).Capacitor
    if (!bridge?.nativePromise) return missing
    const data = await Promise.race([
      bridge.nativePromise('WindowSurface', 'getClientInfo', {}),
      new Promise<null>(resolve => { timer = window.setTimeout(() => resolve(null), 1500) }),
    ])
    if (!data) return missing
    const { appVersion, build, channel } = data
    if (typeof appVersion !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}$/.test(appVersion)
      || typeof build !== 'string' || !/^\d{1,12}(?:\.\d{1,8}){0,2}$/.test(build)) return missing
    const known = name === 'android' ? ['debug', 'google-play'] : ['debug', 'app-store', 'testflight']
    return { appVersion, build, channel: typeof channel === 'string' && known.includes(channel) ? channel : 'unknown' }
  } catch { return missing }
  finally { clearTimeout(timer) }
}

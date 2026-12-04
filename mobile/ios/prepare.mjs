import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const [raw, ...rest] = process.argv.slice(2)
if (!raw || rest.length) throw new Error('Usage: node mobile/ios/prepare.mjs https://your-service-host')
const url = new URL(raw)
const dns = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/
if (url.protocol !== 'https:' || url.port || !dns.test(url.hostname) || isIP(url.hostname) ||
    url.username || url.password || ![url.origin, url.origin + '/'].includes(raw)) {
  throw new Error('Use a first-party HTTPS origin on port 443, with no path, credentials, query or fragment.')
}

const ios = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(ios, '../..')
const generated = path.join(ios, 'App/Generated')
const lock = path.join(ios, 'App/.prepare-lock')
const settings = path.join(generated, 'Service.xcconfig')
const assets = path.join(generated, 'public')
// build.sh holds the same lock through xcodebuild and package verification.
const buildOwnsLock = process.env.XIJIE_IOS_BUILD_PID === String(process.ppid)
if (!buildOwnsLock) mkdirSync(lock)
try {
  mkdirSync(generated, { recursive: true })
  rmSync(settings, { force: true })
  const env = { ...process.env, VITE_XIJIE_AUTH_MODE: 'service', XIJIE_IDENTITY_URL: url.origin }
  delete env.FIGMA_PUBLIC_URL
  const build = spawnSync(process.execPath, [
    path.join(repo, 'node_modules/vite/bin/vite.js'), 'build', '--mode', 'production',
    '--outDir', assets, '--emptyOutDir',
  ], { cwd: repo, env, stdio: 'inherit' })
  if (build.error) throw build.error
  if (build.status !== 0) throw new Error('The service frontend build did not complete.')

  const config = {
    appId: 'app.elysium.xijie', appName: '西界', webDir: 'public', loggingBehavior: 'none',
    packageClassList: [], server: { url: url.origin, errorPath: 'release-offline.html' },
    ios: { limitsNavigationsToAppBoundDomains: true, webContentsDebuggingEnabled: false },
  }
  copyFileSync(path.join(ios, 'offline.html'), path.join(assets, 'release-offline.html'))
  writeFileSync(path.join(generated, 'capacitor.config.json'), JSON.stringify(config, null, 2) + '\n')
  writeFileSync(settings, 'XIJIE_SERVICE_HOST = ' + url.hostname + '\n')
  console.log('Prepared iOS service resources for ' + url.origin)
} finally {
  if (!buildOwnsLock) rmSync(lock, { recursive: true, force: true })
}

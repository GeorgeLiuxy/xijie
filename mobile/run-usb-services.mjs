// Starts the existing local API profiles for the Android USB host. No migration,
// worker, payment enablement or change to the developer's env files.
import { spawn } from 'node:child_process'
import { readFile, access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { parseEnv } from 'node:util'

const root = fileURLToPath(new URL('../', import.meta.url))
const origin = 'http://127.0.0.1:5174'
const services = ['identity', 'people', 'conversations', 'memories', 'social', 'media', 'gifts']
const inherited = Object.fromEntries(['Path', 'PATH', 'SystemRoot', 'HOME', 'USERPROFILE', 'TEMP', 'TMP']
  .filter(key => process.env[key]).map(key => [key, process.env[key]]))
const profiles = await Promise.all(services.map(async (name, i) => {
  const cwd = resolve(root, 'backend/services', name)
  await access(resolve(cwd, 'dist/main.js'))
  const env = parseEnv(await readFile(resolve(root, '.tmp', name + '-dev', 'server.env'), 'utf8'))
  const key = name.toUpperCase()
  if (env.NODE_ENV === 'production' || !/^postgres(ql)?:\/\/([^/]*@)?(127\.0\.0\.1|localhost):\d+\/xijie_[a-z]+$/.test(env.DATABASE_URL)
      || env.GIFTS_GOOGLE_PLAY_PAYMENTS_ENABLED === 'true' || env.GIFTS_COMMERCE_ENABLED === 'true') {
    throw Error('Expected a local development profile with checkout disabled for ' + name)
  }
  env[key + '_HOST'] = '127.0.0.1'
  env[key + '_PORT'] = String(3101 + i)
  if (name === 'identity') {
    env.OIDC_CALLBACK_URL = origin + '/v1/auth/callback'
    if (env.REFERRALS_PUBLIC_ORIGIN) env.REFERRALS_PUBLIC_ORIGIN = origin
  } else env[key + '_WEB_ORIGIN'] = origin
  return { name, cwd, env: { ...inherited, ...env } }
}))

const children = new Set()
let stopping = false
function stop() {
  stopping = true
  for (const child of children) child.kill('SIGTERM')
}
process.once('SIGINT', stop)
process.once('SIGTERM', stop)
for (const { name, cwd, env } of profiles) {
  const child = spawn(process.execPath, ['dist/main.js'], { cwd, env, stdio: 'inherit', windowsHide: true })
  children.add(child)
  function failed() {
    children.delete(child)
    if (stopping) return
    console.error('Local USB service stopped: ' + name)
    process.exitCode = 1
    stop()
  }
  child.once('error', failed)
  child.once('exit', failed)
}

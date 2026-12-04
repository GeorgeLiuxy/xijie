import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const [appid, origin, ...extra] = process.argv.slice(2)
if (!/^wx[0-9a-f]{16}$/i.test(appid ?? '') || extra.length) {
  throw new Error('Usage: node mobile/miniapp/prepare.mjs <WeChat AppID> [approved HTTPS service origin]')
}
let accountRecordsUrl = ''
if (origin) {
  const url = new URL(origin)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Provide the approved HTTPS origin without a path, credentials, query or fragment.')
  }
  accountRecordsUrl = new URL('/mini/records', url).href
}
const buildDir = resolve(here, '../.tmp')
await mkdir(buildDir, { recursive: true })
const directory = await mkdtemp(join(buildDir, 'miniapp-'))
const config = JSON.parse(await readFile(join(here, 'project.config.json'), 'utf8'))
await cp(join(here, 'miniprogram'), join(directory, 'miniprogram'), { recursive: true })
await writeFile(join(directory, 'project.config.json'), JSON.stringify({ ...config, appid }, null, 2) + '\n')
await writeFile(join(directory, 'miniprogram/config.js'), 'module.exports = ' + JSON.stringify({ accountRecordsUrl }) + '\n')
console.log(directory)

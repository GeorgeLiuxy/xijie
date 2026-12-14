import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { Readable } from 'node:stream'
import { check, limit, uploadPattern, ThemeError, themeStore } from './themes.mjs'

const ui = new Map([['/', ['index.html', 'text/html']], ['/editor.js', ['editor.js', 'text/javascript']], ['/editor.css', ['editor.css', 'text/css']]])
const defaultRoot = fileURLToPath(new URL('../../frontend/public/world-themes/', import.meta.url))
function parse(value) {
  check(typeof value === 'string' && value.length <= 65536, '配置数据无效')
  try { return JSON.parse(value) } catch { throw new ThemeError('配置格式错误') }
}
function authorize(request, credential, host) {
  const { origin, authorization, 'sec-fetch-site': site } = request.headers
  check(!site || site === 'same-origin' || site === 'none', '禁止跨站访问', 403)
  check((!origin && request.method === 'GET') || origin === 'http://' + host, '请求来源无效', 403)
  const provided = Buffer.from(authorization || '')
  check(provided.length === credential.length && timingSafeEqual(provided, credential), '管理口令无效，请重新输入', 401)
}
function body(request, max) {
  const n = Number(request.headers['content-length'])
  check(Number.isSafeInteger(n) && n > 0 && n <= max, '请求大小超出限制或未指定长度', 413)
  return new Response(Readable.toWeb(request), { headers: { 'content-type': request.headers['content-type'] || '' } })
}

export async function start({ dir = defaultRoot, privateDir, port = 8787, token = randomBytes(24).toString('hex') } = {}) {
  check(typeof token === 'string' && /^[!-~]{32,256}$/.test(token), '口令须为 32–256 位可见 ASCII 字符，不含空格')
  check(Number.isInteger(port) && port >= 0 && port <= 65535, '管理端口无效')
  const store = await themeStore(resolve(dir), privateDir)
  const credential = Buffer.from('Bearer ' + token)
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store')
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' blob:; media-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
    res.setHeader('Referrer-Policy', 'no-referrer')
    const send = (data, type = 'application/json; charset=utf-8', status = 200) => {
      res.writeHead(status, { 'Content-Type': type })
      res.end(Buffer.isBuffer(data) ? data : JSON.stringify(data))
    }
    try {
      const host = '127.0.0.1:' + server.address().port
      check(req.headers.host === host, '仅接受本机地址', 403)
      const path = req.url
      if (req.method === 'GET' && path === '/logo.png') {
        return send(await readFile(new URL('../../frontend/public/elynear.png', import.meta.url)), 'image/png')
      }
      if (req.method === 'GET' && path === '/favicon.ico') {
        res.writeHead(204)
        return res.end()
      }
      if (req.method === 'GET' && ui.has(path)) {
        const [file, type] = ui.get(path)
        return send(await readFile(new URL(file, import.meta.url)), type + '; charset=utf-8')
      }
      authorize(req, credential, host)
      if (req.method === 'GET') {
        if (path === '/api/state') return send(await store.state())
        if (path.startsWith('/api/version/')) return send(await store.version(path.slice('/api/version/'.length)))
        if (path.startsWith('/api/assets/')) return send(await store.asset(path.slice('/api/assets/'.length)), path.endsWith('.mp3') ? 'audio/mpeg' : 'image/webp')
      }
      if (req.method === 'POST' && path === '/api/save') {
        check(/^multipart\/form-data;/i.test(req.headers['content-type']), '请使用表单上传', 415)
        let form
        try { form = await body(req, limit * 12 + 131072).formData() }
        catch (error) {
          if (error instanceof ThemeError) throw error
          throw new ThemeError('无法读取上传表单')
        }
        const files = new Map()
        for (const [key, value] of form) {
          check(form.getAll(key).length === 1, '请勿重复提交同一字段')
          if (key === 'name' || key === 'manifest') continue
          check(uploadPattern.test(key), '无效的场景或时段')
          files.set(key, value)
        }
        check([...files.values()].reduce((size, file) => size + file.size, 0) <= limit * 12, '一次保存最多上传 240 MiB', 413)
        return send(await store.save(form.get('name'), parse(form.get('manifest')), files))
      }
      if (req.method === 'POST' && path === '/api/activate') {
        check(/^application\/json(?:;|$)/i.test(req.headers['content-type']), '请使用 JSON 提交', 415)
        const data = parse(await body(req, 1024).text())
        return send(await store.activate(data?.revision, data?.expected))
      }
      throw new ThemeError('未找到该请求', 404)
    } catch (error) {
      const known = error instanceof ThemeError
      const missing = error.code === 'ENOENT'
      if (!known && !missing) console.error(error)
      send({ error: known ? error.message : missing ? '找不到主题文件，请检查静态目录及图片' : '读取或写入主题失败，请检查服务终端' },
        'application/json; charset=utf-8', known ? error.status : missing ? 404 : 500)
    }
  })
  await new Promise((ok, fail) => server.once('error', fail).listen(port, '127.0.0.1', ok))
  return { server, url: 'http://127.0.0.1:' + server.address().port, token, archive: store.archive }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { url, token, archive } = await start({
    dir: process.env.WORLD_THEMES_DIR,
    privateDir: process.env.WORLD_THEMES_PRIVATE_DIR,
    port: Number(process.env.WORLD_THEMES_PORT ?? 8787),
    token: process.env.WORLD_THEMES_TOKEN,
  })
  console.log('Elynear  彼岸主题管理  ' + url)
  console.log('静态目录  ' + resolve(process.env.WORLD_THEMES_DIR || defaultRoot))
  console.log('私有管理库  ' + archive)
  if (!process.env.WORLD_THEMES_TOKEN) console.log('本次管理口令  ' + token)
}

import { createHash, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'

export const scenes = ['courtyard', 'tide', 'isles', 'cabin']
export const times = ['day', 'sunset', 'night']
export const limit = 20 * 1024 * 1024
const revisionPattern = /^(?:builtin|v\d{13}-[a-f0-9]{12})$/
const assetPattern = /^([a-z0-9][a-z0-9_-]{0,63})\/(courtyard|tide|isles|cabin)-(day|sunset|night)\.webp$/
export class ThemeError extends Error {
  constructor(message, status = 400) { super(message); this.status = status }
}
export function check(ok, message, status) {
  if (!ok) throw new ThemeError(message, status)
}
function keys(obj, allowed) {
  check(obj && typeof obj === 'object' && !Array.isArray(obj) &&
    Object.keys(obj).length === allowed.length && allowed.every(key => Object.hasOwn(obj, key)), '主题字段不完整或含未知字段')
}
function plain(value) {
  check(typeof value === 'string' && value.trim().length > 0 && value.trim().length <= 60 &&
    !/[\p{Cc}\p{Cf}<>\u2028\u2029]/u.test(value), '名称和标题须为 1–60 个纯文本字符')
  return value.trim()
}
export function validate(manifest) {
  keys(manifest, ['schema', 'revision', 'scenes'])
  check(manifest.schema === 1 && typeof manifest.revision === 'string' &&
    /^[a-z0-9][a-z0-9_-]{0,63}$/.test(manifest.revision), '主题版本格式不正确')
  keys(manifest.scenes, scenes)
  for (const scene of scenes) {
    const entry = manifest.scenes[scene]
    keys(entry, ['title', 'hotspot', 'images'])
    check(Array.isArray(entry.title) && entry.title.length === 2, '请同时填写中文和英文标题')
    entry.title = Array.from(entry.title, plain)
    check(Array.isArray(entry.hotspot) && entry.hotspot.length === 2 &&
      [180, 85].every((max, i) => Number.isFinite(entry.hotspot[i]) && Math.abs(entry.hotspot[i]) <= max),
      '水平角须在 ±180° 内，俯仰角须在 ±85° 内')
    keys(entry.images, times)
    for (const time of times) {
      const path = entry.images[time]
      check(typeof path === 'string' && assetPattern.test(path) && path.endsWith('/' + scene + '-' + time + '.webp'),
        '场景、时段与图片路径必须一致')
    }
  }
  return manifest
}

// Read RIFF chunks rather than trusting the file name, MIME type or an extended canvas header.
export function checkImage(bytes) {
  const valid = ok => check(ok, '请选择完整的静态 WebP 全景图')
  check(bytes.length <= limit, '每张图片最多 20 MiB', 413)
  valid(bytes.length >= 26 && bytes.toString('latin1', 0, 4) === 'RIFF' &&
    bytes.toString('latin1', 8, 12) === 'WEBP' && bytes.readUInt32LE(4) === bytes.length - 8)
  let canvas, width, height
  for (let at = 12; at < bytes.length;) {
    valid(at + 8 <= bytes.length)
    const type = bytes.toString('latin1', at, at + 4)
    const n = bytes.readUInt32LE(at + 4), start = at + 8
    at = start + n + (n & 1)
    valid(at <= bytes.length && n > 0)
    if (type === 'VP8X') {
      valid(start === 20 && n === 10 && !(bytes[start] & 2))
      canvas = [bytes.readUIntLE(start + 4, 3) + 1, bytes.readUIntLE(start + 7, 3) + 1]
    } else if (type === 'VP8 ') {
      valid(!width && n > 10 && !(bytes[start] & 1) && bytes.readUIntBE(start + 3, 3) === 0x9d012a &&
        (bytes.readUIntLE(start, 3) >>> 5) + 10 <= n)
      width = bytes.readUInt16LE(start + 6) & 16383
      height = bytes.readUInt16LE(start + 8) & 16383
    } else if (type === 'VP8L') {
      valid(!width && n > 5 && bytes[start] === 0x2f && !(bytes[start + 4] & 0xe0))
      const bits = bytes.readUInt32LE(start + 1)
      width = (bits & 16383) + 1
      height = ((bits >>> 14) & 16383) + 1
    } else valid(['ICCP', 'ALPH', 'EXIF', 'XMP '].includes(type) && canvas)
  }
  valid(width && (!canvas || (width === canvas[0] && height === canvas[1])))
  check(width >= 1536 && width <= 8192 && width === 2 * height, '全景图须为 2:1，宽度 1536–8192 像素')
}

async function file(path, max = 64 * 1024) {
  const stat = await lstat(path)
  check(stat.isFile() && stat.size <= max, '文件类型或大小不符合要求')
  return readFile(path)
}
async function directory(path) {
  check((await lstat(path)).isDirectory(), '版本目录无效')
}
const nonce = () => randomBytes(6).toString('hex')
const json = data => JSON.stringify(data, null, 2) + '\n'

const sha = data => createHash('sha256').update(data).digest('hex')
function inside(root, path) {
  const rel = relative(root, path)
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep)
}

export async function themeStore(publicDir, privateDir) {
  const root = await realpath(publicDir)
  const vault = resolve(privateDir ?? join(homedir(), '.elynear', 'world-themes', sha(root).slice(0, 20)))
  const staticRoots = [
    basename(root) === 'world-themes' ? dirname(root) : root,
    fileURLToPath(new URL('../../frontend/', import.meta.url)),
    fileURLToPath(new URL('../../dist/', import.meta.url)),
  ]
  function separate(path) {
    check(!inside(path, root) && !staticRoots.some(folder => inside(folder, path)), '管理库必须独立于静态目录及前端目录')
  }
  separate(vault)
  await mkdir(vault, { recursive: true, mode: 0o700 })
  const archive = await realpath(vault)
  separate(archive)
  await directory(archive)

  async function asset(path) {
    const match = assetPattern.exec(path)
    check(match, '图片路径无效')
    const base = match[1] === 'builtin' ? root : archive
    await directory(join(base, match[1]))
    const data = await file(join(base, path), limit)
    checkImage(data)
    return data
  }

  async function version(id) {
    check(typeof id === 'string' && revisionPattern.test(id), '未找到该主题', 404)
    let name = '内置主题', manifest, hashes
    if (id === 'builtin') manifest = JSON.parse(await file(join(root, 'builtin.json')))
    else {
      await directory(join(archive, id))
      const item = JSON.parse(await file(join(archive, id, 'theme.json')))
      name = plain(item.name)
      manifest = item.manifest
      hashes = item.hashes
      check(hashes && typeof hashes === 'object', '历史版本缺少校验信息')
    }
    check(validate(manifest).revision === id, '版本号与文件不一致')
    return { name, manifest, hashes }
  }

  async function current() {
    try { return validate(JSON.parse(await file(join(root, 'current.json')))) }
    catch (error) {
      if (error.code !== 'ENOENT') throw error
      return (await version('builtin')).manifest
    }
  }

  async function state() {
    const active = await current()
    const ids = (await readdir(archive)).filter(id => id !== 'builtin' && revisionPattern.test(id)).sort().reverse()
    check(active.revision === 'builtin' || ids.includes(active.revision), '当前版本不在此管理库，请检查 WORLD_THEMES_PRIVATE_DIR', 409)
    const history = []
    for (const id of [...ids, 'builtin']) {
      const { name } = await version(id)
      history.push({ id, name, created: id === 'builtin' ? null : Number(id.slice(1, 14)) })
    }
    return { current: active, history }
  }

  // Writers using the same volume serialize the compare-and-swap, including across processes.
  async function locked(task) {
    const lock = join(root, '.publish-lock')
    try { await mkdir(lock) }
    catch (error) {
      if (error.code === 'EEXIST') throw new ThemeError('另一个发布操作正在进行，请稍后重试', 409)
      throw error
    }
    try { return await task() }
    finally { await rmdir(lock) }
  }

  async function save(name, draft, uploads) {
    name = plain(name)
    const source = await version(validate(draft).revision)
    const id = 'v' + Date.now() + '-' + nonce()
    const stage = join(archive, '.stage-' + id)
    const manifest = structuredClone(draft)
    const hashes = {}
    manifest.revision = id
    await mkdir(stage)
    try {
      for (const scene of scenes) for (const time of times) {
        const name = scene + '-' + time + '.webp'
        const images = manifest.scenes[scene].images
        check(images[time] === source.manifest.scenes[scene].images[time], '请通过上传替换图片')
        if (uploads.has(name)) {
          const blob = uploads.get(name)
          check(typeof blob?.arrayBuffer === 'function' && blob.size <= limit, '请选择不超过 20 MiB 的 WebP 文件')
          const bytes = Buffer.from(await blob.arrayBuffer())
          checkImage(bytes)
          await writeFile(join(stage, name), bytes, { flag: 'wx' })
          images[time] = id + '/' + name
          hashes[images[time]] = sha(bytes)
        } else {
          const path = images[time]
          hashes[path] = sha(await asset(path))
          check(!source.hashes || hashes[path] === source.hashes[path], '原版本图片内容已改变，请恢复备份', 409)
        }
      }
      await writeFile(join(stage, 'theme.json'), json({ name, manifest, hashes }), { flag: 'wx' })
      await rename(stage, join(archive, id))
      return { name, manifest }
    } catch (error) {
      await rm(stage, { force: true, recursive: true })
      throw error
    }
  }

  async function activate(id, expected) {
    return locked(async () => {
      const active = await current()
      check(active.revision === expected, '线上版本已改变，请重新载入后再发布', 409)
      const { manifest, hashes } = await version(id)
      const pending = []
      // A child can reuse one file from an unpublished parent. Expose only selected files.
      for (const scene of scenes) for (const time of times) {
        const path = manifest.scenes[scene].images[time]
        const digest = sha(await asset(path))
        check(!hashes || hashes[path] === digest, '版本图片校验失败，请恢复备份', 409)
        if (path.startsWith('builtin/')) continue
        try {
          await directory(dirname(join(root, path)))
          check(sha(await file(join(root, path), limit)) === digest, '同名公开图片内容不一致，已停止发布', 409)
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
          pending.push(path)
        }
      }
      for (const path of pending) {
        const target = join(root, path)
        await mkdir(dirname(target), { recursive: true })
        await directory(dirname(target))
        const data = await asset(path)
        check(sha(data) === hashes[path], '版本图片校验失败，请恢复备份', 409)
        await writeFile(target, data, { flag: 'wx' })
      }
      const temp = join(root, '.current-' + nonce() + '.tmp')
      try {
        await writeFile(temp, json(manifest), { flag: 'wx' })
        await rename(temp, join(root, 'current.json'))
      }
      finally { await rm(temp, { force: true }) }
      return manifest
    })
  }
  return { asset, version, state, save, activate, archive }
}

import { createHash, randomBytes } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'

export const scenes = ['courtyard', 'tide', 'isles', 'cabin']
export const times = ['day', 'sunset', 'night']
export const limit = 20 * 1024 * 1024
export const musicLimit = 12 * 1024 * 1024
const revisionPattern = /^(?:builtin|v\d{13}-[a-f0-9]{12})$/
const assetPattern = /^(builtin|v\d{13}-[a-f0-9]{12})\/(courtyard|tide|isles|cabin|w-[a-f0-9]{12})(?:-(day|sunset|night)\.webp|\.mp3)$/
export const uploadPattern = /^(courtyard|tide|isles|cabin|w-[a-f0-9]{12})(?:-(day|sunset|night)\.webp|\.mp3)$/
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
function entries(manifest) {
  return [...Object.entries(manifest.scenes), ...(manifest.worlds ?? []).map(world => [world.id, world])]
}
function description(value) {
  check(typeof value === 'string' && value.trim() && value.length <= 240 &&
    !/[\p{Cc}\p{Cf}<>\u2028\u2029]/u.test(value), '热点手记须为 1–240 个纯文本字符')
  return value.trim()
}
export function validate(manifest, editing = false) {
  keys(manifest, ['schema', 'revision', 'scenes', ...(manifest?.worlds === undefined ? [] : ['worlds'])])
  check(manifest.schema === 1 && typeof manifest.revision === 'string' &&
    revisionPattern.test(manifest.revision), '主题版本格式不正确')
  keys(manifest.scenes, scenes)
  if (manifest.worlds !== undefined) {
    check(Array.isArray(manifest.worlds) && manifest.worlds.length <= 12, '每个版本最多包含 12 个漫游世界')
    const ids = new Set()
    for (const world of manifest.worlds) {
      check(typeof world?.id === 'string' && /^w-[a-f0-9]{12}$/.test(world.id) && !ids.has(world.id), '漫游世界编号无效或重复')
      ids.add(world.id)
    }
  }
  for (const [scene,entry] of entries(manifest)) {
    const custom = !scenes.includes(scene)
    keys(entry, ['title', 'hotspot', 'images', ...(custom ? ['id','description','music'] : entry?.music === undefined ? [] : ['music'])])
    if (custom) {
      check(Array.isArray(entry.description) && entry.description.length === 2, '请同时填写中英文热点手记')
      entry.description = Array.from(entry.description, description)
    }
    if (entry.music !== undefined && entry.music !== null) {
      check(typeof entry.music === 'string' && assetPattern.test(entry.music) && !entry.music.startsWith('builtin/') &&
        entry.music.endsWith('/' + scene + '.mp3'), '音乐资源与场景不符')
    }
    check(Array.isArray(entry.title) && entry.title.length === 2, '请同时填写中文和英文标题')
    entry.title = Array.from(entry.title, plain)
    check(Array.isArray(entry.hotspot) && entry.hotspot.length === 2 &&
      [180, 85].every((max, i) => Number.isFinite(entry.hotspot[i]) && Math.abs(entry.hotspot[i]) <= max),
      '水平角须在 ±180° 内，俯仰角须在 ±85° 内')
    keys(entry.images, times)
    for (const time of times) {
      const path = entry.images[time]
      if (custom && editing && path === '') continue
      check(typeof path === 'string' && assetPattern.test(path) && (!custom || !path.startsWith('builtin/')) && path.endsWith('/' + scene + '-' + time + '.webp'),
        '场景、时段与图片路径必须一致，请通过上传替换图片')
    }
  }
  return manifest
}

// Accept contiguous MPEG Layer III frames with optional ID3v2 / ID3v1 tags.
// The actual browser decoder still decides whether playback is possible.
export function checkMusic(bytes) {
  check(bytes.length <= musicLimit, '背景音乐最多 12 MiB', 413)
  const valid = ok => check(ok, '请选择完整的 MP3 背景音乐')
  let at = 0, end = bytes.length, frames = 0
  if (bytes.toString('latin1',0,3)==='ID3') {
    valid(end >= 10 && [2,3,4].includes(bytes[3]))
    const size=bytes.subarray(6,10)
    valid(size.every(n=>n<128))
    at=10+size.reduce((v,n)=>128*v+n,0)+(bytes[3]===4 && bytes[5]&16 ? 10 : 0)
  }
  if (end>=128 && bytes.toString('latin1',end-128,end-125)==='TAG') end-=128
  while (at < end) {
    valid(at+4<=end && bytes[at]===255 && (bytes[at+1]&0xe6)===0xe2)
    const version=(bytes[at+1]>>3)&3, info=bytes[at+2]
    const rate=[44100,48000,32000][(info>>2)&3]/(version===3 ? 1 : version===2 ? 2 : 4)
    const kbps=(version===3 ? [0,32,40,48,56,64,80,96,112,128,160,192,224,256,320] :
      [0,8,16,24,32,40,48,56,64,80,96,112,128,144,160])[info>>4]
    valid(version!==1 && rate && kbps)
    at+=Math.floor((version===3?144000:72000)*kbps/rate)+((info>>1)&1)
    frames++
  }
  valid(at===end && frames>=2)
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

// Resolve the existing part before mkdir. On macOS /var and /private/var
// can identify the same directory, including when the leaf does not exist yet.
async function prospectivePath(path) {
  let existing = path
  while (true) {
    try { return join(await realpath(existing), relative(existing, path)) }
    catch (error) {
      const parent = dirname(existing)
      if (error.code !== 'ENOENT' || parent === existing) throw error
      existing = parent
    }
  }
}

export async function themeStore(publicDir, privateDir) {
  const root = await realpath(publicDir)
  const vault = resolve(privateDir ?? join(homedir(), '.elynear', 'world-themes', sha(root).slice(0, 20)))
  const candidates = [
    basename(root) === 'world-themes' ? dirname(root) : root,
    fileURLToPath(new URL('../../frontend/', import.meta.url)),
    fileURLToPath(new URL('../../dist/', import.meta.url)),
  ]
  const staticRoots = [...candidates, ...await Promise.all(candidates.map(prospectivePath))]
  function separate(path) {
    check(!inside(path, root) && !staticRoots.some(folder => inside(folder, path)), '管理库必须独立于静态目录及前端目录')
  }
  separate(vault)
  const canonical = await prospectivePath(vault)
  separate(canonical)
  await mkdir(canonical, { recursive: true, mode: 0o700 })
  const archive = await realpath(vault)
  separate(archive)
  await directory(archive)

  async function asset(path) {
    const match = assetPattern.exec(path)
    check(match, '图片路径无效')
    const base = match[1] === 'builtin' ? root : archive
    await directory(join(base, match[1]))
    const music = path.endsWith('.mp3')
    const data = await file(join(base, path), music ? musicLimit : limit)
    if (music) checkMusic(data)
    else checkImage(data)
    return data
  }

  async function version(id) {
    check(typeof id === 'string' && revisionPattern.test(id), '未找到该主题', 404)
    let name = '内置主题', manifest, hashes
    if (id === 'builtin') manifest = JSON.parse(await file(join(root, 'builtin.json')))
    else {
      await directory(join(archive, id))
      const item = JSON.parse(await file(join(archive, id, 'theme.json'), 128 * 1024))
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
    const source = await version(validate(draft,true).revision)
    const prior = new Map(entries(source.manifest))
    const id = 'v' + Date.now() + '-' + nonce()
    const stage = join(archive, '.stage-' + id)
    const manifest = structuredClone(draft)
    const hashes = {}
    manifest.revision = id
    await mkdir(stage)
    try {
      const remaining = new Set(uploads.keys())
      async function materialize(filename, path, previous, music) {
        // Never allow a draft to reference assets from unrelated private versions.
        if (music && path == null && !uploads.has(filename)) return null
        check(path === previous || (music && path == null), '请通过上传替换图片或音乐')
        if (uploads.has(filename)) {
          remaining.delete(filename)
          const blob = uploads.get(filename)
          check(typeof blob?.arrayBuffer === 'function' && blob.size <= (music ? musicLimit : limit),
            music ? '请选择不超过 12 MiB 的 MP3 文件' : '请选择不超过 20 MiB 的 WebP 文件')
          const bytes = Buffer.from(await blob.arrayBuffer())
          if (music) checkMusic(bytes)
          else checkImage(bytes)
          await writeFile(join(stage, filename), bytes, { flag: 'wx' })
          const next = id + '/' + filename
          hashes[next] = sha(bytes)
          return next
        }
        check(path, '新增漫游世界须上传白天、黄昏、夜晚三张全景图')
        hashes[path] = sha(await asset(path))
        check(!source.hashes || hashes[path] === source.hashes[path], '原版本资源内容已改变，请恢复备份', 409)
        return path
      }
      for (const [key,entry] of entries(manifest)) {
        const old = prior.get(key)
        for (const time of times) {
          entry.images[time] = await materialize(key+'-'+time+'.webp',entry.images[time],old?.images[time] ?? '',false)
        }
        if (entry.music !== undefined || uploads.has(key+'.mp3')) {
          entry.music = await materialize(key+'.mp3',entry.music,old?.music,true)
        }
      }
      check(!remaining.size, '存在未关联到场景的资源')
      validate(manifest)
      check(Buffer.byteLength(json(manifest)) <= 65536, '主题清单超过 64 KiB，请缩短内容')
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
      const paths = entries(manifest).flatMap(([,entry]) =>
        [...Object.values(entry.images), ...(entry.music ? [entry.music] : [])])
      for (const path of paths) {
        const digest = sha(await asset(path))
        check(!hashes || hashes[path] === digest, '版本资源校验失败，请恢复备份', 409)
        if (path.startsWith('builtin/')) continue
        try {
          await directory(dirname(join(root, path)))
          check(sha(await file(join(root, path), limit)) === digest, '同名公开资源内容不一致，已停止发布', 409)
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
        check(sha(data) === hashes[path], '版本资源校验失败，请恢复备份', 409)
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

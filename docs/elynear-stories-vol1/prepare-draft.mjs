// Run from the repository. Only the theme manager can publish this draft.
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import { themeStore, times } from '../../deploy/world-themes/themes.mjs'

const here = file => new URL(file, import.meta.url)
const pack = JSON.parse(await readFile(here('collection.json'), 'utf8'))
const selected = process.argv.slice(2)
const keys = ['rain', 'wash', 'ferry', 'kitchen']
if (!selected.length || new Set(selected).size !== selected.length || selected.some(k => !keys.includes(k))) {
  throw new Error('请列出要加入同一草稿的场景，每项只写一次。可选 rain wash ferry kitchen')
}
const store = await themeStore(
  process.env.WORLD_THEMES_DIR || fileURLToPath(here('../../frontend/public/world-themes/')),
  process.env.WORLD_THEMES_PRIVATE_DIR
)
const { current } = await store.state()
const draft = structuredClone(current)
draft.worlds ??= []
if (draft.worlds.length + selected.length > 12) throw new Error('加入后将超过 12 个漫游世界，未保存。')

const uploads = new Map()
for (const key of selected) {
  const { title, description, hotspot } = pack.worlds.find(item => item.slug === key)
  if (draft.worlds.some(w => w.title.some((s, i) => s === title[i]))) {
    throw new Error('当前版本中已存在同名场景，请在主题管理工具中核对。未保存。')
  }
  const id = 'w-' + randomBytes(6).toString('hex')
  draft.worlds.push({ id, title, description, hotspot, music: null, images: { day: '', sunset: '', night: '' } })
  for (const time of times) {
    const image = await readFile(here('panorama/' + key + '-' + time + '.webp'))
    uploads.set(id + '-' + time + '.webp', new Blob([image], { type: 'image/webp' }))
  }
  const audio = await readFile(here('audio/' + key + '.mp3'))
  uploads.set(id + '.mp3', new Blob([audio], { type: 'audio/mpeg' }))
}
const { name, manifest } = await store.save('还想多坐一会儿 · ' + selected.join(' + '), draft, uploads)
console.log('已保存为新的私有草稿，未发布。', name, manifest.revision)
console.log('基于版本', current.revision, '。若期间另有更新，请先核对版本差异。')

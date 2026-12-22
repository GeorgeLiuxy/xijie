// Capture precisely the shipped component glyphs and catalogues for the staff
// bundle. Vite and React are build dependencies only. No user content is read.
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))

async function artwork(element) {
  const markup = renderToStaticMarkup(element)
  if (markup.includes('<img ')) {
    const src = /<img [^>]*src="([^"]+)"/.exec(markup)?.[1]
    const path = resolve(root, '.' + src)
    if (!src || !path.startsWith(resolve(root, 'frontend/src') + sep) || !path.endsWith('.webp'))
      throw new Error('Unexpected gift illustration')
    return { type: 'image', file: src.slice(1), base64: (await readFile(path)).toString('base64') }
  }
  if (!markup.startsWith('<svg ') || /<script|\bhref=|<foreignObject/i.test(markup)) throw new Error('Unexpected gift icon')
  const type = markup.includes('data-light=') ? 'light' : markup.includes('data-illustration=') ? 'illustration' : 'symbol'
  const component = { light:'GiftLight', illustration:'GiftIllustration', symbol:'GiftIcon' }[type]
  const svg = markup.replace('var(--lamp-core)', '#fff6c6').replace('var(--lamp-glass)', '#ffd189')
    .replace('class="gift-light-halo"', 'opacity="0"').replaceAll('currentColor', '#244a54')
    .replace('<svg ', '<svg ' + (markup.includes('xmlns=') ? '' : 'xmlns="http://www.w3.org/2000/svg" '))
  return { type, file: 'frontend/src/gifts/' + component + '.tsx',
    base64: Buffer.from(svg).toString('base64') }
}

export async function prepareGiftMaterials() {
  const cacheDir = await mkdtemp(join(tmpdir(), 'elynear-art-'))
  let vite
  try {
    vite = await createServer({
      root, configFile: false, envFile: false, cacheDir, publicDir: false, logLevel: 'silent',
      server: { middlewareMode: true, hmr: false, watch: null }, appType: 'custom',
      optimizeDeps: { noDiscovery: true }, oxc: { jsx: { runtime: 'automatic' } },
    })
    const load = path => vite.ssrLoadModule('/' + path)
    const { giftCatalog: client, categoryLabels } = await load('frontend/src/gifts/catalog.ts')
    const { giftCatalog: seeds } = await load('backend/services/gifts/src/catalog.ts')
    const { displayable } = await load('backend/services/gifts/src/contracts.ts')
    const { decoration } = await load('frontend/src/gifts/placement.ts')
    const { GiftIcon } = await load('frontend/src/gifts/GiftIcon.tsx')
    const visuals = {}
    for (const gift of client) {
      const placement = decoration(gift)
      const seed = seeds.find(row => row.id === gift.id)
      visuals[gift.id] = { placement, displayable: seed ? !!displayable(seed) : null,
        art: await artwork(createElement(GiftIcon, { id: gift.id })) }
    }
    return { client, seeds, visuals, categoryLabels }
  } finally {
    await vite?.close()
    await rm(cacheDir, { recursive: true, force: true })
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  process.stdout.write(JSON.stringify(await prepareGiftMaterials()))

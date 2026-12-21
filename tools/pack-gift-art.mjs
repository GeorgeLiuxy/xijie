// Optional maintenance step. The app ships the generated WebP renditions so
// neither developer nor release builds require an image tool or the art archive.
import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const assets = new URL('../frontend/src/gifts/art/', import.meta.url)
mkdirSync(assets, {recursive: true})
for (const id of ['paper-crane','postcard','family-letter']) {
  const original = new URL('../docs/elynear-stories-vol1/art/' + id + '.png', import.meta.url)
  execFileSync('cwebp', ['-quiet','-resize','288','0','-q','93','-m','6','-metadata','none',
    fileURLToPath(original), '-o', fileURLToPath(new URL(id + '.webp', assets))])
}

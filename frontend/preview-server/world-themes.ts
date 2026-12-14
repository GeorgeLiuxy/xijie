import { open } from 'node:fs/promises'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Connect, Plugin } from 'vite'

const image = /^(builtin|v[0-9]{13}-[a-f0-9]{12})\/(courtyard|cabin|isles|tide|w-[a-f0-9]{12})-(day|sunset|night)\.webp$/
const music = /^v[0-9]{13}-[a-f0-9]{12}\/(courtyard|cabin|isles|tide|w-[a-f0-9]{12})\.mp3$/

function serveThemes(base: string, root: string): Connect.NextHandleFunction {
  const prefix = base + 'world-themes/'
  return async (req, res, next) => {
    const pathname = req.url?.split('?', 1)[0] ?? ''
    // Block alternate public/, @fs/ and encoded paths before Vite's static middleware.
    let decoded: string
    try {
      decoded = decodeURIComponent(pathname)
    } catch {
      res.writeHead(400).end()
      return
    }
    if (!/(^|[/\\])world-themes([/\\]|$)/i.test(decoded)) return next()
    const name = pathname.startsWith(prefix) ? pathname.slice(prefix.length) : ''
    const manifest = name === 'current.json' || name === 'builtin.json'
    res.setHeader('Cache-Control', 'no-store')
    if ((req.method !== 'GET' && req.method !== 'HEAD') || (!manifest && !image.test(name) && !music.test(name))) {
      res.writeHead(404).end()
      return
    }

    // Resolve on every request. New releases do not enter Vite's startup public-file index.
    try {
      const file = await open(path.join(root, name)).catch(error => {
        if (name === 'current.json' && error.code === 'ENOENT') return open(path.join(root, 'builtin.json'))
        throw error
      })
      try {
        const stat = await file.stat()
        if (!stat.isFile()) return void res.writeHead(404).end()
        res.setHeader('Content-Type', manifest ? 'application/json; charset=utf-8' : music.test(name) ? 'audio/mpeg' : 'image/webp')
        if (!manifest) res.setHeader('Cache-Control', name.startsWith('v') ? 'public, max-age=31536000, immutable' : 'no-cache')
        res.setHeader('Content-Length', stat.size)
        if (req.method === 'HEAD') res.end()
        else await pipeline(file.createReadStream(), res)
      } finally {
        await file.close()
      }
    } catch {
      if (!res.headersSent && !res.destroyed) res.writeHead(404).end()
    }
  }
}

export function worldThemes(): Plugin {
  return {
    name: 'world-themes',
    enforce: 'pre',
    config: () => ({ server: { watch: { ignored: ['**/world-themes/**'] } } }),
    configureServer({ config, middlewares }) {
      middlewares.use(serveThemes(config.base, path.join(config.publicDir, 'world-themes')))
    },
    configurePreviewServer({ config, middlewares }) {
      middlewares.use(serveThemes(config.base, path.resolve(config.root, config.build.outDir, 'world-themes')))
    },
  }
}

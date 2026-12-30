import { readFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { isIP } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const [raw, ...rest] = process.argv.slice(2)
const market = process.env.XIJIE_MARKET || 'global'
if (!['global','mainland'].includes(market)) throw new Error('XIJIE_MARKET must be global or mainland.')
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
  process.chdir(repo)
  Object.assign(process.env, { VITE_XIJIE_AUTH_MODE: 'service', VITE_XIJIE_MARKET: market, XIJIE_IDENTITY_URL: url.origin })
  delete process.env.FIGMA_PUBLIC_URL
  const { build } = await import('vite')
  await build({ mode: 'production', build: { outDir: assets, emptyOutDir: true } })

  // WebKit cannot intercept HTTPS subresources. Keep the shared public build
  // intact, and compile a self-contained root document from the same sources.
  const mediaRoot = 'elynear-art://bundle/'
  const theme = JSON.parse(readFileSync(path.join(assets,'world-themes/builtin.json'),'utf8'))
  if (theme.revision !== 'builtin') throw new Error('Missing built-in theme')
  for (const scene of Object.values(theme.scenes)) {
    for (const name of Object.values(scene.images)) {
      if (!/^builtin\/[a-z0-9-]+\.webp$/.test(name) || !readFileSync(path.join(assets,'world-themes',name)).length)
        throw new Error('Missing published fallback scene')
    }
  }
  const { output } = await build({
    define: {
      __ELYNEAR_BUNDLED_MEDIA__: JSON.stringify(mediaRoot),
      __ELYNEAR_BUNDLED_THEME__: JSON.stringify(theme),
    },
    experimental: {
      // Only static artwork and media. The document, all links and fetches
      // retain the configured HTTPS origin and the normal cookie boundaries.
      renderBuiltUrl(file) {
        if (/^assets\/[A-Za-z0-9_-]+\.(webp|png|jpg|mp3|mp4)$/.test(file)) return mediaRoot + file
      },
    },
    mode: 'production', logLevel: 'error',
    build: {
      write: false, modulePreload: false, cssCodeSplit: false,
      assetsInlineLimit: file => /[/\\]src[/\\]brand[/\\]/.test(file) ? true : undefined,
      rolldownOptions: { output: { codeSplitting: false } },
    },
  })
  for (const file of output) {
    if (file.type !== 'asset' || !/\.(webp|png|jpg|mp3|mp4)$/.test(file.fileName)) continue
    if (!Buffer.from(file.source).equals(readFileSync(path.join(assets,file.fileName))))
      throw new Error('Media differs from the shared web build: ' + file.fileName)
  }
  const scripts = output.filter(file => file.type === 'chunk')
  const styles = output.filter(file => file.fileName.endsWith('.css'))
  const html = output.find(file => file.fileName === 'index.html')?.source
  // Rolldown retains self references in dynamicImports after inlining.
  if (!html || scripts.length !== 1 || !scripts[0].isEntry || scripts[0].imports.length ||
      scripts[0].dynamicImports.some(file => file !== scripts[0].fileName) ||
      styles.length !== 1 || /<\/style/i.test(styles[0].source)) {
    throw new Error('The iOS app entry requires one self-contained module and stylesheet.')
  }
  const scriptTag = '<script type="module" crossorigin src="/' + scripts[0].fileName + '"></script>'
  const styleTag = '<link rel="stylesheet" crossorigin href="/' + styles[0].fileName + '">'
  if (!html.includes(scriptTag) || !html.includes(styleTag) || !html.includes('</body>')) {
    throw new Error('Unexpected iOS app entry markup.')
  }
  // Let WebKit parse the launch markup before the large inline module.
  // Legacy full-screen sheets also use raw env() in Tailwind utilities.
  // Keep WebKit's value as a fallback until UIKit publishes this window's insets.
  const css = styles[0].source.replace(/env\(safe-area-inset-(top|bottom|left|right)\)/g,
    (_, side) => 'var(--safe-area-inset-' + side + ',env(safe-area-inset-' + side + '))')
  const entry = html
    .replace(scriptTag, '')
    .replace('</body>', () => '<script type="module">' + scripts[0].code.replace(/<\/script/gi, '<\\/script') + '</script>\n  </body>')
    .replace(styleTag, () => '<style>' + css + '</style>')
  writeFileSync(path.join(generated, 'AppEntry.html'), entry)

  const config = {
    appId: 'app.elysium.xijie', appName: market === 'global' ? 'Elynear' : '西界', webDir: 'public', loggingBehavior: 'none',
    packageClassList: [], server: { url: url.origin, errorPath: 'release-offline.html' },
    ios: { limitsNavigationsToAppBoundDomains: true, webContentsDebuggingEnabled: false, appendUserAgent: 'ElynearMarket/' + market },
  }
  const offline = readFileSync(path.join(ios, '../release-offline.html'), 'utf8')
  writeFileSync(path.join(assets, 'release-offline.html'), offline.replace('{{APP_HOME}}', url.origin + '/'))
  writeFileSync(path.join(generated, 'capacitor.config.json'), JSON.stringify(config, null, 2) + '\n')
  writeFileSync(settings, [
    'XIJIE_SERVICE_HOST = ' + url.hostname,
    'XIJIE_APP_NAME = ' + config.appName,
    'XIJIE_DEFAULT_LOCALE = ' + (market === 'global' ? 'en' : 'zh-Hans'),
    '',
  ].join('\n'))
  console.log('Prepared iOS service resources for ' + url.origin)
} finally {
  if (!buildOwnsLock) rmSync(lock, { recursive: true, force: true })
}

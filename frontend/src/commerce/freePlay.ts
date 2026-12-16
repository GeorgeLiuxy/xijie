// Both Play builds share the same web bundle, age policy and private-only
// features. The marker only restricts UI. A purchase also needs the native
// plugin, a server-approved catalogue, matching Play price and verified order.
function playEdition() {
  if (typeof navigator === 'undefined') return
  const tokens = navigator.userAgent?.split(/\s+/) ?? []
  const releases = tokens.filter(token => token.startsWith('ElynearRelease/'))
  if (!releases.length) return
  const markets = tokens.filter(token => token.startsWith('ElynearMarket/'))
  if (markets.length === 1 && markets[0] === 'ElynearMarket/global'
    && releases.length === 1 && releases[0] === 'ElynearRelease/play-v1') return 'billing'
  // Unknown or conflicting markers on a store build must not enable purchases.
  if (markets.length || releases.includes('ElynearRelease/free-v1') || releases.includes('ElynearRelease/play-v1')) return 'free'
}

export function isPlayRelease() {
  return playEdition() !== undefined
}

export function isFreePlayRelease() {
  return playEdition() === 'free'
}

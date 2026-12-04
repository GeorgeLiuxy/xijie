export async function currentPrivacyNotice(locale: 'zh-CN' | 'en', signal: AbortSignal) {
  const response = await fetch('/v1/policies/current?locale=' + locale, {
    signal, mode: 'same-origin', credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
  })
  if (!response.ok) throw new Error('Privacy notice unavailable')
  const records = (await response.json()).data
  const matches = Array.isArray(records) ? records.filter(record => record?.kind === 'privacy_notice') : []
  const policy = matches[0]
  if (matches.length !== 1 || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(policy.id) ||
      !Number.isSafeInteger(policy.version) || policy.version <= 0 ||
      policy.documentUrl !== '/v1/policies/' + policy.id + '/' + policy.version + '?locale=' + locale) {
    throw new Error('Invalid privacy notice')
  }
  return { documentUrl: policy.documentUrl as string, publicContact: policy.publicContact as unknown }
}

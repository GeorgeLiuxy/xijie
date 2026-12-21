import { readFile } from 'node:fs/promises'
import { readGiftCatalog } from './business.mjs'
import { OperationError } from './errors.mjs'

const fields = ['id','version','name','en','category','icon','cost','effect','outcome','outcomeEn','audience','stackable','available','render']
const identifier = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,79}$/.test(value)
const whole = value => Number.isSafeInteger(value) && value > 0
const readable = value => typeof value === 'string' && value.trim() !== '' && value.length <= 1024 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)

function project(value) {
  if (!value || !identifier(value.id) || !whole(value.version) || typeof value.stackable !== 'boolean'
      || typeof value.available !== 'boolean' || !Number.isSafeInteger(value.cost) || value.cost < 0
      || ![value.name,value.en,value.outcome,value.outcomeEn].every(readable)
      || ![value.category,value.icon,value.effect,value.render].every(identifier)
      || !Array.isArray(value.audience) || !value.audience.length || value.audience.length > 3
      || !value.audience.every(type=>['person','pet','object'].includes(type))
      || new Set(value.audience).size !== value.audience.length) return null
  return Object.fromEntries(fields.map(key=>[key,key === 'audience' ? [...value[key]].sort() : value[key]]))
}
function index(items) {
  const map = new Map()
  if (!Array.isArray(items) || items.length > 500) throw Error('Invalid catalogue')
  for (const item of items) {
    if (!identifier(item?.id) || map.has(item.id)) throw Error('Invalid gift identifier')
    map.set(item.id,item)
  }
  return map
}
const direct = item => !!item?.available && item.audience.includes('person') && ['keepsake','prop'].includes(item.effect)
const changed = (a,b) => fields.filter(field=>JSON.stringify(a[field]) !== JSON.stringify(b[field]))

// Never publish a complete DB snapshot. Even for unknown rows only allowlisted
// gift properties or an invalid-record marker may leave the staff service.
export function compareMaterials(reference, fromDatabase) {
  const clients = index(reference.client)
  const seeds = index(reference.seeds)
  const db = fromDatabase === null ? null : index(fromDatabase)
  const ids = new Set([...clients.keys(), ...seeds.keys(), ...(db?.keys() ?? [])])
  const rows = []
  for (const id of ids) {
    const client = project(clients.get(id)), seed = project(seeds.get(id))
    const dbRow = db?.get(id), active = project(dbRow?.snapshot)
    const known = client ?? seed ?? active
    const asset = client && reference.visuals[id]
    const sourceDiff = client && seed ? changed(client,seed) : !clients.has(id) && !seeds.has(id) ? [] : ['source']
    if (asset && asset.displayable !== null && !!asset.placement !== asset.displayable) sourceDiff.push('placement')
    if (client && !asset?.art) sourceDiff.push('art')
    const diff = active && seed ? changed(seed,active) : []
    const state = !db ? 'unknown' : !dbRow ? 'missing'
      : !active || active.id !== id || !whole(dbRow.version) || dbRow.version !== active.version ? 'invalid'
      : !seed ? 'extra' : diff.length ? 'different' : 'match'
    rows.push({
      id, client, seed, state, active: state === 'invalid' ? null : active,
      dbVersion: whole(dbRow?.version) ? dbRow.version : null,
      category: known && Object.hasOwn(reference.categoryLabels,known.category) ? reference.categoryLabels[known.category] : null,
      art: asset?.art ?? null, placement: asset?.placement ?? null,
      direct: direct(seed), activeDirect: !db || state === 'invalid' ? null : direct(active),
      sourceDiff, diff,
    })
  }
  return { connected: !!db, rows }
}

let bundled
async function loadReference() {
  try { return JSON.parse(await readFile(new URL('./gift-materials.json',import.meta.url),'utf8')) }
  catch (error) {
    if (error.code !== 'ENOENT') throw error
    // A source checkout has no generated file. Release bundles always include
    // it and never require the authoring toolchain at runtime.
    const { prepareGiftMaterials } = await import('../../tools/prepare-gift-materials.mjs')
    return prepareGiftMaterials()
  }
}

export function materialsApi(staff, query = readGiftCatalog, reference) {
  return async token => {
    const finish = staff.contentAccess(token,'materials_view')
    let result
    try {
      const local = reference ?? await (bundled ??= loadReference().catch(error => { bundled = undefined; throw error }))
      try { result = compareMaterials(local, await query()) }
      catch { result = compareMaterials(local, null) }
      staff.session(token)
    } catch (error) {
      finish('failed')
      if (error instanceof OperationError) throw error
      throw new OperationError('礼物素材清单无法读取，请核对运营发布包。',503)
    }
    finish(result.connected ? 'success' : 'unknown')
    return { ...result, checkedAt: new Date().toISOString() }
  }
}

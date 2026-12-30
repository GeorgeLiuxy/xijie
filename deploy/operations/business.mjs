import { execFile } from 'node:child_process'
import { isAbsolute } from 'node:path'
import { promisify } from 'node:util'

const run = promisify(execFile)
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const ticket = /^ELY-[1-9][0-9]{11}$/
const users = ['active', 'restricted', 'deletion_pending', 'deleted']
const orders = ['awaiting_payment', 'confirming', 'paid', 'closed']
let running = 0

// Exact IDs and ticket numbers are passed through validated connection settings, never spliced into SQL.
function query(kind, lookup) {
  if (kind === 'catalog') {
    // Only the public template fields needed for comparison. No holder, note,
    // delivery, wallet, order or source outside this table is joined here.
    return `BEGIN READ ONLY;
      SELECT row_to_json(item) FROM (
        SELECT id,version,jsonb_build_object(
          'id',snapshot->'id','version',snapshot->'version','name',snapshot->'name','en',snapshot->'en',
          'category',snapshot->'category','icon',snapshot->'icon','cost',snapshot->'cost',
          'effect',snapshot->'effect','outcome',snapshot->'outcome','outcomeEn',snapshot->'outcomeEn',
          'audience',snapshot->'audience','stackable',snapshot->'stackable','available',snapshot->'available',
          'render',snapshot->'render') AS snapshot
        FROM public.gift_catalog_items ORDER BY id LIMIT 501
      ) AS item; COMMIT;`
  }
  const where = kind === 'order-reference' ? 'WHERE id = (SELECT id FROM public.elynear_order_reference)'
    : lookup ? "WHERE id = current_setting('elynear.lookup')::uuid" : ''
  const select = kind === 'users'
    ? 'SELECT id, status, registered_at AS "createdAt" FROM public.accounts ' + where +
      ' ORDER BY registered_at DESC, id DESC LIMIT 20'
    : 'WITH recent AS MATERIALIZED (SELECT id, account_id, quote_id, payment_state, fulfillment_state, created_at ' +
      'FROM public.commerce_orders ' + where + ' ORDER BY created_at DESC, id DESC LIMIT 20) ' +
      'SELECT o.id, o.account_id AS "accountId", o.payment_state AS status, o.fulfillment_state AS fulfillment,' +
      ' o.created_at AS "createdAt", q.price_amount AS "amountMinor", q.currency ' +
      'FROM recent o JOIN public.commerce_quotes q ON q.id=o.quote_id ORDER BY o.created_at DESC, o.id DESC'
  return 'BEGIN READ ONLY; SELECT row_to_json(item) FROM (' + select + ') AS item; COMMIT;'
}

function parse(line, kind, id) {
  const row = JSON.parse(line)
  if (!uuid.test(row.id) || (id && row.id !== id.toLowerCase()) ||
      !(kind === 'users' ? users : orders).includes(row.status)) throw Error('Invalid result')
  const result = {id:row.id, status:row.status, createdAt:new Date(row.createdAt).toISOString()}
  if (kind === 'users') return result
  const {accountId, fulfillment, amountMinor, currency} = row
  if (!uuid.test(accountId) || !['not_eligible','fulfilled'].includes(fulfillment) ||
      !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !/^[A-Z]{3}$/.test(currency)) throw Error('Invalid order')
  return {...result, accountId, fulfillment, amountMinor, currency}
}

export async function readBusiness(kind, id, source = 'id') {
  if (source === 'reference') {
    if (kind !== 'orders' || typeof id !== 'string' || !(uuid.test(id) || ticket.test(id))) {
      throw new TypeError('Expected one complete order reference')
    }
    return readRows('order-reference', ticket.test(id) ? id : id.toLowerCase())
  }
  if (source !== 'id') throw new TypeError('Unknown lookup type')
  if (!['users','orders'].includes(kind) || (id !== null && (typeof id !== 'string' || !uuid.test(id)))) {
    throw new TypeError('Expected users or orders and a UUID or null')
  }
  return readRows(kind, id)
}

export function readGiftCatalog() {
  return readRows('catalog', null)
}

async function readRows(kind, id) {
  const file = process.env.PGPASSFILE
  if (!file || !isAbsolute(file) || running >= 2) throw Error('Business reader unavailable')
  running++
  try {
    // Never inherit app credentials, alternate service definitions or psql startup files.
    const {stdout} = await run('psql', [
      '-X', '-qAt', '-w', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', '5432',
      '-U', 'xijie_ops_reader', '-d', kind === 'users' ? 'xijie_identity' : 'xijie_gifts', '-c', query(kind,id),
    ], {
      encoding:'utf8', timeout:5000, maxBuffer:kind === 'catalog' ? 1024 * 1024 : 32768, windowsHide:true,
      env:{
        PATH:'/usr/bin:/usr/local/bin', PGPASSFILE:file, PGAPPNAME:'elynear-operations-read',
        PGCONNECT_TIMEOUT:'2', PGCLIENTENCODING:'UTF8', PGSSLMODE:'disable', PGGSSENCMODE:'disable',
        PGOPTIONS:'-c default_transaction_read_only=on -c statement_timeout=2000 -c lock_timeout=300 ' +
          '-c search_path=pg_catalog -c timezone=UTC -c max_parallel_workers_per_gather=0' +
          (kind === 'order-reference' ? ' -c elynear.reference=' + id : id ? ' -c elynear.lookup=' + id : ''),
      },
    })
    const lines = stdout.trim() ? stdout.trim().split(/\r?\n/) : []
    if (kind === 'catalog') {
      if (lines.length > 500) throw Error('Too many gifts')
      return lines.map(line => JSON.parse(line))
    }
    const rows = lines.map(line=>parse(line,kind,kind === 'order-reference' ? null : id))
    if (rows.length > (id ? 1 : 20)) throw Error('Unexpected result size')
    return {rows}
  } catch {
    // Do not forward psql diagnostics, query strings or the credential path.
    throw Error('Business reader unavailable')
  } finally {
    running--
  }
}

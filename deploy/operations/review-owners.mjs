import { constants, openSync, closeSync, fstatSync, readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { OperationError } from './errors.mjs'

// Bind separate, scoped Identity credentials to authenticated staff accounts.
// Never accept a credential, operator name or delegation from a request body.
// No fallback to a shared token when a file is configured.
export function reviewOwners(file, reserved = []) {
  if (file === undefined) return
  let fd
  try {
    if (typeof file !== 'string' || !isAbsolute(file)) throw Error()
    fd = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > 65536 || stat.nlink !== 1 ||
        process.platform !== 'win32' && (![0o400, 0o600].includes(stat.mode & 0o7777) || ![0, process.getuid()].includes(stat.uid))) throw Error()
    const rows = JSON.parse(readFileSync(fd, 'utf8'))
    if (!Array.isArray(rows) || !rows.length || rows.length > 100) throw Error()
    const used = new Set(reserved.filter(Boolean))
    const members = new Map()
    for (const entry of rows) {
      if (!entry || typeof entry.username !== 'string' ||
          !/^[a-z0-9][a-z0-9._-]{2,39}$/.test(entry.username) || members.has(entry.username) ||
          Object.keys(entry).some(key => !['username','reportsToken','governanceToken'].includes(key))) throw Error()
      const values = new Map()
      for (const scope of ['reportsToken','governanceToken']) {
        if (!Object.hasOwn(entry,scope)) continue
        const secret = entry[scope]
        if (typeof secret !== 'string' || !/^[a-f0-9]{64}$/.test(secret) || used.has(secret)) throw Error()
        values.set(scope,secret)
        used.add(secret)
      }
      if (!values.size) throw Error()
      members.set(entry.username,values)
    }
    return scope => username => {
      const secret = members.get(username)?.get(scope)
      if (!secret) throw new OperationError('此账号未配置相应的审核身份，请由有权限的经办人处理。',403)
      return secret
    }
  } catch {
    throw Error('Invalid private review owner configuration')
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}

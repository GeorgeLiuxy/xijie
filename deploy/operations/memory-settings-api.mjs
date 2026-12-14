import { body } from './client-api.mjs'
import { controlRequest } from './control-socket.mjs'
import { check, OperationError } from './errors.mjs'
import { open } from 'node:fs/promises'
import { constants } from 'node:fs'

const actions = new Set(['status', 'configure', 'enable', 'pause', 'remove'])
const models = new Set(['gpt-4.1-mini', 'gpt-4.1-nano', 'gpt-4.1'])
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
const id = value => typeof value === 'string' && uuid.test(value)
const bounded = (value,min,max) => Number.isSafeInteger(value) && value >= min && value <= max
const errors = new Map([
  ['invalid', [400,'请核对模型和配置内容。']],
  ['invalidKey', [400,'请检查密钥是否完整。']],
  ['scope', [400,'请核对开放范围、账号名单及每日次数。']],
  ['stale', [409,'其他管理员已更新配置，请刷新后核对。']],
  ['empty', [409,'请先保存密钥和提炼设置。']],
])
const unavailable = () => new OperationError('暂时无法连接自动记忆服务，请刷新核对当前状态。',503)

function validAccounts(accounts,minimum = 0) {
  return Array.isArray(accounts) && bounded(accounts.length,minimum,50) &&
    accounts.every(id) && new Set(accounts).size === accounts.length
}
function validScope({scopeMode = 'selected',accounts,dailyLimit,dailyTotal},minimumSelected) {
  if (!Array.isArray(accounts) || !bounded(dailyLimit,1,100) || !bounded(dailyTotal,dailyLimit,1000)) return false
  if (scopeMode === 'all_authorized') return accounts.length === 0
  return scopeMode === 'selected' && validAccounts(accounts,minimumSelected)
}
function validInput(input) {
  const configuration = input.action === 'configure'
  const fields = ['action', ...(input.action === 'status' ? [] : ['revision']),
    ...(configuration ? ['key','model','scopeMode','dailyLimit','dailyTotal','accounts'] : []),
    ...(input.action === 'enable' ? ['confirmAll'] : [])]
  check(Object.keys(input).every(key => fields.includes(key)), '配置内容无效。')
  if (input.action !== 'status') check(id(input.revision), '请刷新后重试。')
  if ('confirmAll' in input) check(input.confirmAll === true,'请确认开放范围。')
  if (!configuration) return
  check(models.has(input.model) && validScope(input,1),'请核对模型、开放范围和每日次数。')
  if ('key' in input) check(typeof input.key === 'string' && /^sk-[a-zA-Z0-9_-]{20,500}$/.test(input.key),'请检查密钥是否完整。')
}
function snapshot(value) {
  if (!value || !id(value.revision) || typeof value.enabled !== 'boolean' ||
      typeof value.configured !== 'boolean' || !Array.isArray(value.models) ||
      !value.models.every(model => models.has(model)) || !value.models.includes(value.model) ||
      value.enabled && !value.configured || !value.configured && value.scopeMode === 'all_authorized' ||
      !validScope(value,value.configured ? 1 : 0)) throw unavailable()
  const {revision,enabled,configured,model,models:choices,scopeMode = 'selected',accounts,dailyLimit,dailyTotal} = value
  const {trialAccounts = accounts} = value
  if (!validAccounts(trialAccounts) || scopeMode === 'selected' &&
      (accounts.length !== trialAccounts.length || !accounts.every(account => trialAccounts.includes(account)))) throw unavailable()
  return {revision,enabled,configured,model,models:choices,scopeMode,accounts,trialAccounts,dailyLimit,dailyTotal}
}
export function memorySettingsApi(staff,socketPath) {
  return async (req,token) => {
    const input = await body(req)
    check(actions.has(input?.action),'不支持的操作。')
    const finish = staff.contentAccess(token,'memory_'+input.action)
    let result
    try {
      validInput(input)
    } catch (error) { finish('failed'); throw error }
    try {
      if (!socketPath) throw unavailable()
      result = await controlRequest(socketPath,input)
    } catch { finish('unknown'); throw unavailable() }
    try {
      if (result?.error) {
        const [status,message] = errors.get(result.error) ?? [503,'结果待核对，请刷新当前配置。']
        if (input.action === 'enable' && result.error === 'scope') {
          throw new OperationError('请刷新并重新确认提炼开放范围。',status)
        }
        throw new OperationError(message,status)
      }
      const state = snapshot(result)
      const observation = await readObservation(state)
      check(staff.session(token).role === 'owner','仅主管理员可管理记忆配置。',403)
      finish('success')
      return {...state,observation}
    } catch (error) { finish('failed'); throw error }
  }
}

async function readObservation(state) {
  const path = process.env.ELYNEAR_MEMORY_OBSERVATION_FILE
  if (!state.enabled || !path) return null
  let file
  try {
    file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = await file.stat()
    if (!stat.isFile() || stat.size < 2 || stat.size > 4096) return null
    const data = Buffer.alloc(stat.size)
    const read = await file.read(data,0,data.length,0)
    if (read.bytesRead !== data.length) return null
    const {revision,generatedAt,participants,returnedDay,returnedWeek,recalledDay,recalledWeek} = JSON.parse(data.toString('utf8'))
    const now = Date.now()
    const maxParticipants = state.scopeMode === 'selected' ? state.accounts.length : Number.MAX_SAFE_INTEGER
    if (revision !== state.revision || !bounded(generatedAt,now-48*3600000,now) ||
        !bounded(participants,0,maxParticipants) || !bounded(returnedDay,0,participants) ||
        !bounded(returnedWeek,0,returnedDay) || !bounded(recalledDay,0,returnedDay) ||
        !bounded(recalledWeek,0,Math.min(recalledDay,returnedWeek))) return null
    return {generatedAt,participants,returnedDay,returnedWeek,recalledDay,recalledWeek}
  } catch { return null }
  finally { await file?.close() }
}

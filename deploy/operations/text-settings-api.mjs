import { controlRequest } from './control-socket.mjs'
import { body } from './client-api.mjs'
import { check, OperationError } from './errors.mjs'

const actions = new Set(['status','save','prepare','test','publish','pause','remove','discard'])
const errors = new Map([
  ['invalidKey',[400,'密钥格式有误，请检查是否完整。']],
  ['invalid',[400,'请检查输入内容。']],
  ['scope',[400,'请核对用户 ID、开放范围和每日上限。']],
  ['stale',[409,'其他操作已更新配置，请刷新后核对。']],
  ['busy',[409,'连接测试正在进行，请稍后重试。']],
  ['empty',[409,'请先保存要测试的密钥。']],
  ['untested',[409,'请在发布前重新测试连接。']],
  ['key',[422,'密钥未通过验证，请检查或更换密钥。']],
  ['access',[422,'项目无法使用这个模型，请检查项目权限。']],
  ['network',[503,'未能连接 OpenAI，请稍后重试。']],
  ['response',[502,'未收到完整的测试回复，请重试。']],
  ['provider',[502,'OpenAI 暂时无法完成测试，请稍后重试。']],
  ['limit',[429,'请检查 OpenAI 项目余额和调用上限，稍后再试。']],
  ['rate',[429,'两次测试请间隔 10 秒。']],
])
const unavailable = () => new OperationError('对话服务暂时无法连接，请刷新核对状态。',503)
const id = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
function publicState(result) {
  const {revision,model,active,candidate,testedAt,verified} = result
  if (typeof revision!=='string'||!id.test(revision)||model!=='gpt-5.4-mini'||
      typeof candidate!=='boolean'||typeof verified!=='boolean'||!(testedAt===null||Number.isSafeInteger(testedAt))) throw unavailable()
  if (!active) return {revision,model,active:null,candidate,testedAt,verified}
  const {accounts,dailyLimit,dailyTotal,activatedAt} = active
  if (!Array.isArray(accounts)||!accounts.length||accounts.length>100||
      !accounts.every(v=>typeof v==='string'&&(v==='*'||id.test(v)))||
      ![dailyLimit,dailyTotal,activatedAt].every(Number.isSafeInteger)) throw unavailable()
  return {revision,model,candidate,testedAt,verified,active:{accounts,dailyLimit,dailyTotal,activatedAt}}
}
export function textSettingsApi(staff,socketPath) {
  return async (req,token)=>{
    const input = await body(req)
    check(actions.has(input?.action),'不支持的操作')
    const finish = staff.contentAccess(token,'text_'+input.action)
    let result
    try {
      if (!socketPath) throw unavailable()
      result = await controlRequest(socketPath,input)
    } catch {
      finish('unknown')
      throw unavailable()
    }
    try {
      if (result?.error) {
        const [status,message] = errors.get(result.error) ?? [503,'无法确认保存结果，请刷新核对。']
        throw new OperationError(message,status)
      }
      const snapshot = publicState(result)
      check(staff.session(token).role==='owner','仅主管理员可管理对话。',403)
      finish('success')
      return snapshot
    } catch (e) { finish('failed'); throw e }
  }
}

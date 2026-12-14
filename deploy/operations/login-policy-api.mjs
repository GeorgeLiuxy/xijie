import { body } from './client-api.mjs'
import { check, OperationError } from './errors.mjs'

const endpoint = 'http://127.0.0.1:3101/internal/v1/login-policy'
const legacy = ['sms','password','google','apple','wechat','guest']
const all = ['account','email',...legacy]
const revision = value => Number.isSafeInteger(value) && value >= 0
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const exact = (value, names) => object(value) && Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value,key))
const platforms = value => Array.isArray(value) && value.every(p => ['android','ios','web'].includes(p)) && new Set(value).size === value.length

// Only policy fields may cross the staff/identity boundary, in either direction.
function validPolicy(policy) {
  const methods = policy?.channels?.length === legacy.length ? legacy : all
  return exact(policy,['channels','registration','preferred','maintenance','resetEnabled']) &&
    ['open','invite','closed'].includes(policy.registration) && policy.preferred !== 'guest' &&
    (['auto','market'].includes(policy.preferred) || methods.includes(policy.preferred)) &&
    typeof policy.maintenance === 'boolean' && typeof policy.resetEnabled === 'boolean' &&
    Array.isArray(policy.channels) && policy.channels.length === methods.length &&
    policy.channels.every(item => exact(item,['id','enabled','platforms']) && methods.includes(item.id) &&
      typeof item.enabled === 'boolean' && platforms(item.platforms)) &&
    new Set(policy.channels.map(item => item.id)).size === methods.length
}

function safeState(data) {
  if (!object(data) || !revision(data.revision) || !validPolicy(data.policy) ||
      typeof data.referralsEnabled !== 'boolean' || !object(data.availability) ||
      !Array.isArray(data.history)) throw Error('bad state')
  const { revision:number, policy, referralsEnabled } = data
  const availability = {}
  for (const id of [...policy.channels.map(c=>c.id),'reset']) {
    if (!platforms(data.availability[id])) throw Error('bad availability')
    availability[id] = data.availability[id]
  }
  const history = data.history.map(({revision:number,actor,createdAt}) => {
    if (!revision(number) || typeof actor !== 'string' || !/^[a-zA-Z0-9._-]{1,40}$/.test(actor) ||
        typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) throw Error('bad history')
    return {revision:number,actor,createdAt}
  })
  const marketPriorities = data.marketPriorities
  if (marketPriorities !== undefined) {
    if (!exact(marketPriorities,['global','mainland']) || !Object.values(marketPriorities).every(map =>
      exact(map,['android','ios','web']) && Object.values(map).every(list => Array.isArray(list) &&
        list.every(id => all.includes(id) && id !== 'guest') && new Set(list).size === list.length))) throw Error('bad market priorities')
  }
  if (data.passwordlessEmail !== undefined && typeof data.passwordlessEmail !== 'boolean') throw Error('bad email capability')
  return {revision:number,policy,referralsEnabled,availability,history,...(marketPriorities ? {marketPriorities} : {}),
    ...(data.passwordlessEmail === true ? {passwordlessEmail:true} : {})}
}

export function loginPolicyApi(staff, secret, send=fetch) {
  return async (req,token) => {
    const {method} = req
    check(['GET','POST'].includes(method),'未找到接口',404)
    const write = method === 'POST'
    const input = write ? await body(req) : null
    const rollback = write && object(input) && Object.hasOwn(input,'rollbackRevision')
    const save = write && input?.action === 'saveDraft'
    const discard = write && input?.action === 'discardDraft'
    const publish = write && !save && !discard
    // Read the actor after the entire body has arrived, then verify owner permission
    // in the same synchronous turn, before journaling and dispatching a mutation.
    const {username,role} = staff.session(token)
    const finish = staff.contentAccess(token, !write ? 'login_policy_view' :
      save ? 'login_draft_save' : discard ? 'login_draft_discard' :
      rollback ? 'login_policy_rollback' : 'login_policy_publish')
    let result, dispatched = false, draftVersion
    try {
      check(typeof secret === 'string' && /^[a-f0-9]{64}$/.test(secret),'尚未连接身份服务，请联系管理员完成配置。',503)
      const headers = {Authorization:'Bearer '+secret}
      let payload
      if (write) {
        const fields = ['expectedRevision']
        if (save || discard) fields.push('action')
        if (!discard) fields.push(rollback ? 'rollbackRevision' : 'policy')
        const versioned = input?.expectedDraftVersion !== undefined
        if (versioned) fields.push('expectedDraftVersion')
        check(exact(input,fields) && revision(input.expectedRevision) &&
          (versioned ? revision(input.expectedDraftVersion) : publish) && !(rollback && !publish) &&
          (discard || (rollback ? revision(input.rollbackRevision) : validPolicy(input.policy))),'请检查登录设置和版本。')
        const current = staff.loginDraft(token,input.expectedDraftVersion)
        draftVersion = current.draftVersion
        check(versioned || !current.draft,'已有共享草稿，请刷新后核对。',409)
        if (publish) {
          check(rollback || !current.draft || current.draft.baseRevision === input.expectedRevision,
            '草稿基于较早的线上版本，请核对并重新保存。',409)
          headers['Content-Type'] = 'application/json'
          payload = JSON.stringify({expectedRevision:input.expectedRevision,
            ...(rollback ? {rollbackRevision:input.rollbackRevision} : {policy:input.policy}),actor:username})
        }
      }
      dispatched = true
      const response = await send(endpoint,{method:publish ? 'POST' : 'GET',headers,body:payload,redirect:'error',signal:AbortSignal.timeout(12000)})
      if ([400,409,422].includes(response.status)) {
        const error = await response.json().catch(()=>null)
        const message = error?.error?.message
        const safe = typeof message === 'string' && message.length < 200 && /[\u4e00-\u9fff]/.test(message) && !message.includes(secret)
        throw new OperationError(safe ? message : response.status === 409 ? '版本已更新，请刷新后重新核对。' : '请核对登录设置。',response.status)
      }
      if (!response.ok) throw Error('identity unavailable')
      const text = await response.text()
      if (text.includes(secret)) throw Error('invalid response')
      result = safeState(JSON.parse(text).data)
      if (role === 'owner') {
        if (save || discard) {
          check(input.expectedRevision === result.revision,'线上设置已更新，请刷新后核对。',409)
          check(discard || input.policy.channels.length===result.policy.channels.length,'可用渠道已变化，请刷新后核对。',409)
          Object.assign(result,staff.loginDraft(token,draftVersion,save ?
            {baseRevision:result.revision,policy:input.policy} : null))
        } else {
          let saved = staff.loginDraft(token)
          // A later draft may have been saved while Identity was publishing.
          // Clear only the exact version being published. Rollback retains it.
          if (publish && !rollback && saved.draft && saved.draftVersion===draftVersion) {
            try { saved = staff.loginDraft(token,draftVersion,null) }
            catch (error) {
              if (error.status!==409) throw error
              saved = staff.loginDraft(token)
            }
          }
          Object.assign(result,saved)
        }
      }
    } catch (error) {
      const uncertain = dispatched && publish && !(error instanceof OperationError)
      finish(uncertain ? 'unknown' : 'failed')
      if (error instanceof OperationError) throw error
      throw new OperationError(uncertain ? '尚未确认发布结果，请先刷新核对版本。' : '暂时无法读取登录设置，请稍后刷新。',503)
    }
    finish('success')
    staff.session(token)
    return result
  }
}

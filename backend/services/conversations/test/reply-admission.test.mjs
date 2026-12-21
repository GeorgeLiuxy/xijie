import assert from 'node:assert/strict'
import {test} from 'node:test'
import {replyAdmission} from '../dist/reply-admission.js'

test('production requires both the exact reply route and production consent', t => {
 const previous=process.env.NODE_ENV
 t.after(()=>{if(previous===undefined)delete process.env.NODE_ENV;else process.env.NODE_ENV=previous})
 process.env.NODE_ENV='production'
 for(const route of ['storyBranchModelAvailable','gatherReplyModelAvailable','photoReplyModelAvailable']){
  const account={directChatModelAvailable:true,productionModelExecution:{allowed:true}}
  assert.equal(replyAdmission(account,route)?.code,'MODEL_EXECUTION_UNAVAILABLE')
  account[route]=false
  assert.equal(replyAdmission(account,route)?.status,409)
  account[route]=true
  assert.equal(replyAdmission(account,route),undefined)
  account.productionModelExecution.allowed=false
  assert.equal(replyAdmission(account,route)?.code,'AI_PERMISSION_REQUIRED')
 }
})

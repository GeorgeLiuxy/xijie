'use strict'
// This script runs in the release's backend/services/identity working directory.
const { createRequire } = require('node:module')
const { resolve } = require('node:path')
const { Client } = createRequire(resolve('package.json'))('pg')
const assert = require('node:assert/strict')
async function run() {
  const env = process.env
  assert.equal(env.OIDC_ISSUER,'https://auth-trial.reunion.chat/oidc')
  assert.equal(env.OIDC_CALLBACK_URL,'https://trial.reunion.chat/v1/auth/callback')
  assert.equal(env.OIDC_CLIENT_ID,'elynear-google-trial')
  assert.ok(env.XIJIE_GOOGLE_TRIAL_ALLOWED_EMAILS?.trim() && env.XIJIE_ACCOUNT_SECRET?.length === 64)
  const uri = new URL(env.DATABASE_URL)
  assert.deepEqual([uri.host,uri.username,uri.pathname],['127.0.0.1:35432','trial_identity','/google_trial_identity'])
  if (process.argv.includes('--guard')) return
  const channels = ['account','email','sms','password','google','apple','wechat','guest'].map(id => ({
    id, enabled:id==='google'||id==='guest', platforms:id==='google'?['android']:id==='guest'?['android','ios','web']:[],
  }))
  const policy = {channels,registration:'open',maintenance:false,preferred:'market',resetEnabled:false}
  const db = new Client({connectionString:uri.href})
  try {
    await db.connect()
    await db.query('BEGIN')
    assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name,'google_trial_identity')
    const head=(await db.query('SELECT revision FROM login_policy_head WHERE singleton FOR UPDATE')).rows[0]
    if (head.revision === null) {
      await db.query("INSERT INTO login_policy_versions (revision,policy,actor) VALUES (1,$1,'google-trial')",[policy])
      await db.query('UPDATE login_policy_head SET revision=1 WHERE singleton')
    } else {
      assert.ok((await db.query('SELECT policy=$2::jsonb AS same FROM login_policy_versions WHERE revision=$1',[head.revision,policy])).rows[0]?.same)
    }
    await db.query('COMMIT')
  } finally {
    await db.end()
  }
}
run().catch(()=>{ console.error('Isolated trial policy or environment mismatch'); process.exitCode=1 })

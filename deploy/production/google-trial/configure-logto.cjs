'use strict'
// Run inside the dedicated Logto container. All credentials enter through stdin.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { Client } = require(require.resolve('pg', { paths: ['/etc/logto/packages/core'] }))

const app = 'elynear-google-trial'
const connector = 'elynear-google'
const redirect = 'https://trial.reunion.chat/v1/auth/callback'
const googleRedirect = 'https://auth-trial.reunion.chat/callback/elynear-google'

async function configure() {
  const input = JSON.parse(fs.readFileSync(0, 'utf8'))
  const target = new URL(process.env.DB_URL)
  assert.equal(target.hostname, 'elynear-google-trial-logto-db')
  assert.equal(target.pathname, '/google_trial_logto')
  assert.equal(input.web.client_id, '450322357892-miqnhda48l1iq2g63s1kdf09gods1edr.apps.googleusercontent.com')
  assert.match(input.web.client_secret, /^[\x21-\x7e]{8,512}$/)
  assert.match(input.bffSecret, /^[a-f0-9]{64}$/)
  assert.match(input.internalSecret, /^[a-f0-9]{64}$/)
  const config = { clientId: input.web.client_id, clientSecret: input.web.client_secret }
  const factory = (await import('/etc/logto/packages/connectors/connector-google/lib/index.js')).default
  const adapter = await factory({ getConfig: async () => config })
  const authorization = new URL(await adapter.getAuthorizationUri({ state: 'offline-configuration-check', redirectUri: googleRedirect }))
  assert.equal(authorization.origin, 'https://accounts.google.com')
  assert.equal(authorization.searchParams.get('client_id'), config.clientId)
  assert.equal(authorization.searchParams.get('redirect_uri'), googleRedirect)

  const db = new Client({connectionString: target.href})
  await db.connect()
  try {
    await db.query('BEGIN')
    const logging = (await db.query(`SELECT current_setting('log_statement') AS statements,
        current_setting('log_min_duration_statement') AS duration, current_setting('log_min_duration_sample') AS sampled,
        current_setting('log_transaction_sample_rate') AS rate, current_setting('log_parameter_max_length_on_error') AS error_values`)).rows[0]
    assert.ok(logging.statements === 'none' && logging.duration === '-1' && logging.sampled === '-1'
      && Number(logging.rate) === 0 && logging.error_values === '0')
    assert.equal((await db.query('SELECT current_database() AS name')).rows[0].name, 'google_trial_logto')
    await db.query('SELECT pg_advisory_xact_lock(192608172)')
    const others = await db.query("SELECT 1 FROM connectors WHERE tenant_id='default' AND (id<>$1 OR connector_id<>'google-universal')", [connector])
    assert.equal(others.rowCount, 0, 'Unexpected connector in isolated tenant')
    await db.query(`INSERT INTO connectors(tenant_id,id,connector_id,config)
      VALUES('default',$1,'google-universal',$2) ON CONFLICT(id) DO UPDATE SET config=EXCLUDED.config
      WHERE connectors.tenant_id='default' AND connectors.connector_id='google-universal'
        AND NOT connectors.enable_token_storage AND NOT connectors.sync_profile`, [connector, config])
    const saved = await db.query("SELECT config=$2::jsonb AS valid FROM connectors WHERE tenant_id='default' AND id=$1 AND NOT enable_token_storage AND NOT sync_profile", [connector, config])
    assert.ok(saved.rows[0]?.valid)
    const experience = await db.query(`UPDATE sign_in_experiences SET sign_in='{"methods":[]}', sign_up='{"identifiers":[],"password":false,"verify":false}',
      social_sign_in_connector_targets='["google"]', forgot_password_methods='[]', sign_in_mode='SignInAndRegister',
      single_sign_on_enabled=false, passkey_sign_in='{}', branding='{}' WHERE tenant_id='default' AND id='default'`)
    assert.equal(experience.rowCount, 1)
    const metadata = {redirectUris:[redirect],postLogoutRedirectUris:[]}
    await db.query(`INSERT INTO applications(tenant_id,id,name,type,secret,oidc_client_metadata)
      VALUES('default',$1,'Elynear Google trial','Traditional',$2,$3) ON CONFLICT(id) DO NOTHING`, [app, input.internalSecret, metadata])
    const existing = await db.query("SELECT 1 FROM applications WHERE tenant_id='default' AND id=$1 AND type='Traditional' AND secret=$2 AND oidc_client_metadata=$3::jsonb", [app, input.internalSecret, metadata])
    assert.equal(existing.rowCount, 1)
    await db.query("INSERT INTO application_secrets(tenant_id,application_id,name,value) VALUES('default',$1,'trial',$2) ON CONFLICT DO NOTHING", [app, input.bffSecret])
    const secrets = await db.query("SELECT name='trial' AND value=$2 AND expires_at IS NULL AS valid FROM application_secrets WHERE tenant_id='default' AND application_id=$1", [app,input.bffSecret])
    assert.ok(secrets.rowCount === 1 && secrets.rows[0].valid)
    await db.query('COMMIT')
  } catch (error) {
    await db.query('ROLLBACK')
    throw error
  } finally {
    await db.end()
  }
}
configure().then(() => console.log('Isolated Google connector, confidential app and sole sign-in method verified.'))
  .catch(() => { console.error('Trial configuration rejected. No credential values were logged.'); process.exitCode = 1 })

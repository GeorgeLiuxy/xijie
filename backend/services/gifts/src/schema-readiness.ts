import type { Pool } from 'pg'

// Order history and erasure read native store evidence even when no purchase channel
// is enabled. Probe the actual relations, including a partially restored DB.
export async function requireGiftsSchema(pool: Pool) {
  try {
    await pool.query(`
      SELECT jobs.*, lots.reserved_units, entries.recaptured_units, awards.*, receipts.*, albums.*, reconciliation.*
      FROM gifts_jobs jobs, asset_lots lots, referral_reward_awards awards,
        ledger_entries entries, referral_reward_receipts receipts, album_reward_receipts albums,
        commerce_reconciliation_jobs reconciliation LIMIT 0
    `)
    await pool.query(`
      SELECT env.recovery_blocked, accounts.binding, accounts.archive_id, accounts.retention_request_id,
        accounts.retention_policy_version, accounts.retention_days, accounts.retention_started_at, intents.sku_id,
        purchases.order_id, purchases.status, commands.purchase_id,
        messages.message_id, actions.reviewer, scan.worker_at, cases.ticket, updates.version, updates.next_check_at
      FROM play_environment env, play_accounts accounts, play_intents intents,
        play_purchases purchases, play_commands commands, play_messages messages,
        play_actions actions, play_scan scan,play_support_cases cases,play_support_events updates LIMIT 0
    `)
    await pool.query(`
      SELECT env.mode, env.recovery_blocked, b.token, i.price_minor, p.order_id, p.signed_at,
        p.shortfall_units, p.revoked_at, p.review
      FROM app_store_environment env, app_store_bindings b, app_store_intents i, app_store_purchases p LIMIT 0
    `)
    const result = await pool.query(
      `SELECT 1 FROM gifts_schema_migrations WHERE name IN ('009_play_payments.sql','010_play_retention.sql','011_play_support.sql','014_app_store.sql')
        AND 2 = (SELECT count(*) FROM pg_trigger WHERE tgname='check_wallet_mode' AND tgenabled IN ('O','A')
          AND tgrelid IN ('app_store_environment'::regclass,'play_environment'::regclass))
        AND NOT EXISTS (SELECT 1 FROM play_environment g CROSS JOIN app_store_environment a
          WHERE (g.mode='live') IS DISTINCT FROM (a.mode='Production'))
        AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='app_store_purchases'::regclass
          AND tgname='app_store_paid_check' AND tgenabled IN ('O','A'))
        AND EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='play_accounts'::regclass
          AND tgname='play_retention_plan_immutable' AND tgenabled IN ('O','A'))`,
    )
    if (result.rowCount === 4) return
  } catch (error) {
    if (!['42P01', '42703'].includes((error as {code?: string}).code ?? '')) throw error
  }
  console.error('Incomplete Gifts schema. Check migrations through 014_app_store.sql and restore integrity before startup.')
  throw new Error('Incomplete Gifts schema')
}

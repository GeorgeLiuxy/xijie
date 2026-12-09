import type { Pool } from 'pg'

// Order history and erasure read Play evidence even when no purchase channel
// is enabled. Probe the actual relations, including a partially restored DB.
export async function requireGiftsSchema(pool: Pool) {
  try {
    await pool.query(`
      SELECT jobs.*, lots.reserved_units, awards.*, receipts.*, albums.*, reconciliation.*
      FROM gifts_jobs jobs, asset_lots lots, referral_reward_awards awards,
        referral_reward_receipts receipts, album_reward_receipts albums,
        commerce_reconciliation_jobs reconciliation LIMIT 0
    `)
    await pool.query(`
      SELECT env.recovery_blocked, accounts.binding, intents.sku_id,
        purchases.order_id, purchases.status, commands.purchase_id,
        messages.message_id, actions.reviewer, scan.worker_at
      FROM play_environment env, play_accounts accounts, play_intents intents,
        play_purchases purchases, play_commands commands, play_messages messages,
        play_actions actions, play_scan scan LIMIT 0
    `)
    const result = await pool.query(
      "SELECT 1 FROM gifts_schema_migrations WHERE name = '009_play_payments.sql'",
    )
    if (result.rowCount === 1) return
  } catch (error) {
    if (!['42P01', '42703'].includes((error as {code?: string}).code ?? '')) throw error
  }
  console.error('Incomplete Gifts schema. Check migrations through 009_play_payments.sql and restore integrity before startup.')
  throw new Error('Incomplete Gifts schema')
}

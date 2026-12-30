import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import pg from 'pg'
import { requireGiftsSchema } from '../dist/schema-readiness.js'

test('Gifts startup refuses 008, 009 and incomplete restores even when Play is off', async t => {
  const connectionString = process.env.XIJIE_TEST_DATABASE_URL
  assert(connectionString)
  const schema = 'gifts_startup_' + randomUUID().replaceAll('-', '')
  const pool = new pg.Pool({ connectionString, options: '-c search_path=' + schema })
  t.after(async () => {
    try { await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE') }
    finally { await pool.end() }
  })
  await pool.query('CREATE SCHEMA ' + schema)
  await pool.query('CREATE TABLE gifts_schema_migrations(name text PRIMARY KEY)')
  const directory = new URL('../db/', import.meta.url)
  for (const name of (await readdir(directory)).filter(n => /^00[1-8]_.+\.sql$/.test(n)).sort()) {
    await pool.query(await readFile(new URL(name, directory), 'utf8'))
  }
  await assert.rejects(requireGiftsSchema(pool), /Incomplete Gifts schema/)
  await pool.query(await readFile(new URL('009_play_payments.sql', directory), 'utf8'))
  await assert.rejects(requireGiftsSchema(pool), /Incomplete Gifts schema/)
  await pool.query("INSERT INTO gifts_schema_migrations VALUES ('009_play_payments.sql')")
  await assert.rejects(requireGiftsSchema(pool), /Incomplete Gifts schema/)
  await pool.query(await readFile(new URL('010_play_retention.sql', directory), 'utf8'))
  await assert.rejects(requireGiftsSchema(pool), /Incomplete Gifts schema/)
  await pool.query("INSERT INTO gifts_schema_migrations VALUES ('010_play_retention.sql')")
  await assert.rejects(requireGiftsSchema(pool), /Incomplete Gifts schema/)
  await pool.query(await readFile(new URL('011_play_support.sql', directory), 'utf8'))
  await assert.rejects(requireGiftsSchema(pool), /Incomplete Gifts schema/)
  await pool.query("INSERT INTO gifts_schema_migrations VALUES ('011_play_support.sql')")
  await assert.rejects(requireGiftsSchema(pool), /Incomplete Gifts schema/)
  await pool.query(await readFile(new URL('014_app_store.sql', directory), 'utf8'))
  await assert.rejects(requireGiftsSchema(pool), /Incomplete Gifts schema/)
  await pool.query("INSERT INTO gifts_schema_migrations VALUES ('014_app_store.sql')")
  await pool.query('ALTER TABLE app_store_purchases DISABLE TRIGGER app_store_paid_check')
  await assert.rejects(requireGiftsSchema(pool), /Incomplete Gifts schema/)
  await pool.query('ALTER TABLE app_store_purchases ENABLE TRIGGER app_store_paid_check')
  await requireGiftsSchema(pool)
  await pool.query('ALTER TABLE play_environment DISABLE TRIGGER check_wallet_mode')
  await assert.rejects(requireGiftsSchema(pool), /Incomplete Gifts schema/)
  await pool.query('ALTER TABLE play_environment ENABLE TRIGGER check_wallet_mode')
  await requireGiftsSchema(pool)
  await pool.query('ALTER TABLE play_accounts DISABLE TRIGGER play_retention_plan_immutable')
  await assert.rejects(requireGiftsSchema(pool), /Incomplete Gifts schema/)
  await pool.query('ALTER TABLE play_accounts ENABLE TRIGGER play_retention_plan_immutable')
  await requireGiftsSchema(pool)
  await pool.query('ALTER TABLE play_commands RENAME TO unavailable_commands')
  await assert.rejects(requireGiftsSchema(pool), /Incomplete Gifts schema/)
})

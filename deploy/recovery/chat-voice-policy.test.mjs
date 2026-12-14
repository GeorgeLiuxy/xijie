import assert from 'node:assert/strict'
import test from 'node:test'
import { capture, quarantine } from './policy.mjs'

const target = { domain: 'conversations', kind: 'target', runId: 'chat-voice-policy-test' }
const privateAudio = 'PRIVATE_AUDIO_BYTES'

function scenario({ legacy, skip, damage } = {}) {
  const voice = [
    { account_id: 'owner', id: 'live', audio: privateAudio, removed_at: null, recovery_blocked: false },
    { account_id: 'owner', id: 'gone', audio: null, removed_at: 'then', recovery_blocked: false },
    { account_id: 'owner', id: 'held', audio: privateAudio, removed_at: null, recovery_blocked: true },
  ]
  const rows = { generation_jobs: [], conversations: [], messages: [] }
  if (!legacy) rows.conversation_voice_messages = voice
  const runtime = {
    async query(_target, sql) {
      if (sql.includes('SELECT n.nspname AS schema,c.relname AS name,c.relkind AS kind'))
        return Object.keys(rows).map(name => ({ schema: 'public', name, kind: 'r' }))
      if (sql.includes('AS records'))
        return Object.entries(rows).map(([name, data]) => ({ name: 'public.' + name, records: data.map(row => JSON.stringify(row)) }))
      if (sql.includes('AS executable_jobs')) return [{ executable_jobs: '0' }]
      if (sql.includes('AS usable_voice_messages')) {
        assert.match(sql, /WHERE NOT recovery_blocked AND removed_at IS NULL/)
        return [{ usable_voice_messages: String(voice.filter(row => !row.removed_at && !row.recovery_blocked).length) }]
      }
      return []
    },
    async sql(_target, sql) {
      if (legacy) return assert.doesNotMatch(sql, /conversation_voice_messages/)
      assert.match(sql, /UPDATE public\.conversation_voice_messages SET recovery_blocked=true WHERE NOT recovery_blocked AND removed_at IS NULL/)
      assert.doesNotMatch(sql, /DELETE FROM public\.conversation_voice_messages/)
      if (!skip) voice[0].recovery_blocked = true
      if (damage) voice[0].audio = 'altered'
    },
  }
  return { runtime, voice }
}

test('recovery isolates voice bytes without changing provenance or reporting audio', async () => {
  const { runtime, voice } = scenario()
  const before = await capture(runtime, target)
  const proof = await quarantine(runtime, target)
  const after = await capture(runtime, target)
  assert.equal(proof.assertions.chatVoiceMessagesBlocked, true)
  assert.deepEqual(voice.map(row => row.recovery_blocked), [true, false, true])
  assert.deepEqual(before.core, after.core)
  assert.ok(!JSON.stringify({ before, after, proof }).includes(privateAudio))
  await assert.rejects(quarantine(scenario({ skip: true }).runtime, target), /assertions failed/)
  await assert.rejects(quarantine(scenario({ damage: true }).runtime, target), /preserved business content/)
  const older = await quarantine(scenario({ legacy: true }).runtime, target)
  assert.equal(older.assertions.chatVoiceMessagesBlocked, undefined)
})

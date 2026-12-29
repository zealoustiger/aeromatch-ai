/**
 * Run: node --experimental-strip-types --test src/lib/marketplaceSnapshot.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { countBy, summarizeOutreach, windowed } from './marketplaceSnapshot.ts'

const NOW = Date.parse('2026-12-29T12:00:00Z')
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString()
const thread = (id: string, hours: number) => ({ id, created_at: ago(hours), inquirer_id: 'pilot', owner_id: 'owner' })
const msg = (thread_id: string, sender_id: string, hours: number) => ({ thread_id, sender_id, created_at: ago(hours) })

test('windowed: buckets do not overlap between this week and last', () => {
  assert.deepEqual(windowed([ago(1), ago(48), ago(24 * 10), ago(24 * 40), null, 'junk'], NOW), {
    last24h: 1, last7d: 2, prior7d: 1, last30d: 3, allTime: 4,
  })
})

test('an opened thread with no message is not outreach', () => {
  const s = summarizeOutreach([thread('a', 5)], [], NOW)
  assert.equal(s.opened.allTime, 1)
  assert.equal(s.sent.allTime, 0)
  assert.equal(s.waiting, 0)
})

test('unanswered outreach is waiting; repeats from the same pilot are one', () => {
  const s = summarizeOutreach([thread('a', 72)], [msg('a', 'pilot', 72), msg('a', 'pilot', 71)], NOW)
  assert.equal(s.sent.allTime, 1)
  assert.equal(s.answered.allTime, 0)
  assert.equal(s.waiting, 1)
  assert.equal(s.oldestWaitingDays, 3)
  assert.equal(s.medianHoursToReply, null)
})

test('an owner reply makes it a success, whatever order rows arrive in', () => {
  const s = summarizeOutreach(
    [thread('a', 10), thread('b', 20)],
    [msg('a', 'owner', 6), msg('a', 'pilot', 10), msg('a', 'pilot', 5), msg('b', 'owner', 12), msg('b', 'pilot', 20)],
    NOW
  )
  assert.equal(s.answered.allTime, 2)
  assert.equal(s.backAndForth.allTime, 1)
  assert.equal(s.waiting, 0)
  assert.equal(s.medianHoursToReply, 6)
})

test('an owner message before the pilot wrote is not a reply', () => {
  const s = summarizeOutreach([thread('a', 10)], [msg('a', 'owner', 10), msg('a', 'pilot', 9)], NOW)
  assert.equal(s.answered.allTime, 0)
  assert.equal(s.waiting, 1)
})

test('countBy names missing values', () => {
  assert.deepEqual(countBy(['active', 'active', null]), { active: 2, unknown: 1 })
})

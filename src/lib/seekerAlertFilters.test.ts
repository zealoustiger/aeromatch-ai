/**
 * Run: node --experimental-strip-types --test src/lib/seekerAlertFilters.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { applySeekerAlertFilters, parseSeekerAlertExtras } from './seekerAlertFilters.ts'

function recorder() {
  const calls: unknown[][] = []
  const q: object = new Proxy({}, { get: (_t, m) => (...args: unknown[]) => (calls.push([m, ...args]), q) })
  return { q, calls }
}

test('rating, hours and share type narrow an alert the way the page does', () => {
  const { q, calls } = recorder()
  const extras = parseSeekerAlertExtras(new URLSearchParams('rating=ppl,ifr&min_hours=200&share_type=1/3'))
  applySeekerAlertFilters(q, { ...extras, make: 'Cessna,Piper' })
  assert.deepEqual(calls, [
    ['overlaps', 'preferred_makes', ['Cessna', 'Piper']],
    ['overlaps', 'ratings_held', ['ppl', 'ifr']],
    ['contains', 'preferred_share_types', ['1/3']],
    ['gte', 'total_hours', 200],
  ])
})

test('no filters, or a junk hours value, adds nothing', () => {
  const { q, calls } = recorder()
  applySeekerAlertFilters(q, parseSeekerAlertExtras(new URLSearchParams('min_hours=abc&rating=,')))
  assert.deepEqual(calls, [])
})

test('an airport replaces the state', () => {
  const { q, calls } = recorder()
  applySeekerAlertFilters(q, { state: 'CA', icaos: ['KPAO'] })
  assert.deepEqual(calls, [])
  applySeekerAlertFilters(q, { state: 'CA' })
  assert.deepEqual(calls, [['eq', 'state', 'CA']])
})

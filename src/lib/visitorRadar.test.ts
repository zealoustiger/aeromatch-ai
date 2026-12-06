import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendTrail, promoteReason, recap, summarizeDay, TRAIL_MAX } from './visitorRadar.ts'

const T0 = Date.UTC(2026, 11, 5, 18, 0)
const anon = (over = {}) => ({ createdAtMs: T0, pageviews: 1, campaign: null, userEmail: null, ...over })

test('an anonymous visitor who lands and leaves quickly stays quiet', () => {
  assert.equal(promoteReason(anon(), '$pageview', {}, T0), null)
  assert.equal(promoteReason(anon(), 'page_exit', { seconds: 20 }, T0 + 20_000), null)
  assert.equal(promoteReason(anon({ pageviews: 2 }), '$pageview', {}, T0 + 60_000), null)
})

test('a high-intent action earns a thread on the first page', () => {
  assert.equal(promoteReason(anon(), 'alert_subscribed', {}, T0 + 5_000), 'high intent')
  assert.equal(promoteReason(anon(), 'contact_initiated', {}, T0 + 5_000), 'high intent')
  // Browsing events are not intent on their own.
  assert.equal(promoteReason(anon(), 'listing_viewed', {}, T0 + 5_000), null)
  assert.equal(promoteReason(anon(), 'search_performed', {}, T0 + 5_000), null)
})

test('three pages or two minutes counts as engaged', () => {
  assert.equal(promoteReason(anon({ pageviews: 3 }), '$pageview', {}, T0 + 30_000), '3 pages')
  // One long read: the exit beacon reports the dwell.
  assert.equal(promoteReason(anon(), 'page_exit', { seconds: 130 }, T0 + 130_000), '2 minutes on site')
  // Or still active two minutes after arriving.
  assert.equal(promoteReason(anon({ pageviews: 2 }), '$pageview', {}, T0 + 121_000), '2 minutes on site')
})

test('signed-in users and campaign arrivals always get a thread', () => {
  assert.equal(promoteReason(anon({ userEmail: 'pilot@example.com' }), '$pageview', {}, T0), 'signed in')
  assert.equal(promoteReason(anon({ campaign: 'reddit/launch' }), '$pageview', {}, T0), 'campaign link')
})

test('the trail keeps only the most recent lines and survives bad stored data', () => {
  let trail: string[] = []
  for (let i = 0; i < TRAIL_MAX + 5; i++) trail = appendTrail(trail, `line ${i}`)
  assert.equal(trail.length, TRAIL_MAX)
  assert.equal(trail[0], 'line 5')
  assert.deepEqual(appendTrail(null, 'a'), ['a'])
  assert.deepEqual(appendTrail([1, 'x', {}], 'a'), ['x', 'a'])
  assert.equal(recap(['a', 'b']), 'a\nb')
})

test('the daily summary counts people, bots, bounces and why threads surfaced', () => {
  const row = (over = {}) => ({ session_id: Math.random().toString(36), is_bot: false, slack_thread_ts: null, first_path: '/', referrer_host: null, campaign: null, user_email: null, pageviews: 1, event_count: 2, promoted_reason: null, ...over })
  const text = summarizeDay([
    row(),
    row({ first_path: '/partnerships', referrer_host: 'reddit.com' }),
    row({ slack_thread_ts: '1.2', promoted_reason: 'high intent', pageviews: 4, user_email: 'a@example.com' }),
    row({ is_bot: true }),
    row({ session_id: 'wave:2026-12-05T18', is_bot: true }),
  ])
  assert.match(text, /3 people · 1 surfaced as threads · 2 left after one page · 1 signed in/)
  assert.match(text, /1 bot sessions/)
  assert.match(text, /high intent \(1\)/)
  assert.match(text, /reddit\.com \(1\)/)
})

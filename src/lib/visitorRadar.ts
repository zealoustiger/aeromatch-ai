/**
 * Visitor radar "quiet mode": which sessions deserve a Slack thread. Pure.
 *
 * Before this, every session opened a thread on arrival: about 1,300 Slack
 * messages a day, two-thirds of them bots and most of the rest one-page
 * bounces. Now a session is logged silently and is promoted to a thread only
 * once it does something worth a human's attention. Everything else is counted
 * in the daily summary (see /api/cron/visitor-digest).
 */

/** Actions that show intent on their own, even on a first page. */
export const INTENT_EVENTS = new Set([
  'contact_initiated',
  'alert_subscribed',
  'listing_submitted',
  'seeker_listing_submitted',
  'aircraft_listing_submitted',
  'saved_listing',
  'feedback_submitted',
  'facility_rated',
  'monetization_intent',
  'instant_alert_interest',
  'alert_shared',
])

export const ENGAGED_PAGES = 3
export const ENGAGED_SECONDS = 120
export const TRAIL_MAX = 25

export type RadarSession = {
  createdAtMs: number
  /** Pages viewed so far, including the current event if it is a pageview. */
  pageviews: number
  campaign: string | null
  userEmail: string | null
}

/** Why this session earns a thread now, or null to stay quiet. */
export function promoteReason(s: RadarSession, event: string, props: Record<string, unknown>, nowMs: number): string | null {
  if (s.userEmail) return 'signed in'
  if (INTENT_EVENTS.has(event)) return 'high intent'
  if (s.campaign) return 'campaign link'
  if (s.pageviews >= ENGAGED_PAGES) return `${ENGAGED_PAGES} pages`
  // Two minutes: either one long read (the exit beacon carries the dwell) or
  // activity that continues two minutes after the session began.
  const dwell = event === 'page_exit' ? Number(props.seconds) || 0 : 0
  if (dwell >= ENGAGED_SECONDS || nowMs - s.createdAtMs >= ENGAGED_SECONDS * 1000) return '2 minutes on site'
  return null
}

/** Add one line to the pre-thread trail, keeping the most recent TRAIL_MAX. */
export function appendTrail(trail: unknown, line: string): string[] {
  const prev = Array.isArray(trail) ? trail.filter((x): x is string => typeof x === 'string') : []
  return [...prev, line].slice(-TRAIL_MAX)
}

/** The recap posted as the thread's first reply when a session is promoted. */
export function recap(trail: string[]): string {
  return trail.length ? trail.join('\n') : '(no earlier activity recorded)'
}

/** One visitor_threads row, as the daily summary reads it. */
export type RadarRow = {
  session_id: string
  is_bot: boolean
  slack_thread_ts: string | null
  first_path: string | null
  referrer_host: string | null
  campaign: string | null
  user_email: string | null
  pageviews: number | null
  event_count: number | null
  promoted_reason: string | null
}

const top = (items: (string | null)[], n: number) => {
  const counts = new Map<string, number>()
  for (const i of items) if (i) counts.set(i, (counts.get(i) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, n)
}

/** The one-message daily summary: everyone the radar did not post about is counted here. */
export function summarizeDay(rows: RadarRow[]): string {
  const sessions = rows.filter((r) => !r.session_id.startsWith('wave:'))
  const bots = sessions.filter((r) => r.is_bot).length
  const people = sessions.filter((r) => !r.is_bot)
  const surfaced = people.filter((r) => r.slack_thread_ts && r.slack_thread_ts !== 'pending')
  const bounced = people.filter((r) => (r.pageviews ?? 0) <= 1 && !r.slack_thread_ts).length
  const signedIn = new Set(people.map((r) => r.user_email).filter(Boolean)).size
  const list = (pairs: [string, number][]) => pairs.map(([k, v]) => `${k} (${v})`).join(', ') || 'none'
  return [
    `📊 *Visitors, last 24 hours*`,
    `• ${people.length} people · ${surfaced.length} surfaced as threads · ${bounced} left after one page · ${signedIn} signed in`,
    `• ${bots} bot sessions (folded into the hourly wave lines)`,
    `• Why threads surfaced: ${list(top(surfaced.map((r) => r.promoted_reason), 5))}`,
    `• Top landing pages: ${list(top(people.map((r) => r.first_path), 5))}`,
    `• Came from: ${list(top(people.map((r) => r.campaign ?? r.referrer_host), 5))}`,
  ].join('\n')
}

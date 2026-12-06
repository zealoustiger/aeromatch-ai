import { NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase-admin'
import { summarizeDay, type RadarRow } from '@/lib/visitorRadar'

export const dynamic = 'force-dynamic'

/**
 * Daily visitor summary for the Slack radar channel. The radar itself only
 * posts sessions that earned a thread (lib/visitorRadar.ts); this one message
 * accounts for everyone else, so quiet does not mean invisible.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (secret && req.headers.get('authorization') !== `Bearer ${secret}`) return new Response('Unauthorized', { status: 401 })
  const token = process.env.SLACK_BOT_TOKEN
  const channel = process.env.SLACK_VISITOR_CHANNEL_ID
  if (!token || !channel) return Response.json({ ok: false, reason: 'Slack not configured' })

  const admin = createAdminClient()
  const since = new Date(Date.now() - 24 * 3600_000).toISOString()
  const rows: RadarRow[] = []
  // Page through: a busy bot day is well past the 1,000-row default.
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await admin
      .from('visitor_threads')
      .select('session_id, is_bot, slack_thread_ts, first_path, referrer_host, campaign, user_email, pageviews, event_count, promoted_reason')
      .gte('created_at', since)
      .order('created_at')
      .range(from, from + 999)
    if (error) return Response.json({ ok: false, error: error.message }, { status: 500 })
    rows.push(...((data ?? []) as RadarRow[]))
    if (!data || data.length < 1000) break
  }
  const text = summarizeDay(rows)
  // ?dry=1 returns the text without posting, for checking by hand.
  if (req.nextUrl.searchParams.get('dry') === '1') return Response.json({ ok: true, dry: true, text })
  const res = await fetch('https://slack.com/api/chat.postMessage', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ channel, text, unfurl_links: false }),
  })
  const out = (await res.json()) as { ok: boolean; error?: string }
  return Response.json({ ok: out.ok, error: out.error, sessions: rows.length })
}

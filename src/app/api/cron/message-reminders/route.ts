import { NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase-admin'
import { dueForReminder, notifyThreadRecipient, REMINDER_MAX_AGE_MS, type NotifyResult } from '@/lib/messageNotify'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/**
 * Daily safety net for messages nobody answered. A thread whose last message
 * has waited 48 hours gets one reminder email to the person who owes the reply,
 * and the batch is posted to Slack so the operator can step in. Each message is
 * reminded once (threads.reminded_at), so a repeat call sends nothing new.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (secret && req.headers.get('authorization') !== `Bearer ${secret}`) return new Response('Unauthorized', { status: 401 })

  const admin = createAdminClient()
  const now = Date.now()
  const { data, error } = await admin
    .from('threads')
    .select('id, last_message_at, last_message_sender_id, reminded_at')
    .not('last_message_at', 'is', null)
    .gte('last_message_at', new Date(now - REMINDER_MAX_AGE_MS).toISOString())
    .order('last_message_at')
  if (error) return Response.json({ ok: false, error: error.message }, { status: 500 })

  const due = (data ?? []).filter((t) => t.last_message_sender_id && dueForReminder(t, now))
  // ?dry=1 lists what would be reminded without emailing or posting.
  if (req.nextUrl.searchParams.get('dry') === '1') {
    return Response.json({ ok: true, dry: true, due: due.map((t) => ({ id: t.id, last_message_at: t.last_message_at })) })
  }

  const results: NotifyResult[] = []
  for (const t of due) {
    results.push(await notifyThreadRecipient(t.id, t.last_message_sender_id as string, { reminder: true }))
  }
  const reminded = results.filter((r) => r.sent)

  const token = process.env.SLACK_BOT_TOKEN
  const channel = process.env.SLACK_OPS_CHANNEL_ID || process.env.SLACK_VISITOR_CHANNEL_ID
  if (reminded.length > 0 && token && channel) {
    const lines = reminded.map((r) => `• <${r.url}|${r.title}> — ${r.from ?? 'a member'} is waiting on ${r.to}`)
    const text = `💬 *${reminded.length} message${reminded.length === 1 ? '' : 's'} unanswered for 2+ days* (owner reminded by email)\n${lines.join('\n')}`
    await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel, text, unfurl_links: false }),
    }).catch(() => undefined)
  }

  return Response.json({ ok: true, due: due.length, reminded: reminded.length, skipped: results.filter((r) => !r.sent).map((r) => r.reason) })
}

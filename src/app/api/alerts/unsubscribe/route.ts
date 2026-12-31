import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-admin'
import { SITE_URL } from '@/lib/seo'
import { parseAlertTokens } from '@/lib/alertTokenList'
import { isFromUnsubscribePage } from '@/lib/unsubscribeRequest'

export const dynamic = 'force-dynamic'

// Called only by POST. Service role,
// because anon can't UPDATE `alerts` (RLS). Fails soft — returns false rather
// than throwing. `token` is usually a single alert's token, but a combined
// digest email (see alert-digest cron) links here with a comma-separated
// list of every alert's token it covered, so one click unsubscribes all of
// them — not just the first — rather than leaving the others as a silent
// "dead end" the subscriber thinks they already opted out of.
async function applyUnsubscribe(token: string): Promise<boolean> {
  const tokens = parseAlertTokens(token)
  if (!tokens.length) return false
  try {
    const supabase = createAdminClient()
    // unsubscribed_at, paused_at, and bounced_at may independently be
    // un-migrated live — retry dropping whichever one the error names, up to
    // once each (order-independent), same graceful-fallback pattern as every
    // other alerts.* column. "Works from any prior state" includes paused/
    // bounced, so clear both alongside setting unsubscribed_at.
    let payload: Record<string, unknown> = {
      status: 'unsubscribed',
      unsubscribed_at: new Date().toISOString(),
      paused_at: null,
      bounced_at: null,
    }
    const optionalKeys = ['unsubscribed_at', 'paused_at', 'bounced_at']
    let { data, error } = await supabase.from('alerts').update(payload).in('unsubscribe_token', tokens).select('id')
    for (
      let i = 0;
      i < optionalKeys.length && error && optionalKeys.some((k) => k in payload && error!.message?.includes(k));
      i++
    ) {
      const dropKey = optionalKeys.find((k) => k in payload && error!.message?.includes(k))!
      payload = Object.fromEntries(Object.entries(payload).filter(([k]) => k !== dropKey))
      ;({ data, error } = await supabase.from('alerts').update(payload).in('unsubscribe_token', tokens).select('id'))
    }

    if (error) {
      console.error('[alerts/unsubscribe] update failed:', error.message)
      return false
    }
    return !!data && data.length > 0
  } catch (err) {
    console.error('[alerts/unsubscribe] error:', err)
    return false
  }
}

// The full token list is forwarded, so the status page's recovery box ("get
// fewer emails instead") can apply to every alert a combined send covered.
const statusUrl = (state: string, token?: string) =>
  `${SITE_URL}/alerts/status?state=${state}${token ? `&token=${encodeURIComponent(token)}` : ''}`

// Every alert email links here. Opening the link only shows a page with an
// Unsubscribe button, since email scanners open links too.
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token')?.trim()
  return NextResponse.redirect(token ? statusUrl('unsubscribe', token) : statusUrl('invalid'))
}

// Two callers: that page's button, which gets a page back, and a mail app's
// built-in unsubscribe (RFC 8058), which must get a plain response.
export async function POST(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token')?.trim()
  if (await isFromUnsubscribePage(req)) {
    const ok = !!token && (await applyUnsubscribe(token))
    return NextResponse.redirect(ok ? statusUrl('unsubscribed', token) : statusUrl('invalid'), 303)
  }
  if (!token) return new NextResponse(null, { status: 400 })
  await applyUnsubscribe(token)
  return new NextResponse(null, { status: 200 })
}

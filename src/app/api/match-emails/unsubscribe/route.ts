import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-admin'
import { SITE_URL } from '@/lib/seo'
import { isFromUnsubscribePage } from '@/lib/unsubscribeRequest'

export const dynamic = 'force-dynamic'

/** Turns match emails off for the address behind `token`, and shows them as
 *  paused on that address's posts so My Listings tells the truth. */
async function stopMatchEmails(token: string | null): Promise<boolean> {
  if (!token || !/^[0-9a-f-]{36}$/i.test(token)) return false
  const supabase = createAdminClient()
  const { data, error } = await supabase
    .from('match_email_prefs')
    .update({ opted_out_at: new Date().toISOString() })
    .eq('token', token)
    .select('email')
  if (error) console.error('[match-emails/unsubscribe] update failed:', error.message)
  const email = data?.[0]?.email as string | undefined
  if (!email) return false
  // ilike treats _ and % as wildcards, and both are legal in addresses.
  const exact = email.replace(/[\\%_]/g, '\\$&')
  await Promise.all(
    ['partnerships', 'partnership_seekers'].map((t) =>
      supabase.from(t).update({ match_alert_opt_out: true }).ilike('contact_email', exact)
    )
  )
  return true
}

/** Opening the link only shows a page with a button, since email scanners open links too. */
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token')?.trim()
  return NextResponse.redirect(
    `${SITE_URL}/alerts/status?state=${token ? `match-unsubscribe&token=${encodeURIComponent(token)}` : 'invalid'}`
  )
}

/** Called by that page's button, and by mail apps' built-in unsubscribe (RFC 8058). */
export async function POST(req: NextRequest) {
  const fromPage = await isFromUnsubscribePage(req)
  const ok = await stopMatchEmails(req.nextUrl.searchParams.get('token'))
  if (fromPage) return NextResponse.redirect(`${SITE_URL}/alerts/status?state=${ok ? 'match-off' : 'invalid'}`, 303)
  return new NextResponse(null, { status: ok ? 200 : 400 })
}

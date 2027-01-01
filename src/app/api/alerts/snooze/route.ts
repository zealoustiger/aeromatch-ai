import { NextRequest, NextResponse } from 'next/server'
import { SITE_URL } from '@/lib/seo'
import { snoozeAlertByToken } from '@/app/actions'

export const dynamic = 'force-dynamic'

// "Snooze 30 days" in the alert email footers, reusing `snoozeAlertByToken`
// (also behind `UnsubscribeRecover`'s "Snooze" button). `token` may be a single
// alert's `unsubscribe_token` or, from a combined digest, every covered alert's
// token comma-joined (see `parseAlertTokens`); every matching row is snoozed.
const statusUrl = (state: string, token?: string) =>
  `${SITE_URL}/alerts/status?state=${state}${token ? `&token=${encodeURIComponent(token)}` : ''}`

/** Opening the link only shows a page with a button, since email scanners open links too. */
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token')?.trim()
  return NextResponse.redirect(token ? statusUrl('confirm-snooze', token) : statusUrl('invalid'))
}

/** That page's button. */
export async function POST(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token')?.trim()
  const ok = !!token && !(await snoozeAlertByToken(token)).error
  return NextResponse.redirect(ok ? statusUrl('snoozed', token) : statusUrl('invalid'), 303)
}

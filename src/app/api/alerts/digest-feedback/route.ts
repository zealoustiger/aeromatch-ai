import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-admin'
import { SITE_URL } from '@/lib/seo'

export const dynamic = 'force-dynamic'

// "Was this digest useful?" vote from a digest email's footer link
// (`vote=up|down`), OR a per-sample "Not relevant?" vote on one listing in the
// digest (`listing=<id>&type=<aircraft|partnership|seeker>&title=<title>`) —
// see AlertDigestSample/notRelevantLink in email.ts. Service role because
// anon has no SELECT on `alerts` (it holds PII) and no INSERT on `feedback`
// beyond the public site widget's own policy shape. Mirrors
// /api/alerts/unsubscribe's structure: resolve by `unsubscribe_token`, record
// the vote, redirect to a friendly status page. Fails soft — a bad or
// already-used token lands on the same `invalid` state the other alert
// token routes use, never a raw error page. `listing`'s path is rebuilt
// server-side from `type` rather than trusting a client-supplied URL.
// Opening the link (GET) only shows a page with a button, since email scanners
// open links too; the button (POST) records the vote.
function readParams(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token')?.trim()
  const voteRaw = req.nextUrl.searchParams.get('vote')?.trim()
  const vote: 'up' | 'down' | null = voteRaw === 'up' || voteRaw === 'down' ? voteRaw : null
  const listingId = req.nextUrl.searchParams.get('listing')?.trim() || null
  const listingType = req.nextUrl.searchParams.get('type')?.trim()
  const listingTitle = req.nextUrl.searchParams.get('title')?.trim()
  return { token, vote, listingId, listingType, listingTitle }
}

/** Opening the link records nothing. */
export async function GET(req: NextRequest) {
  const { token, vote, listingId, listingType, listingTitle } = readParams(req)
  if (!token || (!vote && !listingId)) return NextResponse.redirect(`${SITE_URL}/alerts/status?state=invalid`)
  const qs = new URLSearchParams({ state: listingId ? 'confirm-not-relevant' : `confirm-vote-${vote}`, token })
  if (listingId) {
    qs.set('listing', listingId)
    qs.set('type', listingType ?? '')
    qs.set('title', listingTitle ?? '')
  }
  return NextResponse.redirect(`${SITE_URL}/alerts/status?${qs}`)
}

/** That page's button. */
export async function POST(req: NextRequest) {
  const { token, vote, listingId, listingType, listingTitle } = readParams(req)
  const dest = (state: string) =>
    NextResponse.redirect(
      `${SITE_URL}/alerts/status?state=${state}${token ? `&token=${encodeURIComponent(token)}` : ''}`,
      303
    )

  if (!token || (!vote && !listingId)) return dest('invalid')

  try {
    const admin = createAdminClient()
    const { data, error } = await admin
      .from('alerts')
      .select('email, source_path')
      .eq('unsubscribe_token', token)
      .maybeSingle()

    if (error || !data) return dest('invalid')

    if (listingId) {
      const listingPath =
        listingType === 'partnership'
          ? `/partnerships/${listingId}`
          : listingType === 'seeker'
            ? `/partnerships/seeking/${listingId}`
            : `/aircraft/listing/${listingId}`
      await admin.from('feedback').insert({
        type: 'digest_listing_vote',
        message: `Not relevant: ${listingTitle || 'this listing'}`,
        email: data.email,
        page_path: listingPath,
      })
      return dest('digest_listing_feedback')
    }

    await admin.from('feedback').insert({
      type: 'digest_vote',
      message: vote === 'up' ? '👍 Digest was useful' : '👎 Digest was not useful',
      email: data.email,
      page_path: data.source_path ?? '/alerts/digest',
    })
  } catch (err) {
    console.error('[alerts/digest-feedback] error:', err)
    return dest('invalid')
  }

  return dest(vote === 'up' ? 'digest_feedback_up' : 'digest_feedback_down')
}

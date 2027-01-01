import { NextRequest, NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-admin'
import { SITE_URL } from '@/lib/seo'

export const dynamic = 'force-dynamic'

// Accept for a "want this alert too?" suggestion in an email. Same shape as
// `/api/alerts/frequency`: opening the link (GET) only shows a page with a
// button, since email scanners open links too, and the button (POST) adds the
// alert. `token` is the
// sending alert's own `unsubscribe_token` (already proven safe to embed in digest emails);
// resolving the owner through it means no second opt-in email is needed —
// the address is already verified. `path` must be the exact source_path the
// email actually offered, so a tampered link can't subscribe someone to an
// arbitrary path. Three callers share this route today (same accept logic,
// different `source` tag for per-placement analytics — GOAL.md's "prove it
// converts"): the digest email's cross-sell suggestion (alertCrossSell.ts /
// buildAlertDigestEmail's `crossSell` option, default `source`), the
// watched-listing-unavailable email's "email me when similar ones list"
// upgrade (`buildListingUnavailableEmail`'s `crossSell` option, via the same
// `getDigestCrossSell` helper), and a digest sample card's one-tap "Watch
// this listing" link (`attachWatchLinks` in the alert-digest cron route,
// `path=/aircraft/listing/{id}`). `source` is allowlisted so the tag can't
// be spoofed to an arbitrary value.
const ALLOWED_SOURCES = new Set(['digest_cross_sell', 'watch_unavailable_email', 'digest_sample_watch'])

const invalid = (status = 307) => NextResponse.redirect(`${SITE_URL}/alerts/status?state=invalid`, status)

function readParams(req: NextRequest) {
  const get = (name: string) => req.nextUrl.searchParams.get(name)?.trim() ?? ''
  const rawSource = get('source')
  return {
    token: get('token'),
    path: get('path'),
    context: get('context'),
    source: ALLOWED_SOURCES.has(rawSource) ? rawSource : 'digest_cross_sell',
  }
}

/** Opening the link changes nothing. */
export async function GET(req: NextRequest) {
  const { token, path, context, source } = readParams(req)
  if (!token || !path) return invalid()
  const state = path.startsWith('/aircraft/listing/') ? 'confirm-watch' : 'confirm-alert'
  return NextResponse.redirect(`${SITE_URL}/alerts/status?${new URLSearchParams({ state, token, path, context, source })}`)
}

/** That page's button. */
export async function POST(req: NextRequest) {
  const { token, path, context, source } = readParams(req)
  if (!token || !path) return invalid(303)

  try {
    const admin = createAdminClient()
    const { data: owner } = await admin.from('alerts').select('email').eq('unsubscribe_token', token).maybeSingle()
    if (!owner?.email) return invalid(303)

    const payload: Record<string, unknown> = {
      email: owner.email,
      context: context || null,
      source_path: path,
      status: 'confirmed',
      confirmed_at: new Date().toISOString(),
      confirm_token: crypto.randomUUID(),
      unsubscribe_token: crypto.randomUUID(),
      source,
    }
    let { error } = await admin.from('alerts').insert(payload)
    if (error && error.code !== '23505' && error.message?.includes('source')) {
      delete payload.source
      ;({ error } = await admin.from('alerts').insert(payload))
    }
    // 23505 = unique_violation on (email, source_path) — already subscribed,
    // idempotent success (a re-click of the same email link).
    if (error && error.code !== '23505') {
      console.error('[alerts/digest-cross-sell] insert failed:', error.message)
      return invalid(303)
    }

    return NextResponse.redirect(
      `${SITE_URL}/alerts/status?state=cross_sell_added&context=${encodeURIComponent(context)}&token=${encodeURIComponent(token)}&source=${encodeURIComponent(source)}`,
      303
    )
  } catch (err) {
    console.error('[alerts/digest-cross-sell] error:', err)
    return invalid(303)
  }
}

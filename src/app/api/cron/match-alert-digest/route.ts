import { NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase-admin'
import { sendEmail, buildMatchAlertEmail, isEmailAllowed, type AlertDigestSample } from '@/lib/email'
import { SITE_URL } from '@/lib/seo'
import { resolveAirportCoords } from '@/lib/airports'
import { pickRealPhoto, getPlaceholderPhoto } from '@/lib/aircraftPhotos'
import { rehostSamplePhotos } from '@/lib/emailPhotoCache'
import { partnershipEmailTitle } from '@/lib/partnershipEmailTitle'
import { formatShareType } from '@/lib/utils'
import { isMemberPost } from '@/lib/memberPosts'
import { matchForEmail, type MatchVerdict } from '@/lib/matchEmail'
import { SendPacer } from '@/lib/alertSendPacing'
import { seekerBrowseHrefForPartnership, partnershipBrowseHrefForSeeker } from '@/lib/matchingQuery'
import type { Partnership, PartnershipSeeker } from '@/lib/types'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** Cards in one email. The rest are counted, with a link to browse. */
const MAX_CARDS = 5

type Admin = ReturnType<typeof createAdminClient>
type Side = 'pilot' | 'owner'
type Match = { seeker: PartnershipSeeker; partnership: Partnership; verdict: MatchVerdict }

/** The tables or columns this needs aren't in the database yet. */
const isMissing = (e: { code?: string } | null) => !!e && ['42703', '42P01', 'PGRST205', 'PGRST204'].includes(e.code ?? '')

const place = (r: { city: string | null; state: string | null; home_airport: string }) =>
  r.city && r.state ? `${r.city}, ${r.state}` : r.home_airport

function partnershipCard({ partnership: p, verdict }: Match): AlertDigestSample {
  const photo = pickRealPhoto(p.images)
  return {
    title: partnershipEmailTitle(p),
    photoUrl: photo ?? getPlaceholderPhoto(p.make),
    isPlaceholder: !photo,
    make: p.make,
    year: p.year,
    ttaf: null,
    shareType: p.share_type !== 'other' ? formatShareType(p.share_type) : null,
    location: place(p),
    price: p.buy_in_price,
    priceText: p.buy_in_price == null ? 'Contact for buy-in' : null,
    url: `${SITE_URL}/partnerships/${p.id}`,
    memberPost: isMemberPost(p),
    ...verdict.pilot,
  }
}

function pilotCard({ seeker: s, verdict }: Match): AlertDigestSample {
  return {
    title: s.title || 'Pilot looking for a partnership',
    photoUrl: null,
    isPlaceholder: false,
    year: null,
    ttaf: null,
    lookingFor: [s.total_hours != null ? `${s.total_hours} hours` : null, s.ratings_held?.join(', ')].filter(Boolean).join(' · ') || null,
    location: place(s),
    price: null,
    url: `${SITE_URL}/partnerships/seeking/${s.id}`,
    memberPost: true,
    ...verdict.owner,
  }
}

/** The address's opt-out token, or null when it has opted out. Throws when the
 *  setting can't be read: no email goes out without a working opt-out. */
async function optOutToken(supabase: Admin, email: string): Promise<string | null> {
  const made = await supabase.from('match_email_prefs').upsert({ email }, { onConflict: 'email', ignoreDuplicates: true })
  if (made.error) throw made.error
  const { data, error } = await supabase.from('match_email_prefs').select('token, opted_out_at').eq('email', email).single()
  if (error) throw error
  return data.opted_out_at ? null : data.token
}

async function run(supabase: Admin, startMs: number) {
  const [ps, ss, pairs, prefs] = await Promise.all([
    supabase.from('partnerships').select('*').eq('status', 'active'),
    supabase.from('partnership_seekers').select('*').eq('status', 'active').not('poster_id', 'is', null),
    supabase.from('match_email_pairs').select('side').limit(1),
    supabase.from('match_email_prefs').select('email').limit(1),
  ])
  for (const r of [ps, ss, pairs, prefs]) if (r.error) throw r.error
  const partnerships = (ps.data ?? []) as Partnership[]
  const seekers = (ss.data ?? []) as PartnershipSeeker[]
  // `select('*')` hides missing columns, so look for them: without the opt-out
  // column the switch on My Listings would do nothing.
  const sampleRow = partnerships[0] ?? seekers[0]
  if (sampleRow && !('match_alert_opt_out' in sampleRow)) throw { code: '42703' }

  const coords = await resolveAirportCoords(
    [...partnerships, ...seekers].flatMap((r) => [
      r.home_airport,
      ...(('additional_airports' in r ? r.additional_airports : null) ?? []),
    ]).filter(Boolean)
  )

  const matches: Match[] = []
  for (const seeker of seekers)
    for (const partnership of partnerships) {
      const verdict = matchForEmail(seeker, partnership, coords)
      if (verdict) matches.push({ seeker, partnership, verdict })
    }
  // Members' own posts first, then nearest.
  matches.sort(
    (a, b) => Number(isMemberPost(b.partnership)) - Number(isMemberPost(a.partnership)) || a.verdict.miles - b.verdict.miles
  )

  const pacer = new SendPacer(startMs)
  const counts = { matches: matches.length, sent: 0, held: 0, failed: 0 }

  async function emailPost(side: Side, post: Partnership | PartnershipSeeker, all: Match[]) {
    const to = post.contact_email?.trim().toLowerCase()
    if (!all.length || !to || post.match_alert_opt_out) return
    const [mine, other] = side === 'pilot' ? (['seeker_id', 'partnership_id'] as const) : (['partnership_id', 'seeker_id'] as const)
    const otherId = (m: Match) => (side === 'pilot' ? m.partnership.id : m.seeker.id)
    const told = await supabase.from('match_email_pairs').select('seeker_id, partnership_id').eq(mine, post.id).eq('side', side)
    if (told.error) throw told.error
    const toldIds = new Set(told.data.map((r) => r[other]))
    const fresh = all.filter((m) => !toldIds.has(otherId(m)))
    if (!fresh.length) return
    // Held matches aren't marked as sent, so they go out once sending opens.
    if (!isEmailAllowed(to, 'match-alert')) {
      counts.held++
      return
    }
    const token = await optOutToken(supabase, to)
    if (!token) return

    // Mark first: if two runs overlap, the second fails here and sends nothing.
    const rows = fresh.map((m) => ({ seeker_id: m.seeker.id, partnership_id: m.partnership.id, side }))
    const claim = await supabase.from('match_email_pairs').insert(rows)
    if (claim.error) {
      console.error('[match-alert-digest] could not record matches:', claim.error.message)
      counts.failed++
      return
    }
    let sent = false
    try {
      const cards = await rehostSamplePhotos(
        supabase,
        fresh.slice(0, MAX_CARDS).map(side === 'pilot' ? partnershipCard : pilotCard),
        getPlaceholderPhoto
      )
      const unsubscribeUrl = `${SITE_URL}/api/match-emails/unsubscribe?token=${token}`
      const isPilot = side === 'pilot'
      const built = buildMatchAlertEmail({
        side,
        postTitle: isPilot ? post.title || 'Looking for a partnership' : partnershipEmailTitle(post as Partnership),
        postUrl: `${SITE_URL}/partnerships/${isPilot ? 'seeking/' : ''}${post.id}`,
        matches: cards,
        total: fresh.length,
        browseUrl: `${SITE_URL}${isPilot ? partnershipBrowseHrefForSeeker(post as PartnershipSeeker) : seekerBrowseHrefForPartnership(post as Partnership)}`,
        unsubscribeUrl,
      })
      const gate = await pacer.send(() => sendEmail({ to, ...built, emailType: 'match-alert', unsubscribeUrl }))
      sent = gate.attempted && gate.value.sent
      if (gate.attempted && !sent) counts.failed++
    } finally {
      if (sent) {
        counts.sent++
        await supabase
          .from(side === 'pilot' ? 'partnership_seekers' : 'partnerships')
          .update({ match_alert_last_sent_at: new Date().toISOString() })
          .eq('id', post.id)
      } else {
        // Not delivered, so tomorrow's run should try again.
        await supabase
          .from('match_email_pairs')
          .delete()
          .eq(mine, post.id)
          .eq('side', side)
          .in(other, fresh.map(otherId))
      }
    }
  }

  for (const s of seekers) await emailPost('pilot', s, matches.filter((m) => m.seeker.id === s.id))
  // Imported listings have no member behind them to email.
  for (const p of partnerships.filter(isMemberPost))
    await emailPost('owner', p, matches.filter((m) => m.partnership.id === p.id))

  return { ...counts, deferred: pacer.deferredSends }
}

/**
 * Daily match emails, one side each: pilots looking for a share hear about
 * partnerships that may fit, owners hear about pilots who may fit. Each match is
 * emailed once per side. Held by the alert pause in `src/lib/email.ts`.
 */
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (secret) {
    if (req.headers.get('authorization') !== `Bearer ${secret}`) return new Response('Unauthorized', { status: 401 })
  } else {
    console.warn('[match-alert-digest] CRON_SECRET not set — route is unprotected (ok in dev)')
  }

  try {
    const result = await run(createAdminClient(), Date.now())
    console.log('[match-alert-digest]', JSON.stringify(result))
    return Response.json(result)
  } catch (err) {
    if (isMissing(err as { code?: string })) {
      console.warn('[match-alert-digest] match email tables missing — sending nothing')
      return Response.json({ skipped: 'migration-pending' })
    }
    console.error('[match-alert-digest] unexpected error:', err)
    return Response.json({ error: 'failed' }, { status: 500 })
  }
}

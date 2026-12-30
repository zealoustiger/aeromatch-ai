import type { Metadata } from 'next'
import { redirect } from 'next/navigation'
import Link from 'next/link'
import { Plane, Handshake, PlusCircle, ExternalLink, UserSearch, ChevronDown } from 'lucide-react'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import { formatPrice, formatShareType } from '@/lib/utils'
import type { AircraftForSale, Partnership, PartnershipSeeker } from '@/lib/types'
import DeactivateListingButton from '@/components/DeactivateListingButton'
import RelistListingButton from '@/components/RelistListingButton'
import MatchAlertOptOutToggle from '@/components/MatchAlertOptOutToggle'
import AircraftTrustBadge from '@/components/AircraftTrustBadge'
import TrustBadge from '@/components/TrustBadge'
import SeekerTrustBadge from '@/components/SeekerTrustBadge'
import MatchCountBadge from '@/components/MatchCountBadge'
import {
  countMatchingSeekersForPartnership,
  countMatchingPartnershipsForSeeker,
  seekerBrowseHrefForPartnership,
  partnershipBrowseHrefForSeeker,
} from '@/lib/matchingQuery'


export const metadata: Metadata = {
  title: 'My Listings — ClubHanger',
  description: 'View and manage your posted aircraft, partnership, and seeking listings.',
  robots: { index: false, follow: false },
}

function formatDate(iso: string | null | undefined): string {
  if (!iso) return ''
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

// Owners of `partnerships`/`partnership_seekers` get an automatic email (checked daily) when a
// genuinely new match appears on the other side (see `/api/cron/match-alert-digest`).
// `match_alert_last_sent_at` and `match_alert_opt_out` aren't guaranteed migrated on
// every environment yet — and may land in separate migrations — so this cascades
// through 3 tiers (both columns → `match_alert_last_sent_at` only → neither) rather
// than losing the whole row set on a single 42703 (same fail-soft convention as the
// partnership/aircraft detail pages).
async function selectActiveWithMatchAlertFallback<T>(
  supabase: Awaited<ReturnType<typeof createServerSupabaseClient>>,
  table: 'partnerships' | 'partnership_seekers',
  baseColumns: string,
  posterId: string
): Promise<T[]> {
  const query = (columns: string) =>
    supabase
      .from(table)
      .select(columns)
      .eq('poster_id', posterId)
      .in('status', ['active', 'pending'])
      .order('created_at', { ascending: false })

  const withBoth = await query(`${baseColumns}, match_alert_last_sent_at, match_alert_opt_out`)
  if (!withBoth.error) return (withBoth.data ?? []) as T[]

  const withLastSentOnly = await query(`${baseColumns}, match_alert_last_sent_at`)
  if (!withLastSentOnly.error) return (withLastSentOnly.data ?? []) as T[]

  const fallback = await query(baseColumns)
  return (fallback.data ?? []) as T[]
}

// Never fabricates a date — a missing/unmigrated column reads as the equally honest
// "none sent yet" (the cron genuinely no-ops when the column doesn't exist).
function MatchAlertDisclosure({
  lastSentAt,
  href,
  type,
  id,
  optedOut,
}: {
  lastSentAt: string | null | undefined
  href: string
  type: 'partnership' | 'seeker'
  id: string
  optedOut: boolean
}) {
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-slate-400">
      <Link href={href} className="hover:text-slate-600 hover:underline">
        We email you when new matches appear
      </Link>
      {' — '}
      {lastSentAt ? `last sent ${formatDate(lastSentAt)}` : 'none sent yet'}
      <MatchAlertOptOutToggle type={type} id={id} optedOut={optedOut} />
    </p>
  )
}

function StatusBadge({ status }: { status: string }) {
  const cfg =
    status === 'active'  ? { cls: 'bg-emerald-50 text-emerald-700 ring-emerald-200', label: 'Active' } :
    status === 'sold'    ? { cls: 'bg-slate-100 text-slate-500 ring-slate-200',     label: 'Sold' } :
    status === 'closed'  ? { cls: 'bg-slate-100 text-slate-500 ring-slate-200',     label: 'Closed' } :
                           { cls: 'bg-amber-50 text-amber-700 ring-amber-200',      label: 'Pending' }
  return (
    <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${cfg.cls}`}>
      {cfg.label}
    </span>
  )
}

export default async function MyListingsPage() {
  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) redirect('/auth?next=/listings')

  // Fetch aircraft posted by this user.
  // (columns beyond the display fields — description/registration/ttaf/smoh — feed the
  // completeness/trust chip below via the shared evaluateAircraftTrust())
  const { data: aircraftRows } = await supabase
    .from('aircraft_for_sale')
    .select('id, title, make, model, year, asking_price, price_text, status, created_at, first_seen_at, source, description, registration, ttaf, smoh')
    .eq('poster_id', user.id)
    .in('status', ['active', 'pending'])
    .order('created_at', { ascending: false })

  // Fetch partnerships posted by this user.
  // (extra columns feed the completeness/trust chip via evaluateTrust())
  const partnershipRows = await selectActiveWithMatchAlertFallback<Partnership>(
    supabase,
    'partnerships',
    'id, title, make, model, year, buy_in_price, share_type, status, created_at, posted_at, images, image_is_placeholder, registration, monthly_fixed, hourly_wet, description, source_url, poster_id',
    user.id
  )

  // Fetch seeking listings posted by this user.
  // (extra columns feed the completeness/trust chip via evaluateSeekerTrust())
  const seekerRows = await selectActiveWithMatchAlertFallback<PartnershipSeeker>(
    supabase,
    'partnership_seekers',
    'id, title, home_airport, status, created_at, preferred_makes, preferred_models, aircraft_category, max_buy_in, max_monthly, max_hourly, total_hours, ratings_held, poster_id',
    user.id
  )

  // Past (closed / sold) listings — separate queries so the active sections above stay unchanged.
  const { data: pastAircraftRows } = await supabase
    .from('aircraft_for_sale')
    .select('id, title, make, model, year, asking_price, price_text, status, created_at, first_seen_at, source')
    .eq('poster_id', user.id)
    .in('status', ['sold'])
    .order('created_at', { ascending: false })

  const { data: pastPartnershipRows } = await supabase
    .from('partnerships')
    .select('id, title, make, model, year, buy_in_price, share_type, status, created_at, posted_at')
    .eq('poster_id', user.id)
    .in('status', ['closed'])
    .order('created_at', { ascending: false })

  const { data: pastSeekerRows } = await supabase
    .from('partnership_seekers')
    .select('id, title, home_airport, status, created_at, preferred_makes')
    .eq('poster_id', user.id)
    .in('status', ['closed'])
    .order('created_at', { ascending: false })

  const aircraft: AircraftForSale[] = (aircraftRows ?? []) as AircraftForSale[]
  const partnerships: Partnership[] = partnershipRows
  const seekers: PartnershipSeeker[] = seekerRows

  const pastAircraft: AircraftForSale[] = (pastAircraftRows ?? []) as AircraftForSale[]
  const pastPartnerships: Partnership[] = (pastPartnershipRows ?? []) as Partnership[]
  const pastSeekers: PartnershipSeeker[] = (pastSeekerRows ?? []) as PartnershipSeeker[]

  // Owner-only match counts for active listings — same scoring already used on each
  // listing's own detail page (MatchCountNudge), surfaced here as a compact pill so an
  // owner can see it without opening every listing.
  const partnershipMatchCounts = await Promise.all(
    partnerships.map((p) => countMatchingSeekersForPartnership(p))
  )
  const seekerMatchCounts = await Promise.all(
    seekers.map((s) => countMatchingPartnershipsForSeeker(s))
  )

  const hasAny = aircraft.length > 0 || partnerships.length > 0 || seekers.length > 0
  const pastCount = pastAircraft.length + pastPartnerships.length + pastSeekers.length
  const totalMatches =
    partnershipMatchCounts.reduce((sum, n) => sum + n, 0) + seekerMatchCounts.reduce((sum, n) => sum + n, 0)

  return (
    <div className="ch-surface min-h-screen">
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6 lg:px-8">
        <div className="mb-8 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900">
              <Plane className="h-6 w-6 text-sky-600" />
              My Listings
            </h1>
            <p className="mt-1 text-slate-500">
              Aircraft, partnerships, and seeking listings you&apos;ve posted on ClubHanger.
            </p>
          </div>
          {totalMatches > 0 && (
            <Link
              href="/matches"
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-sm font-semibold text-sky-700 transition-colors hover:bg-sky-100"
            >
              View all your matches &rarr;
            </Link>
          )}
        </div>

        {!hasAny && (
          <div className="ch-panel flex flex-col items-center py-14 text-center">
            <PlusCircle className="mb-4 h-10 w-10 text-slate-300" />
            <p className="mb-1 font-semibold text-slate-700">No listings yet</p>
            <p className="mb-6 text-sm text-slate-500">
              Post an aircraft for sale, a co-ownership partnership, or a seeking listing to see it here.
            </p>
            <div className="flex flex-wrap justify-center gap-3">
              <Link
                href="/aircraft/new"
                className="inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-sky-700"
              >
                <Plane className="h-4 w-4" /> Sell an aircraft
              </Link>
              <Link
                href="/partnerships/new"
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-200 bg-sky-50 px-4 py-2 text-sm font-semibold text-sky-700 transition-colors hover:bg-sky-100"
              >
                <Handshake className="h-4 w-4" /> Post a partnership
              </Link>
              <Link
                href="/partnerships/seeking/new"
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50"
              >
                Seeking a partnership
              </Link>
            </div>
          </div>
        )}

        {aircraft.length > 0 && (
          <section className="mb-8">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
              <Plane className="h-4 w-4" /> Aircraft for sale ({aircraft.length})
            </h2>
            <ul className="space-y-3">
              {aircraft.map((p) => (
                <li key={p.id} className="ch-panel flex items-center justify-between gap-4 p-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge status={p.status} />
                      <span className="truncate text-sm font-semibold text-slate-800">{p.title}</span>
                    </div>
                    <p className="mt-1 text-sm text-slate-500">
                      {p.asking_price ? formatPrice(p.asking_price) : p.price_text ?? 'Contact for price'}
                      {' · '}
                      {formatDate(p.first_seen_at ?? p.created_at)}
                    </p>
                    <div className="mt-1.5">
                      <AircraftTrustBadge p={p} variant="compact" />
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <Link
                      href={`/aircraft/listing/${p.id}`}
                      className="inline-flex items-center gap-1 text-sm font-semibold text-sky-600 hover:text-sky-700"
                    >
                      View <ExternalLink className="h-3.5 w-3.5" />
                    </Link>
                    <Link
                      href={`/aircraft/listing/${p.id}/edit`}
                      className="text-xs font-medium text-slate-400 transition-colors hover:text-slate-600"
                    >
                      Edit
                    </Link>
                    <DeactivateListingButton
                      type="aircraft"
                      id={p.id}
                      label="Mark as sold"
                      confirmMessage="Mark as sold? Your listing will be removed from ClubHanger."
                    />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {partnerships.length > 0 && (
          <section className="mb-8">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
              <Handshake className="h-4 w-4" /> Partnerships ({partnerships.length})
            </h2>
            <ul className="space-y-3">
              {partnerships.map((p, i) => (
                <li key={p.id} className="ch-panel flex items-center justify-between gap-4 p-4">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusBadge status={p.status} />
                      <span className="truncate text-sm font-semibold text-slate-800">{p.title}</span>
                    </div>
                    <p className="mt-1 text-sm text-slate-500">
                      {p.buy_in_price ? `${formatPrice(p.buy_in_price)} buy-in` : 'Contact for cost'}
                      {' · '}
                      {formatShareType(p.share_type)}
                      {' · '}
                      {formatDate(p.posted_at ?? p.created_at)}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                      <TrustBadge p={p} variant="compact" />
                      <MatchCountBadge
                        count={partnershipMatchCounts[i]}
                        href={seekerBrowseHrefForPartnership(p)}
                      />
                    </div>
                    <MatchAlertDisclosure
                      lastSentAt={p.match_alert_last_sent_at}
                      href={seekerBrowseHrefForPartnership(p)}
                      type="partnership"
                      id={p.id}
                      optedOut={p.match_alert_opt_out === true}
                    />
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1.5">
                    <Link
                      href={`/partnerships/${p.id}`}
                      className="inline-flex items-center gap-1 text-sm font-semibold text-sky-600 hover:text-sky-700"
                    >
                      View <ExternalLink className="h-3.5 w-3.5" />
                    </Link>
                    <Link
                      href={`/partnerships/${p.id}/edit`}
                      className="text-xs font-medium text-slate-400 transition-colors hover:text-slate-600"
                    >
                      Edit
                    </Link>
                    <DeactivateListingButton
                      type="partnership"
                      id={p.id}
                      label="Close listing"
                      confirmMessage="Close this partnership listing? It will be removed from ClubHanger."
                    />
                  </div>
                </li>
              ))}
            </ul>
          </section>
        )}

        {seekers.length > 0 && (
          <section className="mb-8">
            <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
              <UserSearch className="h-4 w-4" /> Pilots seeking ({seekers.length})
            </h2>
            <ul className="space-y-3">
              {seekers.map((s, i) => {
                const makeLabel = s.preferred_makes?.length
                  ? s.preferred_makes.slice(0, 2).join(', ') + (s.preferred_makes.length > 2 ? '…' : '')
                  : null
                return (
                  <li key={s.id} className="ch-panel flex items-center justify-between gap-4 p-4">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <StatusBadge status={s.status} />
                        <span className="truncate text-sm font-semibold text-slate-800">
                          {s.title ?? `Pilot seeking partnership${s.home_airport ? ` near ${s.home_airport}` : ''}`}
                        </span>
                      </div>
                      <p className="mt-1 text-sm text-slate-500">
                        {s.home_airport ?? 'Any airport'}
                        {makeLabel ? ` · ${makeLabel}` : ''}
                        {' · '}
                        {formatDate(s.created_at)}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <SeekerTrustBadge s={s} variant="compact" />
                        <MatchCountBadge
                          count={seekerMatchCounts[i]}
                          href={partnershipBrowseHrefForSeeker(s)}
                        />
                      </div>
                      <MatchAlertDisclosure
                        lastSentAt={s.match_alert_last_sent_at}
                        href={partnershipBrowseHrefForSeeker(s)}
                        type="seeker"
                        id={s.id}
                        optedOut={s.match_alert_opt_out === true}
                      />
                    </div>
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <Link
                        href={`/partnerships/seeking/${s.id}`}
                        className="inline-flex items-center gap-1 text-sm font-semibold text-sky-600 hover:text-sky-700"
                      >
                        View <ExternalLink className="h-3.5 w-3.5" />
                      </Link>
                      <Link
                        href={`/partnerships/seeking/${s.id}/edit`}
                        className="text-xs font-medium text-slate-400 transition-colors hover:text-slate-600"
                      >
                        Edit
                      </Link>
                      <DeactivateListingButton
                        type="seeker"
                        id={s.id}
                        label="Deactivate"
                        confirmMessage="Deactivate this seeking listing? It will be removed from ClubHanger."
                      />
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>
        )}

        {hasAny && (
          <div className="flex flex-wrap gap-3 border-t border-slate-100 pt-6">
            <Link
              href="/aircraft/new"
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50"
            >
              <PlusCircle className="h-4 w-4 text-sky-600" /> Post another listing
            </Link>
          </div>
        )}

        {pastCount > 0 && (
          <details className="group mt-8">
            <summary className="flex cursor-pointer select-none items-center gap-2 text-sm font-semibold text-slate-400 hover:text-slate-600">
              <ChevronDown className="h-4 w-4 transition-transform group-open:rotate-180" />
              Past listings ({pastCount})
              <span className="font-normal text-slate-400">— sold &amp; closed</span>
            </summary>

            <div className="mt-4 space-y-8">

              {pastAircraft.length > 0 && (
                <section>
                  <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
                    <Plane className="h-4 w-4" /> Aircraft ({pastAircraft.length})
                  </h2>
                  <ul className="space-y-3">
                    {pastAircraft.map((p) => (
                      <li key={p.id} className="ch-panel flex items-center justify-between gap-4 p-4 opacity-80">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge status={p.status} />
                            <span className="truncate text-sm font-semibold text-slate-700">{p.title}</span>
                          </div>
                          <p className="mt-1 text-sm text-slate-400">
                            {p.asking_price ? formatPrice(p.asking_price) : p.price_text ?? 'Contact for price'}
                            {' · '}
                            {formatDate(p.first_seen_at ?? p.created_at)}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1.5">
                          <Link
                            href={`/aircraft/listing/${p.id}`}
                            className="inline-flex items-center gap-1 text-sm font-semibold text-sky-600 hover:text-sky-700"
                          >
                            View <ExternalLink className="h-3.5 w-3.5" />
                          </Link>
                          <RelistListingButton type="aircraft" id={p.id} />
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {pastPartnerships.length > 0 && (
                <section>
                  <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
                    <Handshake className="h-4 w-4" /> Partnerships ({pastPartnerships.length})
                  </h2>
                  <ul className="space-y-3">
                    {pastPartnerships.map((p) => (
                      <li key={p.id} className="ch-panel flex items-center justify-between gap-4 p-4 opacity-80">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <StatusBadge status={p.status} />
                            <span className="truncate text-sm font-semibold text-slate-700">{p.title}</span>
                          </div>
                          <p className="mt-1 text-sm text-slate-400">
                            {p.buy_in_price ? `${formatPrice(p.buy_in_price)} buy-in` : 'Contact for cost'}
                            {' · '}
                            {formatShareType(p.share_type)}
                            {' · '}
                            {formatDate(p.posted_at ?? p.created_at)}
                          </p>
                        </div>
                        <div className="flex shrink-0 flex-col items-end gap-1.5">
                          <Link
                            href={`/partnerships/${p.id}`}
                            className="inline-flex items-center gap-1 text-sm font-semibold text-sky-600 hover:text-sky-700"
                          >
                            View <ExternalLink className="h-3.5 w-3.5" />
                          </Link>
                          <RelistListingButton type="partnership" id={p.id} />
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              )}

              {pastSeekers.length > 0 && (
                <section>
                  <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
                    <UserSearch className="h-4 w-4" /> Pilots seeking ({pastSeekers.length})
                  </h2>
                  <ul className="space-y-3">
                    {pastSeekers.map((s) => {
                      const makeLabel = s.preferred_makes?.length
                        ? s.preferred_makes.slice(0, 2).join(', ') + (s.preferred_makes.length > 2 ? '…' : '')
                        : null
                      return (
                        <li key={s.id} className="ch-panel flex items-center justify-between gap-4 p-4 opacity-80">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <StatusBadge status={s.status} />
                              <span className="truncate text-sm font-semibold text-slate-700">
                                {s.title ?? `Pilot seeking partnership${s.home_airport ? ` near ${s.home_airport}` : ''}`}
                              </span>
                            </div>
                            <p className="mt-1 text-sm text-slate-400">
                              {s.home_airport ?? 'Any airport'}
                              {makeLabel ? ` · ${makeLabel}` : ''}
                              {' · '}
                              {formatDate(s.created_at)}
                            </p>
                          </div>
                          <div className="flex shrink-0 flex-col items-end gap-1.5">
                            <Link
                              href={`/partnerships/seeking/${s.id}`}
                              className="inline-flex items-center gap-1 text-sm font-semibold text-sky-600 hover:text-sky-700"
                            >
                              View <ExternalLink className="h-3.5 w-3.5" />
                            </Link>
                            <RelistListingButton type="seeker" id={s.id} />
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )}

            </div>
          </details>
        )}
      </div>
    </div>
  )
}

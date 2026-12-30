import type { Metadata } from 'next'
import type { ReactNode } from 'react'
import { notFound } from 'next/navigation'
import Link from 'next/link'
import {
  MapPin,
  ExternalLink,
  Gauge,
  Wrench,
  Calendar,
  Plane,
  Cpu,
  Radio,
  ShieldAlert,
  Clock,
  TrendingDown,
  TrendingUp,
  Sparkles,
  Scale,
  AlertTriangle,
  ArrowRight,
  Users,
  Search,
} from 'lucide-react'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import { getAircraftForSaleById, getSoldAircraftForSaleById, getFamilyAskingPrices, getFamilyComps } from '@/lib/aircraftForSale'
import { getPartnershipCrossSell } from '@/lib/partnershipsQuery'
import { getSeekerCrossSell } from '@/lib/seekersQuery'
import { computeEngineLife, type EngineLifeResult } from '@/lib/engineLife'
import { computeAirframeUsage, type AirframeUsageResult } from '@/lib/airframeUsage'
import { computeOverhaulTimeline, type OverhaulTimelineResult } from '@/lib/overhaulTimeline'
import { computeAnnualStatus, formatAnnualDueLabel, type AnnualStatusResult } from '@/lib/annualStatus'
import { computeDamageHistory, type DamageHistoryResult } from '@/lib/damageHistory'
import { computeDaysOnMarketContext, type DaysOnMarketContext } from '@/lib/daysOnMarket'
import { classifyAvionics, computeIfrSuitability, type AvionicsInfo, type IfrTier } from '@/lib/avionicsClassify'
import {
  clubHangerEstimate,
  clubHangerDealVerdict,
  type ClubHangerEstimate,
  type ClubHangerDealVerdict,
} from '@/lib/aircraftEstimate'
import { AircraftForSale, Partnership, PartnershipSeeker } from '@/lib/types'
import { formatPrice, formatPriceK } from '@/lib/utils'
import { SITE_URL, SITE_NAME, DEFAULT_OG_IMAGE, resolveMakeModelFamily } from '@/lib/seo'
import { gradeFromScore, gradeMeta } from '@/lib/listingQuality'
import { pickRealPhoto } from '@/lib/aircraftPhotos'
import { buildAircraftListingJsonLd } from '@/lib/aircraftJsonLd'
import Breadcrumbs, { type Crumb } from '@/components/Breadcrumbs'
import AdminListingViews from '@/components/AdminListingViews'
import PhotoGallery from '@/components/PhotoGallery'
import SaveListingButton from '@/components/SaveListingButton'
import ShareListingButton from '@/components/ShareListingButton'
import MobileStickyAlertBar from '@/components/MobileStickyAlertBar'
import SimilarAircraft from '@/components/SimilarAircraft'
import PartnershipRailCard from '@/components/PartnershipRailCard'
import SeekerRailCard from '@/components/SeekerRailCard'
import SavedListingNote from '@/components/SavedListingNote'
import AircraftTrustBadge from '@/components/AircraftTrustBadge'
import AircraftListingOwnerNudge from '@/components/AircraftListingOwnerNudge'
import AircraftContactButton from '@/components/AircraftContactButton'
import PhoneContactLink from '@/components/PhoneContactLink'
import ShareCostPanel from '@/components/ShareCostPanel'
import AlertSignup from '@/components/AlertSignup'
import RecentlyViewedTracker from '@/components/RecentlyViewedTracker'
import { getAlertCounts } from '@/lib/alertCounts'
import { getAlertMatchCount, countMatchingAircraftSubscribers } from '@/lib/alertMatchCounts'
import { getWatcherCount } from '@/lib/alertWatcherCounts'
import MonetizationIntent from '@/components/MonetizationIntent'
import PosterAttribution from '@/components/PosterAttribution'
import { getPublicProfile } from '@/lib/publicProfile'

const DAY_MS = 86_400_000

// ─── Deal Score — "How this stacks up" synthesis panel ───────────────────────
// Synthesizes the buyer-relevant signals already computed on this page
// (price positioning, days on market, price history, spec completeness) into
// one scannable card. No composite number — shows transparent reasons only.

type DealSignalKind = 'positive' | 'neutral' | 'negative'

interface DealSignalRow {
  kind: DealSignalKind
  label: string
  detail: string
}

function computeDealSignals(
  p: AircraftForSale,
  estimate: ClubHangerEstimate | null,
  dealVerdict: ClubHangerDealVerdict | null,
  domContext: DaysOnMarketContext | null,
  annualStatus: AnnualStatusResult | null,
  damage: DamageHistoryResult | null,
  engineLife: EngineLifeResult | null,
  avionicsInfo: AvionicsInfo | null,
): DealSignalRow[] {
  const rows: DealSignalRow[] = []
  const makeModel = [p.make, p.model].filter(Boolean).join(' ')
  // Proprietary, honest relative-recency phrasing built from our own first_seen_at across
  // the active family (compared only against listings STILL for sale — no sold data, so no
  // "how fast they sell" claim). Returns the generic fallback when the comp set is thin.
  const comparable = `comparable${makeModel ? ` ${makeModel}` : ''} listings still for sale`
  // Relative-recency detail for the days-on-market row. Renders at ANY absolute age (a
  // fresh listing can still be staler/fresher than its comps), but only attaches the
  // "seller-flexibility" inference — and the positive kind — when the listing is also
  // ABSOLUTELY stale (>=30 days), since the flexibility read comes from real age, not
  // merely out-aging an equally-fresh comp set. Returns null when the comp set is too
  // thin (honesty floor) so the caller keeps its plain absolute copy.
  const domDetail = (days: number): { detail: string; kind: DealSignalKind } | null => {
    if (!domContext) return null
    const stale = days >= 30
    if (domContext.relative === 'longer') {
      return {
        kind: stale ? 'positive' : 'neutral',
        detail: `Listed longer than ~${domContext.percentileLongerThan}% of the ${domContext.compCount} ${comparable}${stale ? ' — a seller-flexibility signal' : ''}`,
      }
    }
    if (domContext.relative === 'shorter') {
      return {
        kind: 'neutral',
        detail: `Listed more recently than ~${100 - domContext.percentileLongerThan}% of the ${domContext.compCount} ${comparable}`,
      }
    }
    return {
      kind: 'neutral',
      detail: `On the market about as long as the typical one of ${domContext.compCount} ${comparable}`,
    }
  }

  // 1. Price positioning — prefer deal verdict (year+hours controlled), fall back to estimate
  if (dealVerdict) {
    const absDelta = formatPrice(Math.abs(dealVerdict.deltaDollars))
    const dir = dealVerdict.deltaDollars < 0 ? 'below' : 'above'
    // TTAF (total airframe time) is the default hours signal; when a listing has no
    // TTAF, the verdict falls back to SMOH (hours since overhaul) — the copy names
    // whichever basis was actually used so the claim stays honest.
    const hoursLabel = dealVerdict.hoursSignal === 'smoh' ? 'similar-year, similar engine-time' : 'similar-year, similar-hours'
    if (dealVerdict.verdict === 'good') {
      rows.push({
        kind: 'positive',
        label: 'Good deal',
        detail: `${absDelta} (${dealVerdict.deltaPct}%) ${dir} the median of ${dealVerdict.compCount} ${hoursLabel}${makeModel ? ` ${makeModel}` : ''} listings`,
      })
    } else if (dealVerdict.verdict === 'fair') {
      rows.push({
        kind: 'neutral',
        label: 'Fair price',
        detail: `Near the going rate for ${hoursLabel}${makeModel ? ` ${makeModel}` : ''} listings (${dealVerdict.compCount} comps)`,
      })
    } else {
      rows.push({
        kind: 'negative',
        label: 'Priced high',
        detail: `${absDelta} (${dealVerdict.deltaPct}%) ${dir} the median of ${dealVerdict.compCount} ${hoursLabel}${makeModel ? ` ${makeModel}` : ''} listings`,
      })
    }
  } else if (estimate) {
    const absDelta = formatPrice(Math.abs(estimate.deltaDollars))
    const dir = estimate.deltaDollars < 0 ? 'below' : 'above'
    if (estimate.verdict === 'below') {
      rows.push({
        kind: 'positive',
        label: 'Below market',
        detail: `${absDelta} (${estimate.deltaPct}%) ${dir} the family-wide median of ${estimate.compCount}${makeModel ? ` ${makeModel}` : ''} listings (year & hours not controlled)`,
      })
    } else if (estimate.verdict === 'around') {
      rows.push({
        kind: 'neutral',
        label: 'Around market',
        detail: `Near the family-wide median asking price of ${estimate.compCount}${makeModel ? ` ${makeModel}` : ''} listings`,
      })
    } else {
      rows.push({
        kind: 'negative',
        label: 'Above market',
        detail: `${absDelta} (${estimate.deltaPct}%) ${dir} the family-wide median of ${estimate.compCount}${makeModel ? ` ${makeModel}` : ''} listings`,
      })
    }
  }

  // 2. Days on market — absolute label, with a proprietary relative-recency detail when
  // we have a comparable active comp set (else the plain per-bucket fallback copy).
  if (p.first_seen_at) {
    const days = Math.floor((Date.now() - new Date(p.first_seen_at).getTime()) / DAY_MS)
    let label: string
    let fallback: { detail: string; kind: DealSignalKind }
    if (days >= 90) {
      label = `Listed ${Math.floor(days / 30)} months ago`
      fallback = { kind: 'positive', detail: 'Long listing cycle — seller may have flexibility on price' }
    } else if (days >= 30) {
      const months = Math.floor(days / 30)
      label = `Listed ${months} month${months > 1 ? 's' : ''} ago`
      fallback = { kind: 'neutral', detail: 'On the market for a month or more — worth asking about negotiating room' }
    } else if (days <= 3) {
      label = days === 0 ? 'Listed today' : `Listed ${days} day${days === 1 ? '' : 's'} ago`
      fallback = { kind: 'neutral', detail: 'Fresh to market — early in the listing cycle' }
    } else {
      label = `Listed ${days} days ago`
      fallback = { kind: 'neutral', detail: 'Relatively recently listed' }
    }
    const { detail, kind } = domDetail(days) ?? fallback
    rows.push({ kind, label, detail })
  }

  // 3. Price history — only when a real recorded change exists
  if (p.previous_price != null && p.asking_price != null && p.previous_price !== p.asking_price) {
    const delta = p.asking_price - p.previous_price
    const pct = Math.abs(Math.round((delta / p.previous_price) * 100))
    if (delta < 0) {
      rows.push({
        kind: 'positive',
        label: `Price reduced ${formatPrice(Math.abs(delta))}`,
        detail: `Down ${pct}% from the original ${formatPrice(p.previous_price)} — a seller motivation signal`,
      })
    } else {
      rows.push({
        kind: 'negative',
        label: `Price increased ${formatPrice(delta)}`,
        detail: `Up ${pct}% from ${formatPrice(p.previous_price)}`,
      })
    }
  }

  // 4. Annual-inspection status — reuse the honesty-gated read already computed for the
  //    AnnualStatusPanel; condensed into one tally row so the headline verdict reflects
  //    near-term inspection cost. Self-suppresses upstream (annualStatus is null) when
  //    annual_due is missing/unparseable/outside the plausible annual window — never a
  //    fabricated status, and month-granular (no fabricated day count).
  if (annualStatus) {
    if (annualStatus.state === 'current') {
      rows.push({
        kind: 'positive',
        label: 'Annual current',
        detail: `The listing states the next annual is due ${annualStatus.dueLabel} — about ${annualStatus.monthsFromNow} months of inspection time remaining`,
      })
    } else if (annualStatus.state === 'soon') {
      rows.push({
        kind: 'neutral',
        label: 'Annual due soon',
        detail: `The listing states the next annual is due ${annualStatus.dueLabel} — budget for a fresh annual soon after purchase, or ask whether it has already been done`,
      })
    } else {
      rows.push({
        kind: 'negative',
        label: 'Annual may be overdue',
        detail: `The listing states the annual was due ${annualStatus.dueLabel} — confirm the aircraft has a current annual before you commit`,
      })
    }
  }

  // 5. Damage history — reuse the honesty-gated read already computed for the
  //    DamageHistoryPanel. Self-suppresses upstream (damage is null) when the flag was
  //    never extracted — we never infer "no damage" from an absent flag. Framed as the
  //    listing's claim, not a verified logbook fact, and quantifies nothing.
  if (damage) {
    if (damage.state === 'clean') {
      rows.push({
        kind: 'positive',
        label: 'No damage reported',
        detail: `The listing reports no prior damage — the seller's description, not the logbooks, so confirm it at a pre-buy`,
      })
    } else {
      rows.push({
        kind: 'negative',
        label: 'Prior damage reported',
        detail: `The listing reports prior damage — ask for the repair records and focus the pre-buy on the repaired area`,
      })
    }
  }

  // 6. Engine life vs TBO — reuse the honesty-gated read already computed for the
  //    EngineLifePanel; condense its SMOH-vs-TBO position into one tally row so the
  //    headline verdict reflects how much engine life remains before an overhaul.
  //    Self-suppresses upstream (engineLife is null) when smoh or engine_type is missing,
  //    or the engine can't be matched to a known TBO family — never a fabricated TBO. The
  //    bands mirror the EngineLifePanel progress-bar thresholds (>40% green, >15% amber,
  //    else concern) so this chip and the bar a buyer sees right below it always agree.
  if (engineLife) {
    const tboHrs = engineLife.tboHours.toLocaleString()
    if (engineLife.beyondTbo) {
      rows.push({
        kind: 'negative',
        label: 'Engine past TBO',
        detail: `${Math.abs(engineLife.remainingHours).toLocaleString()} hrs beyond the ${tboHrs}-hr recommended TBO for the ${engineLife.family} — budget for an overhaul (~${formatPrice(engineLife.overhaulCostUsd)}) or ask about its inspection status`,
      })
    } else {
      const pct = Math.round((engineLife.remainingHours / engineLife.tboHours) * 100)
      const remHrs = engineLife.remainingHours.toLocaleString()
      if (pct > 40) {
        rows.push({
          kind: 'positive',
          label: 'Engine has life left',
          detail: `${remHrs} hrs to TBO (${pct}% of the ${tboHrs}-hr ${engineLife.family} interval remaining) — an overhaul is well down the road`,
        })
      } else if (pct > 15) {
        rows.push({
          kind: 'neutral',
          label: 'Mid-time engine',
          detail: `${remHrs} hrs to TBO (${pct}% remaining) — a healthy mid-life engine; factor the ~${formatPrice(engineLife.reservePerYear)}/yr overhaul reserve into your budget`,
        })
      } else {
        rows.push({
          kind: 'negative',
          label: 'Approaching TBO',
          detail: `Only ${remHrs} hrs to TBO (${pct}% remaining) — an overhaul (~${formatPrice(engineLife.overhaulCostUsd)}) is on the horizon; ask about engine condition and factor it into your offer`,
        })
      }
    }
  }

  // 7. Avionics IFR suitability — a positive signal for full/capable IFR setups.
  //    Only fires for the top two tiers (glass, WAAS, autopilot combinations) so
  //    the row is genuinely positive — not a neutral noise item. Self-suppresses
  //    entirely when avionics is absent or no IFR-meaningful caps were detected.
  if (avionicsInfo) {
    const ifr = computeIfrSuitability(avionicsInfo.caps)
    if (ifr && (ifr.tier === 'full' || ifr.tier === 'capable')) {
      rows.push({
        kind: 'positive',
        label: ifr.headline,
        detail: ifr.sub,
      })
    }
  }

  // 8. Spec completeness — key buyer-evaluation fields (always last)
  const keyPresent = [
    p.year != null,
    p.ttaf != null,
    p.smoh != null,
    !!p.engine_type,
    !!p.registration?.trim(),
  ].filter(Boolean).length
  const keyTotal = 5
  if (keyPresent === keyTotal) {
    rows.push({
      kind: 'positive',
      label: 'Well documented',
      detail: `All ${keyTotal} key fields (year, total time, engine hours, engine type, registration) are provided`,
    })
  } else if (keyPresent >= 3) {
    rows.push({
      kind: 'neutral',
      label: `${keyPresent}/${keyTotal} key specs`,
      detail: 'Most key specs are provided; verify any missing details with the seller',
    })
  } else {
    rows.push({
      kind: 'negative',
      label: `${keyPresent}/${keyTotal} key specs`,
      detail: 'Key information is missing — ask the seller about hours, engine time, and registration',
    })
  }

  return rows
}

// Human-friendly labels for known aggregation sources (mirrors AircraftSaleCard).
const SOURCE_LABELS: Record<string, string> = {
  barnstormers: 'Barnstormers',
  hangar67: 'Hangar67',
  aircraftforsale: 'AircraftForSale',
  globalplanesearch: 'GlobalPlaneSearch',
  'trade-a-plane': 'Trade-A-Plane',
  controller: 'Controller',
  user: 'Listed here',
}
const sourceLabel = (s: string) => SOURCE_LABELS[s] ?? s

// "Year Make Model" label, falling back to the listing title.
function aircraftLabel(p: AircraftForSale): string {
  const parts = [p.year, p.make, p.model].filter(Boolean)
  return parts.length ? parts.join(' ') : p.title
}

// Redfin-style days-on-market from first_seen_at; null when unknown.
function listedAgo(firstSeenAt: string | null): string | null {
  if (!firstSeenAt) return null
  const then = new Date(firstSeenAt).getTime()
  if (Number.isNaN(then)) return null
  const days = Math.floor((Date.now() - then) / DAY_MS)
  if (days <= 0) return 'Listed today'
  if (days === 1) return 'Listed 1 day ago'
  if (days < 7) return `Listed ${days} days ago`
  if (days < 14) return 'Listed 1 week ago'
  if (days < 30) return `Listed ${Math.floor(days / 7)} weeks ago`
  if (days < 60) return 'Listed 1 month ago'
  if (days < 365) return `Listed ${Math.floor(days / 30)} months ago`
  const years = Math.floor(days / 365)
  return years === 1 ? 'Listed 1 year ago' : `Listed ${years} years ago`
}

function priceDrop(p: AircraftForSale): number | null {
  if (p.previous_price != null && p.asking_price != null && p.asking_price < p.previous_price) {
    return p.previous_price - p.asking_price
  }
  return null
}

// Readable absolute date ("Apr 12, 2026"); null when unparseable/missing.
function formatDate(iso: string | null): string | null {
  if (!iso) return null
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return null
  return t.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
}

const money = (n: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(
    Math.round(n)
  )

// ─── Sold-listing landing page ───────────────────────────────────────────────
// Rendered (HTTP 200, but noindex via generateMetadata) when a listing's row
// exists but is no longer active — typically a scraped plane that sold. The URL
// was indexed by Google while the plane was for sale, so a bare 404 wastes the
// inbound click. Instead we acknowledge the sale and pivot the visitor to live
// inventory: the same `SimilarAircraft` rail the active page uses, plus a link
// to the make+model family page. Keeps the buyer on-site instead of bouncing.
async function SoldListingPage({ p }: { p: AircraftForSale }) {
  const label = aircraftLabel(p)
  const family = resolveMakeModelFamily(p.make, p.model)
  const soldDate = formatDate(p.removed_at) ?? formatDate(p.last_seen_at)

  const crumbs: Crumb[] = [
    { label: 'Home', href: '/' },
    { label: 'Planes for Sale', href: '/aircraft' },
    ...(family
      ? [{ label: `${family.make} ${family.model}`, href: `/aircraft/${family.makeSlug}/${family.modelSlug}` }]
      : []),
    { label: `${label} (sold)` },
  ]

  return (
    <div className="ch-surface min-h-screen">
      <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <Breadcrumbs items={crumbs} />

        <div className="mt-6 rounded-2xl border border-amber-200 bg-amber-50/60 p-6 sm:p-8">
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-6 w-6 shrink-0 text-amber-600" />
            <div className="min-w-0">
              <h1 className="text-xl font-bold text-slate-900 sm:text-2xl">
                This {label} is no longer for sale
              </h1>
              <p className="mt-1.5 text-sm leading-relaxed text-slate-600">
                The listing has been removed{soldDate ? ` (last seen ${soldDate})` : ''} — it likely sold.
                {family
                  ? ` Browse other ${family.make} ${family.model} aircraft for sale below, or see the full selection.`
                  : ' Browse similar aircraft for sale below.'}
              </p>
              <div className="mt-4 flex flex-wrap gap-2">
                {family && (
                  <Link
                    href={`/aircraft/${family.makeSlug}/${family.modelSlug}`}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-sky-700"
                  >
                    See {family.make} {family.model} for sale <ArrowRight className="h-4 w-4" />
                  </Link>
                )}
                <Link
                  href="/aircraft"
                  className="inline-flex items-center gap-1.5 rounded-lg bg-white px-4 py-2 text-sm font-semibold text-slate-700 ring-1 ring-slate-200 transition-colors hover:bg-slate-50"
                >
                  Browse all planes for sale
                </Link>
              </div>
            </div>
          </div>

          {/* Alert capture — the single highest-intent alert moment on the
              site: a buyer wanted this exact plane and it's gone. Family-
              scoped when the make/model resolves to a curated page; falls
              back to a generic/bare-/aircraft alert otherwise (honesty gate —
              never a listing-id-scoped alert that can't match anything). */}
          <AlertSignup
            context={family ? `${family.make} ${family.model}` : undefined}
            source="sold_listing"
            sourcePath={
              family
                ? `/aircraft?${new URLSearchParams({ make: family.make, model: family.model }).toString()}`
                : '/aircraft'
            }
            noun="aircraft"
            className="mt-6"
          />
        </div>

        {/* Same "more like this" rail the active page uses — real, live listings
            only (self-excludes this sold one). Fails soft to nothing. */}
        <div className="mt-10">
          <SimilarAircraft current={p} />
        </div>
      </div>
    </div>
  )
}

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>
}): Promise<Metadata> {
  const { id } = await params
  const active = await getAircraftForSaleById(id)
  if (!active) {
    // Sold/removed listing → a real "sold" landing page, marked noindex so Google
    // de-indexes the URL over time (it was indexed while the plane was for sale).
    const sold = await getSoldAircraftForSaleById(id)
    if (sold) {
      const label = aircraftLabel(sold)
      return {
        title: { absolute: `${label} — sold | ${SITE_NAME}` },
        description: `This ${label} is no longer listed for sale. Browse similar aircraft for sale on ClubHanger.`,
        robots: { index: false, follow: true },
        alternates: { canonical: `${SITE_URL}/aircraft/listing/${sold.id}` },
      }
    }
    return { title: 'Listing not found' }
  }
  const p = active

  const label = aircraftLabel(p)
  const priceBit = p.asking_price ? ` — ${formatPrice(p.asking_price)}` : ''
  const title = `${label} for sale${priceBit} | ${SITE_NAME}`
  const description =
    p.description?.slice(0, 155) ??
    `${label} for sale${p.location ? ` in ${p.location}` : ''}${
      p.asking_price ? ` — asking ${formatPrice(p.asking_price)}` : ''
    }. Full specs, photos, and source listing on ClubHanger.`

  const url = `${SITE_URL}/aircraft/listing/${p.id}`
  // Real harvested photo when present; else the site default so a shared link
  // always unfurls into something real, never a broken/empty image.
  const realPhoto = pickRealPhoto(p.images)
  const ogImage = realPhoto ?? DEFAULT_OG_IMAGE

  return {
    title: { absolute: title },
    description,
    alternates: { canonical: url },
    openGraph: {
      title,
      description,
      url,
      type: 'website',
      siteName: SITE_NAME,
      images: [{ url: ogImage, alt: label }],
    },
    twitter: { card: 'summary_large_image', title, description, images: [ogImage] },
  }
}

export default async function AircraftListingDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams?: Promise<Record<string, string | undefined>>
}) {
  const { id } = await params
  const sp = searchParams ? await searchParams : {}
  const justPosted = sp.posted === '1'
  const justUpdated = sp.updated === '1'
  const p = await getAircraftForSaleById(id)
  if (!p) {
    // Not active. If the row exists but sold/removed, render a sold landing page
    // (200 + noindex via generateMetadata) that keeps the visitor on-site with
    // similar live inventory — instead of a dead 404 on a Google-indexed URL.
    const sold = await getSoldAircraftForSaleById(id)
    if (sold) return <SoldListingPage p={sold} />
    notFound()
  }

  // Same context string the AlertSignup box below submits with — fetch its real
  // confirmed-subscriber count once, up front, for the social-proof line.
  const alertContext = p.make ? [p.make, p.model].filter(Boolean).join(' ') : undefined
  const alertCounts = alertContext ? await getAlertCounts([alertContext]) : new Map<string, number>()
  const alertSourcePath = p.make
    ? `/aircraft?${new URLSearchParams({ make: p.make, ...(p.model ? { model: p.model } : {}) }).toString()}`
    : '/aircraft'
  const alertCount = alertContext ? alertCounts.get(alertContext) : undefined
  // Live "what will this alert actually match" count — same helper that powers
  // /alerts/manage's live-match line — distinct from alertCount above (subscribers,
  // not inventory). null (unrecognized source_path shape) renders no line.
  const matchResult = await getAlertMatchCount(alertSourcePath)
  const matchCount = matchResult?.count

  // Post-success-only: how many confirmed alert subscribers this brand-new
  // listing would notify in their next digest — only relevant on the one page
  // load right after publishing, so never computed otherwise.
  const matchingSubscriberCount = justPosted
    ? await countMatchingAircraftSubscribers({
        id: p.id,
        make: p.make,
        model: p.model,
        state: p.state,
        asking_price: p.asking_price,
        year: p.year,
        ttaf: p.ttaf,
        smoh: p.smoh,
        title: p.title,
        description: p.description,
        quality_score: p.quality_score,
        avionics: p.avionics,
      })
    : null

  // "Watch this listing" — a distinct, listing-scoped alert (own source_path
  // carrying `?watch=price`) for a buyer eyeing THIS specific aircraft, not
  // the whole make/model family the box above alerts on. The alert-digest
  // cron's parseSourcePath resolves this shape to a single-row watch.
  const watchContext = [p.year, p.make, p.model].filter(Boolean).join(' ') || undefined
  const watchSourcePath = `/aircraft/listing/${p.id}?watch=price`
  const watcherCount = await getWatcherCount(watchSourcePath)

  // Fetch the current user's saved row for this listing so we can:
  // (a) pass the real initialSaved state (eliminates the heart-state flash), and
  // (b) render the note editor if the user has saved this listing.
  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()
  const isOwner = !!user && !!p.poster_id && user.id === p.poster_id

  // Poster attribution — only for real user-posted listings, and only when the
  // poster actually has a `profiles` row (self-suppresses otherwise so we never
  // link to a page that 404s).
  const posterProfile = p.source === 'user' && p.poster_id ? await getPublicProfile(p.poster_id) : null

  let savedRowId: string | null = null
  let savedNote: string | null = null
  let notesEnabled = false

  if (user) {
    // Try to select with the note column; fall back gracefully when the column
    // hasn't been migrated yet (same pattern as the /saved page).
    const withNote = await supabase
      .from('saved_listings')
      .select('id, note')
      .eq('user_id', user.id)
      .eq('listing_id', p.id)
      .eq('listing_type', 'aircraft')
      .maybeSingle()

    if (!withNote.error) {
      notesEnabled = true
      savedRowId = withNote.data?.id ?? null
      savedNote = withNote.data?.note ?? null
    } else {
      // note column not yet migrated (42703) or other error — id-only fallback.
      const fallback = await supabase
        .from('saved_listings')
        .select('id')
        .eq('user_id', user.id)
        .eq('listing_id', p.id)
        .eq('listing_type', 'aircraft')
        .maybeSingle()
      savedRowId = fallback.data?.id ?? null
    }
  }

  const label = aircraftLabel(p)
  const source = sourceLabel(p.source)
  const isExternal = p.source !== 'user'
  const family = resolveMakeModelFamily(p.make, p.model)
  const grade = gradeFromScore(p.quality_score)
  const gm = gradeMeta(grade)
  const drop = priceDrop(p)
  const fresh = p.first_seen_at != null && Date.now() - new Date(p.first_seen_at).getTime() < 7 * DAY_MS
  const listed = listedAgo(p.first_seen_at)
  const daysOnMarket = p.first_seen_at
    ? Math.max(0, Math.floor((Date.now() - new Date(p.first_seen_at).getTime()) / DAY_MS))
    : null

  // ClubHanger Estimate — this listing's asking price vs. the median of OTHER active
  // priced listings in the same make+model family (Zillow-Zestimate analog). Only
  // computed when we have a real price AND the listing resolves to a known family;
  // the pure helper returns null on thin comp sets, so the block self-suppresses.
  // ClubHanger Deal Check — the endorsement-style "good deal / fair / priced high"
  // verdict, honest because it compares only against similar-year + similar-hours
  // comps (the helper returns null on thin/uncontrolled data, so it self-suppresses).
  // Both family reads run concurrently and only when there's a real price + family.
  const [familyPrices, familyComps] =
    p.asking_price && family
      ? await Promise.all([
          getFamilyAskingPrices(family.make, family.modelPattern, family.notModelPattern),
          getFamilyComps(family.make, family.modelPattern, family.notModelPattern, p.id),
        ])
      : [[], []]
  const estimate =
    p.asking_price && family ? clubHangerEstimate(p.asking_price, familyPrices) : null
  const dealVerdict =
    p.asking_price && family
      ? clubHangerDealVerdict({ askingPrice: p.asking_price, year: p.year, ttaf: p.ttaf, smoh: p.smoh }, familyComps)
      : null
  const familyLabel = family ? `${family.make} ${family.model}` : null

  // Relative days-on-market — how long this listing has been for sale vs. comparable
  // active listings in the same family. Reuses the already-fetched familyComps set (no
  // extra DB read); the pure helper returns null on a thin comp set (honesty floor), so
  // the deal signal falls back to its plain absolute copy. Compared only against listings
  // STILL for sale — we have no sold data, so never a "how fast they sell" claim.
  const domContext = computeDaysOnMarketContext(
    p.first_seen_at,
    familyComps.map((c) => c.first_seen_at),
    Date.now(),
  )

  // Co-ownership cross-sell: how many active ClubHanger partnerships match this
  // make/model. Tries model-level first (e.g. "3 Cessna 172 partnerships"); falls
  // back to make-level ("6 Cessna partnerships") when no model match is found.
  // Self-suppresses (returns null) when make is unknown or no partnerships found.
  const crossSell = p.make ? await getPartnershipCrossSell(p.make, p.model) : null
  const seekerCrossSell = p.make ? await getSeekerCrossSell(p.make, p.model) : null

  // Structured data — a single Product/Offer for this listing. Real harvested
  // photo only (never our per-make placeholder or the site-logo OG fallback).
  const detailUrl = `${SITE_URL}/aircraft/listing/${p.id}`
  const realPhoto = p.image_is_placeholder ? null : pickRealPhoto(p.images)
  const productJsonLd = buildAircraftListingJsonLd(p, { url: detailUrl, image: realPhoto })

  // Crawlable breadcrumb trail (Home › Planes for Sale › family › this listing);
  // the shared component also emits BreadcrumbList JSON-LD.
  const crumbs: Crumb[] = [
    { label: 'Home', href: '/' },
    { label: 'Planes for Sale', href: '/aircraft' },
    ...(family
      ? [{ label: `${family.make} ${family.model}`, href: `/aircraft/${family.makeSlug}/${family.modelSlug}` }]
      : []),
    { label },
  ]

  // Price history — render only when a real recorded change exists (no fabrication).
  const changedFrom =
    p.previous_price != null && p.asking_price != null && p.previous_price !== p.asking_price
      ? p.previous_price
      : null
  const priceDelta = changedFrom != null ? p.asking_price! - changedFrom : null
  const pricePct = changedFrom ? Math.round((priceDelta! / changedFrom) * 100) : null
  const changedDate = formatDate(p.price_changed_at)
  const listedDate = formatDate(p.first_seen_at)

  // Engine life & overhaul reserve — proprietary panel using extracted smoh +
  // engine_type. Self-suppresses (returns null) when either field is missing or the
  // engine type can't be matched to a known piston-GA TBO family.
  const engineLife = computeEngineLife({ smoh: p.smoh, engineType: p.engine_type })

  // Airframe utilization — average hours flown per year over the aircraft's life
  // (ttaf ÷ age). Honesty-gated: self-suppresses when ttaf or year is missing. A
  // life-average rule of thumb, distinct from the SMOH-based Engine Life panel above.
  const airframeUsage = computeAirframeUsage({ ttaf: p.ttaf, year: p.year })

  // Overhaul timeline — fuses the engine's hours-remaining-to-TBO with this aircraft's
  // OWN historical utilization (from the airframe read) into the calendar question a buyer
  // asks: "how many years until an overhaul?" Self-suppresses when the engine is at/beyond
  // TBO or utilization is unknown, so it only enriches the Engine Life panel when honest.
  const overhaulTimeline =
    engineLife && !engineLife.beyondTbo && airframeUsage
      ? computeOverhaulTimeline({
          remainingHours: engineLife.remainingHours,
          hoursPerYear: airframeUsage.hoursPerYear,
        })
      : null

  // Annual-inspection status — turns the normalized `annual_due` date into a buyer
  // read (months of annual remaining / due soon / may be overdue). Honesty-gated:
  // self-suppresses on an unparseable or implausibly out-of-range value, and reasons
  // at month granularity (the source only states month/year). Proprietary — listing
  // sites print the raw date; we synthesize the "is a fresh annual an imminent cost?"
  // decision a shopper actually wants.
  const annualStatus = computeAnnualStatus(p.annual_due, new Date())

  // Damage-history read — turns the extracted `damage_history` boolean into a buyer
  // decision (what the flag means + what to ask), tied to our pre-buy guide. Honesty-
  // gated: self-suppresses when the flag is unknown (null) — never asserts "no damage"
  // from a missing flag — and never fabricates a cost from a boolean.
  const damage = computeDamageHistory(p.damage_history)

  // Avionics capability classification — converts the raw extracted avionics[]
  // string list into structured capability chips (Glass Panel, ADS-B Out, Autopilot,
  // WAAS GPS). Self-suppresses when avionics is null or empty.
  const avionicsInfo = classifyAvionics(p.avionics)

  // Cost-to-own breakdown — sole ownership vs. 1/2, 1/3, 1/4 partnership shares.
  // Engine reserve is folded into fixed costs when the Engine Life panel is showing,
  // keeping both panels numerically consistent. ShareCostPanel computes the rows
  // itself (client-side) so it can recompute live when the hrs/yr toggle changes.
  const askingPriceForShareCost = p.asking_price ?? null

  // Deal Score synthesis — "How this stacks up" panel in the main column.
  // Computes from already-fetched data only; no new DB reads.
  const dealSignalRows = computeDealSignals(p, estimate, dealVerdict, domContext, annualStatus, damage, engineLife, avionicsInfo)

  // Spec rows — only the fields we actually have; missing ones are omitted so the
  // grid never shows a "null"/empty row.
  const specs: { icon: ReactNode; label: string; value: string }[] = []
  if (p.year) specs.push({ icon: <Calendar className="h-4 w-4 text-slate-400" />, label: 'Year', value: String(p.year) })
  if (p.ttaf != null) specs.push({ icon: <Gauge className="h-4 w-4 text-slate-400" />, label: 'Total time (TTAF)', value: `${p.ttaf.toLocaleString()} hrs` })
  if (p.smoh != null) specs.push({ icon: <Wrench className="h-4 w-4 text-slate-400" />, label: 'Engine time (SMOH)', value: `${p.smoh.toLocaleString()} hrs` })
  if (p.engine_type) specs.push({ icon: <Cpu className="h-4 w-4 text-slate-400" />, label: 'Engine', value: p.engine_type })
  if (p.annual_due) specs.push({ icon: <Calendar className="h-4 w-4 text-slate-400" />, label: 'Annual due', value: formatAnnualDueLabel(p.annual_due) })
  if (p.damage_history != null) specs.push({ icon: <ShieldAlert className="h-4 w-4 text-slate-400" />, label: 'Damage history', value: p.damage_history ? 'Yes' : 'None reported' })

  return (
    <div className="ch-surface min-h-screen">
      {productJsonLd && (
        <script
          type="application/ld+json"
          dangerouslySetInnerHTML={{ __html: JSON.stringify(productJsonLd) }}
        />
      )}
      <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
        <RecentlyViewedTracker noun="aircraft" make={p.make} model={p.model} />
        {/* Crawlable breadcrumb trail (also emits BreadcrumbList JSON-LD). */}
        <Breadcrumbs items={crumbs} />

        {/* Post-success confirmation — shown once when redirected from the post form */}
        {justPosted && (
          <div className="mb-6 rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-4">
            <p className="font-semibold text-emerald-800">Your listing is live!</p>
            <p className="mt-0.5 text-sm text-emerald-700">
              Buyers can now find and message you about {p.title}.{' '}
              <a href="/listings" className="font-medium underline hover:text-emerald-900">
                View all my listings →
              </a>
            </p>
            {/* Honest, real-count-only line — never rendered on a null (query
                error) or zero count, per GOAL.md's honesty gate. Closes the
                loop for sellers by showcasing the alert system, same as the
                partnership post-success screen. */}
            {matchingSubscriberCount !== null && matchingSubscriberCount >= 1 && (
              <p className="mt-1.5 text-sm text-emerald-700">
                {matchingSubscriberCount === 1
                  ? '1 subscriber with a matching alert will hear about this listing in their next digest.'
                  : `${matchingSubscriberCount} subscribers with matching alerts will hear about this listing in their next digest.`}
              </p>
            )}
            {/* Know-your-market alert — the poster is signed in by definition, so
                this is the one-click confirmed subscribe path (AlertSignup detects
                the session itself); same make/model family scope as the page's own
                alert box below, so a seller can watch their own market from the
                moment their listing goes live. */}
            <AlertSignup
              context={alertContext}
              source="post_success"
              sourcePath={alertSourcePath}
              noun="aircraft"
              alertCount={alertCount}
              matchCount={matchCount}
              className="mt-3"
            />
            {/* Seller-upgrade intent signals — same honest fake-door pattern as the
                buyer-facing broker/financing CTAs below, shown once at the seller's
                own post-listing moment. */}
            <div className="mt-3 grid grid-cols-2 gap-2">
              <MonetizationIntent
                path="feature_listing"
                label="Feature this listing"
                title="Coming soon — want early access?"
                description="Get your listing featured with extra visibility so more buyers see it first. We're gauging interest before building this out — leave your email and we'll reach out when it's ready."
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-100"
              />
              <MonetizationIntent
                path="listing_vetting"
                label="Get it vetted"
                title="Coming soon — want early access?"
                description="Have your listing reviewed and vetted so buyers can trust it at a glance. We're gauging interest before building this out — leave your email and we'll reach out when it's ready."
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-emerald-300 bg-white px-3 py-2 text-xs font-semibold text-emerald-800 transition-colors hover:bg-emerald-100"
              />
            </div>
          </div>
        )}

        {/* Post-edit confirmation — shown once when redirected from the edit form */}
        {justUpdated && (
          <div className="mb-6 rounded-xl border border-emerald-200 bg-emerald-50 px-5 py-4">
            <p className="font-semibold text-emerald-800">Your changes are saved.</p>
            <p className="mt-0.5 text-sm text-emerald-700">
              {p.title} is updated and live.{' '}
              <a href="/listings" className="font-medium underline hover:text-emerald-900">
                View all my listings →
              </a>
            </p>
          </div>
        )}

        {/* Save / share + optional user note on this saved listing */}
        <div className="mb-6">
          <div className="flex items-center justify-end gap-2">
            <ShareListingButton url={detailUrl} />
            <SaveListingButton
              listingId={p.id}
              listingType="aircraft"
              initialSaved={!!savedRowId}
              variant="full"
              watchContext={watchContext}
              watchSourcePath={watchSourcePath}
            />
          </div>
          {notesEnabled && savedRowId && (
            <SavedListingNote savedRowId={savedRowId} note={savedNote} />
          )}
        </div>

        <div className="grid gap-6 lg:grid-cols-3">
          {/* Main content */}
          <div className="min-w-0 space-y-6 lg:col-span-2">
            <PhotoGallery
              images={p.images}
              make={p.make ?? ''}
              alt={label}
              imageIsPlaceholder={p.image_is_placeholder}
            />
            {/* Sentinel for MobileStickyAlertBar's reveal — the bar appears once
                a mobile visitor has scrolled past the gallery, matching the
                browse-page "scrolled past the fold" trigger. */}
            <div id="watch-bar-reveal" aria-hidden="true" />

            <div className="ch-panel p-6">
              {/* Badges */}
              <div className="mb-4 flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-sky-50 px-2.5 py-0.5 text-xs font-semibold text-sky-700 ring-1 ring-sky-200">
                  {source}
                </span>
                <Link
                  href="/listing-quality"
                  title={`${gm.label} — ${gm.blurb}. What do these badges mean?`}
                  className={`rounded-full px-2 py-0.5 text-xs font-bold ring-1 transition-shadow hover:ring-2 ${gm.chip}`}
                >
                  {gm.short}
                </Link>
                {drop != null && (
                  <span className="flex items-center gap-1 rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 ring-1 ring-emerald-200">
                    <TrendingDown className="h-3 w-3" /> Price drop {formatPrice(drop)}
                  </span>
                )}
                {fresh && (
                  <span className="flex items-center gap-1 rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-700 ring-1 ring-amber-200">
                    <Sparkles className="h-3 w-3" /> New
                  </span>
                )}
                {p.registration && (
                  <span className="rounded-full bg-slate-100 px-2.5 py-0.5 font-mono text-xs font-medium text-slate-600 ring-1 ring-slate-200">
                    {p.registration}
                  </span>
                )}
              </div>

              <h1 className="text-2xl font-bold text-slate-900">{p.title}</h1>
              <p className="mt-1 text-lg font-medium text-slate-500">{label}</p>
              <AdminListingViews type="aircraft" id={p.id} viewerEmail={user?.email} />

              <div className="mt-4 flex flex-wrap gap-4 text-sm text-slate-500">
                {p.location && (
                  <span className="flex items-center gap-1.5">
                    <MapPin className="h-4 w-4 text-slate-400" />
                    <span className="font-semibold text-slate-700">{p.location}</span>
                  </span>
                )}
                {listed && (
                  <span className="flex items-center gap-1.5">
                    <Clock className="h-4 w-4 text-slate-400" /> {listed}
                  </span>
                )}
              </div>

              {/* Internal link to the make+model family page when one exists. */}
              {family && (
                <Link
                  href={`/aircraft/${family.makeSlug}/${family.modelSlug}`}
                  className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-sky-600 hover:text-sky-700 hover:underline"
                >
                  <Plane className="h-4 w-4" /> See all {family.make} {family.model} for sale
                </Link>
              )}

              {p.description && (
                <div className="mt-6">
                  <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-400">About this aircraft</h2>
                  <p className="whitespace-pre-line leading-relaxed text-slate-600">{p.description}</p>
                </div>
              )}
            </div>

            {/* Specifications */}
            {specs.length > 0 && (
              <div className="ch-panel p-6">
                <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-400">Specifications</h2>
                <dl className="grid gap-4 sm:grid-cols-2">
                  {specs.map((s) => (
                    <div key={s.label}>
                      <dt className="text-xs text-slate-400">{s.label}</dt>
                      <dd className="mt-0.5 flex items-center gap-1.5 font-semibold text-slate-800">
                        {s.icon} {s.value}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
            )}

            {/* Avionics & panel — structured capability chips + full equipment list.
                Self-suppresses when no avionics data was extracted from the description. */}
            {avionicsInfo && <AvionicsPanel info={avionicsInfo} />}

            {/* Deal Score — "How this stacks up" synthesis: price positioning,
                days on market, price history, spec completeness. Self-suppresses
                when fewer than 2 actionable signals are available. */}
            <DealScorePanel rows={dealSignalRows} />

            {/* Engine life & overhaul reserve — renders only when smoh + engine_type
                are present AND the engine type is a recognised piston-GA family. */}
            {engineLife && <EngineLifePanel life={engineLife} timeline={overhaulTimeline} />}

            {/* Airframe time — average hrs/year over the aircraft's life, with honest
                two-sided guidance. Renders only when ttaf + year are both known. */}
            {airframeUsage && <AirframeUsagePanel usage={airframeUsage} />}

            {/* Annual inspection status — months-of-annual-remaining / due-soon /
                may-be-overdue read off the normalized annual_due date. Self-suppresses
                when the date can't be parsed or is implausibly out of range. */}
            {annualStatus && <AnnualStatusPanel status={annualStatus} />}

            {/* Damage history — what the extracted flag means + what to ask, linked to
                the pre-buy guide. Self-suppresses when damage_history is unknown (null). */}
            {damage && <DamageHistoryPanel damage={damage} />}

            {/* Price history — only when a real recorded change exists. */}
            {changedFrom != null && priceDelta != null && (
              <div className="ch-panel p-6">
                <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-400">Price history</h2>
                <ol className="space-y-3">
                  {changedDate && (
                    <li className="flex items-baseline justify-between gap-4 text-sm">
                      <span className="flex items-center gap-1.5 font-medium text-slate-700">
                        {priceDelta < 0 ? (
                          <TrendingDown className="h-4 w-4 text-emerald-600" />
                        ) : (
                          <TrendingUp className="h-4 w-4 text-amber-600" />
                        )}
                        Price {priceDelta < 0 ? 'reduced' : 'increased'}
                        <span className="text-slate-400">· {changedDate}</span>
                      </span>
                      <span className="text-right">
                        <span className="block font-semibold text-slate-900">{formatPrice(p.asking_price)}</span>
                        <span
                          className={`text-xs font-medium ${priceDelta < 0 ? 'text-emerald-600' : 'text-amber-600'}`}
                        >
                          {priceDelta < 0 ? '−' : '+'}
                          {formatPrice(Math.abs(priceDelta))}
                          {pricePct != null && ` (${priceDelta < 0 ? '' : '+'}${pricePct}%)`}
                        </span>
                      </span>
                    </li>
                  )}
                  <li className="flex items-baseline justify-between gap-4 text-sm">
                    <span className="flex items-center gap-1.5 text-slate-500">
                      <Clock className="h-4 w-4 text-slate-400" />
                      {listedDate ? `Listed · ${listedDate}` : 'Originally listed'}
                    </span>
                    <span className="font-medium text-slate-400 line-through">{formatPrice(changedFrom)}</span>
                  </li>
                </ol>
              </div>
            )}

            {/* Cost to own — sole vs. partnership share breakdown.
                Fixed costs (insurance, hangar, annual, engine reserve) split by N;
                operating stays the same since each partner flies the same hours. */}
            {askingPriceForShareCost && (
              <ShareCostPanel
                askingPrice={askingPriceForShareCost}
                engineReservePerYear={engineLife?.reservePerYear ?? 0}
                withEngineReserve={!!engineLife}
                make={p.make}
                model={p.model}
              />
            )}
          </div>

          {/* Sidebar — price + source CTA */}
          <div className="min-w-0 space-y-4">
            <div className="ch-panel p-5">
              <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-400">Price</h2>
              {p.asking_price ? (
                <div>
                  <p className="text-3xl font-extrabold tracking-tight text-slate-900">{formatPrice(p.asking_price)}</p>
                  {drop != null && (
                    <p className="mt-1 text-sm text-slate-400 line-through">{formatPrice(p.previous_price)}</p>
                  )}
                  {estimate && (
                    <p className={`mt-2 text-xs font-medium ${
                      estimate.verdict === 'below' ? 'text-emerald-700' :
                      estimate.verdict === 'above' ? 'text-amber-700' :
                      'text-slate-500'
                    }`}>
                      {estimate.verdict === 'below'
                        ? `~${estimate.deltaPct}% below market`
                        : estimate.verdict === 'above'
                        ? `~${estimate.deltaPct}% above market`
                        : 'Around market'
                      }
                      {' · '}{formatPriceK(estimate.median)} median{' · '}{estimate.compCount} comps
                    </p>
                  )}
                </div>
              ) : p.price_text ? (
                <p className="text-lg font-semibold capitalize text-slate-700">{p.price_text}</p>
              ) : (
                <p className="text-sm text-slate-400">Contact seller for price</p>
              )}
            </div>

            {/* ClubHanger Estimate — price vs. the same-family median. Renders only
                when there's a real price and enough same-family comps. */}
            {estimate && familyLabel && (
              <EstimatePanel
                estimate={estimate}
                deal={dealVerdict}
                familyLabel={familyLabel}
                familyHref={
                  family ? `/aircraft/${family.makeSlug}/${family.modelSlug}` : undefined
                }
                listed={listed}
                daysOnMarket={daysOnMarket}
                domContext={domContext}
              />
            )}

            {/* Co-ownership cross-sell — surface partnership alternatives when active
                ClubHanger shares exist for the same make. Proprietary: no other listing
                site shows you co-ownership options alongside a for-sale listing. */}
            {crossSell && p.make && (
              <PartnershipCrossSellPanel
                make={p.make}
                model={crossSell.modelLevel ? (p.model ?? null) : null}
                count={crossSell.count}
                minBuyIn={crossSell.minBuyIn}
                samples={crossSell.samples}
              />
            )}

            {/* Seeker cross-sell — the third leg of "blend result types + cross-sell":
                real pilot demand for this make, visible to every visitor (distinct from
                the owner-only MatchCountNudge elsewhere in the codebase). Self-suppresses
                when there are no active matching seekers. */}
            {seekerCrossSell && p.make && (
              <SeekerCrossSellPanel
                make={p.make}
                model={seekerCrossSell.modelLevel ? (p.model ?? null) : null}
                count={seekerCrossSell.count}
                samples={seekerCrossSell.samples}
              />
            )}

            {/* Owner-facing nudge — shown only to the listing's own poster,
                names exactly which trust signals below are still missing. */}
            {isOwner && (
              <AircraftListingOwnerNudge p={p} editHref={`/aircraft/listing/${p.id}/edit`} />
            )}

            {/* Owner-facing demand-side capture — the buyer-facing AlertSignup
                above tells visitors about new aircraft; this tells the OWNER
                when a pilot starts looking for one like theirs. Same
                `parseSeekerAlertSourcePath` matchable shape the digest cron
                already understands (mirrors the post-success partnership
                capture in /partnerships/[id]/page.tsx, but persistent here
                instead of one-time). */}
            {isOwner && p.make && (
              <AlertSignup
                context={[p.make, p.model].filter(Boolean).join(' ')}
                sourcePath={`/partnerships/seeking?${new URLSearchParams({
                  make: p.make,
                  ...(p.state ? { state: p.state } : {}),
                }).toString()}`}
                noun="seeker"
                source="owner_listing_seeker"
              />
            )}

            {/* Trust / completeness — slice 1 of the listing trust layer, same
                canonical signals as the browse-card compact chip. */}
            <AircraftTrustBadge p={p} variant="checklist" />

            {/* Contact CTA — for user-posted aircraft with a poster, show Message button;
                for scraped listings, show the outbound source link. */}
            {p.source === 'user' && p.poster_id ? (
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                {posterProfile && <PosterAttribution profile={posterProfile} />}
                <h2 className="mb-1 text-sm font-semibold text-slate-800">Contact the seller</h2>
                <p className="mb-3 text-sm text-slate-500">
                  This aircraft is listed directly on ClubHanger. Message the seller to ask questions or arrange a viewing.
                </p>
                <AircraftContactButton
                  aircraftId={p.id}
                  posterId={p.poster_id}
                  listingPath={`/aircraft/listing/${p.id}`}
                  alertContext={alertContext}
                  alertSourcePath={alertSourcePath}
                  alertCount={alertCount}
                  matchCount={matchCount}
                />
                {p.contact_phone && (
                  <PhoneContactLink
                    phone={p.contact_phone}
                    alertContext={alertContext}
                    alertSourcePath={alertSourcePath}
                    alertCount={alertCount}
                    matchCount={matchCount}
                  />
                )}
              </div>
            ) : (
              <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
                <h2 className="mb-1 text-sm font-semibold text-slate-800">View the original listing</h2>
                <p className="mb-3 text-sm text-slate-500">
                  This aircraft is listed on {source}. Contact and full details are on the source site.
                </p>
                {p.source_url ? (
                  <a
                    href={p.source_url}
                    target={isExternal ? '_blank' : undefined}
                    rel={isExternal ? 'noopener noreferrer' : undefined}
                    className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-white px-4 py-2.5 text-sm font-semibold text-sky-700 transition-colors hover:bg-sky-50"
                  >
                    {isExternal ? `View on ${source}` : 'View listing'} <ExternalLink className="h-4 w-4" />
                  </a>
                ) : (
                  <p className="text-sm text-slate-500">No source link available.</p>
                )}
              </div>
            )}

            {/* Alert capture — every aircraft listing page, on-platform or
                scraped, gets a make/model-scoped "get alerts" box so there's
                always an on-site action available (not just an off-platform
                exit for scraped listings). */}
            <AlertSignup
              context={alertContext}
              source="listing_detail"
              sourcePath={alertSourcePath}
              noun="aircraft"
              alertCount={alertCount}
              matchCount={matchCount}
            />

            {/* "Watch this listing" — the highest-intent alert we didn't offer
                before: a buyer eyeing THIS specific plane, not a family
                search. Distinct, listing-scoped source_path so the cron can
                tell it apart from the box above. */}
            <AlertSignup
              context={watchContext}
              source="listing_watch"
              sourcePath={watchSourcePath}
              noun="aircraft"
              watchOnly
              watcherCount={watcherCount}
              className="mt-4"
            />

            {/* Monetization intent signal — an honest "coming soon" fake-door CTA
                that measures real demand for a broker/dealer path before we build
                one. Never claims the service exists; UI + waitlist capture only. */}
            <MonetizationIntent
              path="broker"
              label="Work with a broker"
              title="Coming soon — want early access?"
              description="Get matched with a broker who can help you evaluate, negotiate, and close on this aircraft. We're gauging interest before building this out — leave your email and we'll reach out when it's ready."
            />

            {/* More service intent signals — same honest fake-door pattern as
                the broker CTA above, testing demand for the other adjacent
                high-value services before building any of them. */}
            <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
              <h2 className="mb-1 text-sm font-semibold text-slate-800">More ways we can help</h2>
              <p className="mb-3 text-sm text-slate-500">
                We're exploring these too — let us know what you'd use.
              </p>
              <div className="grid grid-cols-2 gap-2">
                <MonetizationIntent
                  path="financing"
                  label="Financing"
                  title="Coming soon — want early access?"
                  description="Get pre-qualified for aircraft financing before you make an offer. We're gauging interest before building this out — leave your email and we'll reach out when it's ready."
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-white px-3 py-2 text-xs font-semibold text-sky-700 transition-colors hover:bg-sky-50"
                />
                <MonetizationIntent
                  path="insurance"
                  label="Insurance quote"
                  title="Coming soon — want early access?"
                  description="Get an insurance quote for this aircraft before you buy. We're gauging interest before building this out — leave your email and we'll reach out when it's ready."
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-white px-3 py-2 text-xs font-semibold text-sky-700 transition-colors hover:bg-sky-50"
                />
                <MonetizationIntent
                  path="escrow"
                  label="Escrow / title"
                  title="Coming soon — want early access?"
                  description="Close the deal with a licensed escrow and title service built for aircraft transactions. We're gauging interest before building this out — leave your email and we'll reach out when it's ready."
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-white px-3 py-2 text-xs font-semibold text-sky-700 transition-colors hover:bg-sky-50"
                />
                <MonetizationIntent
                  path="prebuy"
                  label="Pre-buy inspection"
                  title="Coming soon — want early access?"
                  description="Line up a pre-purchase inspection with a mechanic near this aircraft before you commit. We're gauging interest before building this out — leave your email and we'll reach out when it's ready."
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-sky-200 bg-white px-3 py-2 text-xs font-semibold text-sky-700 transition-colors hover:bg-sky-50"
                />
              </div>
            </div>
          </div>
        </div>

        {/* Similar aircraft — real other same-make active listings, each a
            crawlable internal link to its own detail page. Renders nothing when
            there are no sensible matches. */}
        <div className="mt-10">
          <SimilarAircraft current={p} />
        </div>
      </div>
      <MobileStickyAlertBar
        context={watchContext}
        sourcePath={watchSourcePath}
        revealSelector="#watch-bar-reveal"
        source="sticky_bar_detail"
        idleLabel="Watch this listing"
        emailLabel="Watch"
        confirmedLabel="You'll get price-drop alerts"
      />
    </div>
  )
}

function EngineLifePanel({
  life,
  timeline,
}: {
  life: EngineLifeResult
  timeline?: OverhaulTimelineResult | null
}) {
  const pct = Math.max(0, Math.min(100, Math.round((life.remainingHours / life.tboHours) * 100)))
  return (
    <div className="ch-panel p-6">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
        <Wrench className="h-4 w-4" /> Engine Life
      </h2>
      <p className="mb-4 text-xs text-slate-400">
        Based on {life.smoh.toLocaleString()} hrs since overhaul (SMOH) and the published{' '}
        {life.tboHours.toLocaleString()} hr TBO for the {life.family}.
      </p>

      {life.beyondTbo ? (
        <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3">
          <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
          <div>
            <p className="font-semibold text-amber-800">Engine is beyond published TBO</p>
            <p className="mt-0.5 text-sm text-amber-700">
              This engine has {Math.abs(life.remainingHours).toLocaleString()} hrs past the{' '}
              {life.tboHours.toLocaleString()} hr TBO. Ask the seller about the engine
              inspection history and any overhauled-beyond-TBO authorization.
            </p>
          </div>
        </div>
      ) : (
        <div>
          <div className="flex items-baseline justify-between">
            <span className="text-2xl font-extrabold text-slate-900">
              {life.remainingHours.toLocaleString()} hrs
            </span>
            <span className="text-sm text-slate-500">to TBO</span>
          </div>
          {/* Progress bar — remaining / TBO */}
          <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-100">
            <div
              className={`h-full rounded-full ${pct > 40 ? 'bg-emerald-400' : pct > 15 ? 'bg-amber-400' : 'bg-red-400'}`}
              style={{ width: `${pct}%` }}
            />
          </div>
          <p className="mt-1 text-xs text-slate-400">{pct}% of TBO remaining</p>
        </div>
      )}

      {/* Overhaul timeline — remaining hrs projected onto THIS aircraft's own historical
          flying rate. Only present when the engine is within TBO and we have a utilization
          read, so it self-suppresses rather than guess. A rough projection, clearly framed. */}
      {timeline && (
        <div className="mt-4 flex items-start gap-3 rounded-xl bg-slate-50 px-4 py-3 ring-1 ring-slate-100">
          <Clock className="mt-0.5 h-5 w-5 shrink-0 text-slate-400" />
          <div>
            <p className="text-sm font-semibold text-slate-800">
              ≈ {timeline.yearsToTbo} {timeline.yearsToTbo === 1 ? 'year' : 'years'} to overhaul
              at its historical pace
            </p>
            <p className="mt-0.5 text-xs text-slate-500">
              {timeline.remainingHours.toLocaleString()} hrs left ÷ this aircraft&apos;s
              ~{timeline.hoursPerYear.toLocaleString()} hrs/yr average. A rough projection —
              your own flying rate will change the timeline.
            </p>
          </div>
        </div>
      )}

      <div className="mt-4 border-t border-slate-100 pt-4">
        <div className="flex items-baseline justify-between text-sm">
          <span className="text-slate-500">Engine reserve budget</span>
          <span className="font-semibold text-slate-800">
            ~{money(life.reservePerYear)}/yr · ~{money(life.reservePerHour)}/hr
          </span>
        </div>
        <p className="mt-1 text-xs text-slate-400">
          Estimated overhaul cost ({money(life.overhaulCostUsd)}) spread over{' '}
          {life.tboHours.toLocaleString()} hr TBO at 100 hrs/yr — a rule of thumb, not a quote.
        </p>
      </div>
    </div>
  )
}

// Per-band accent for the airframe utilization read. Neutral-to-informative by design:
// "low" is amber (a thing to ask about — sitting risk), not a green win.
const USAGE_META: Record<AirframeUsageResult['band'], { label: string; chip: string }> = {
  low:     { label: 'Low time',  chip: 'bg-amber-50 text-amber-700 ring-amber-200' },
  typical: { label: 'Typical',   chip: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  high:    { label: 'High time', chip: 'bg-sky-50 text-sky-700 ring-sky-200' },
}

function AirframeUsagePanel({ usage }: { usage: AirframeUsageResult }) {
  const meta = USAGE_META[usage.band]
  return (
    <div className="ch-panel p-6">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
        <Plane className="h-4 w-4" /> Airframe time
      </h2>
      <p className="mb-4 text-xs text-slate-400">
        Average over the aircraft&apos;s life — {usage.ttaf.toLocaleString()} hrs total time
        across ~{usage.ageYears} years. A rule of thumb, not a guarantee.
      </p>

      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-2xl font-extrabold text-slate-900">
          ≈{usage.hoursPerYear.toLocaleString()} hrs/yr
        </span>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold ring-1 ${meta.chip}`}
        >
          {meta.label}
        </span>
      </div>
      <p className="mt-1 text-sm font-semibold text-slate-700">{usage.headline}</p>

      <p className="mt-3 border-t border-slate-100 pt-3 text-sm leading-relaxed text-slate-600">
        {usage.detail}
      </p>
    </div>
  )
}

// Per-state accent for the annual-inspection read. "current" is a green reassurance;
// "soon"/"overdue" are amber prompts to ask/budget — never alarmist red, since we only
// know the listing's stated date, not the aircraft's true logbook status.
const ANNUAL_META: Record<AnnualStatusResult['state'], { label: string; chip: string }> = {
  current: { label: 'Current',   chip: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  soon:    { label: 'Due soon',  chip: 'bg-amber-50 text-amber-700 ring-amber-200' },
  overdue: { label: 'Verify',    chip: 'bg-amber-50 text-amber-700 ring-amber-200' },
}

function AnnualStatusPanel({ status }: { status: AnnualStatusResult }) {
  const meta = ANNUAL_META[status.state]
  return (
    <div className="ch-panel p-6">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
        <Calendar className="h-4 w-4" /> Annual inspection
      </h2>
      <p className="mb-4 text-xs text-slate-400">
        Required every 12 calendar months. Read off the listing&apos;s stated annual-due date —
        confirm against the logbooks.
      </p>

      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-2xl font-extrabold text-slate-900">{status.dueLabel}</span>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold ring-1 ${meta.chip}`}
        >
          {status.state !== 'current' && <AlertTriangle className="h-3 w-3" />}
          {meta.label}
        </span>
      </div>
      <p className="mt-1 text-sm font-semibold text-slate-700">{status.headline}</p>

      <p className="mt-3 border-t border-slate-100 pt-3 text-sm leading-relaxed text-slate-600">
        {status.detail}
      </p>
    </div>
  )
}

// Per-state accent for the damage read. "clean" (none reported) is a green
// reassurance; "reported" is an amber prompt to ask/verify — never alarmist red,
// since the flag reflects the listing's wording, not a verified logbook fact.
const DAMAGE_META: Record<DamageHistoryResult['state'], { chip: string }> = {
  clean:    { chip: 'bg-emerald-50 text-emerald-700 ring-emerald-200' },
  reported: { chip: 'bg-amber-50 text-amber-700 ring-amber-200' },
}

function DamageHistoryPanel({ damage }: { damage: DamageHistoryResult }) {
  const meta = DAMAGE_META[damage.state]
  return (
    <div className="ch-panel p-6">
      <h2 className="mb-1 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
        <ShieldAlert className="h-4 w-4" /> Damage history
      </h2>
      <p className="mb-4 text-xs text-slate-400">
        Reported in the listing — confirm against the airframe and engine logbooks.
      </p>

      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <span className="text-lg font-extrabold text-slate-900">{damage.headline}</span>
        <span
          className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-xs font-bold ring-1 ${meta.chip}`}
        >
          {damage.state === 'reported' && <AlertTriangle className="h-3 w-3" />}
          {damage.label}
        </span>
      </div>

      <p className="mt-3 border-t border-slate-100 pt-3 text-sm leading-relaxed text-slate-600">
        {damage.detail}
      </p>

      <Link
        href="/guides/aircraft-pre-purchase-inspection"
        className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-sky-700 hover:text-sky-900"
      >
        Pre-purchase inspection guide
        <ArrowRight className="h-3.5 w-3.5" />
      </Link>
    </div>
  )
}

const CAP_COLORS: Record<string, string> = {
  glass: 'bg-violet-50 text-violet-700 ring-violet-200',
  adsb: 'bg-sky-50 text-sky-700 ring-sky-200',
  autopilot: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
  waas: 'bg-sky-50 text-sky-700 ring-sky-200',
  gps: 'bg-slate-100 text-slate-700 ring-slate-200',
}

// IFR suitability synthesis now lives in `@/lib/avionicsClassify` (shared with the
// partnership detail page). IFR_CHIP is the page-local presentation map (mirrors the
// per-page CAP_COLORS pattern).
const IFR_CHIP: Record<IfrTier, string> = {
  full:     'bg-emerald-50 text-emerald-700 ring-emerald-200',
  capable:  'bg-sky-50 text-sky-700 ring-sky-200',
  equipped: 'bg-amber-50 text-amber-700 ring-amber-200',
  basic:    'bg-slate-100 text-slate-600 ring-slate-200',
}

function AvionicsPanel({ info }: { info: AvionicsInfo }) {
  const ifr = computeIfrSuitability(info.caps)
  return (
    <div className="ch-panel p-6">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
        <Radio className="h-4 w-4" /> Avionics & panel
      </h2>

      {/* IFR suitability verdict — synthesized from the capability chips above.
          Self-suppresses when no capability chips were detected. */}
      {ifr && (
        <div className="mb-4">
          <span className={`inline-flex items-center rounded-full px-3 py-1 text-sm font-bold ring-1 ${IFR_CHIP[ifr.tier]}`}>
            {ifr.headline}
          </span>
          <p className="mt-2 text-sm font-medium text-slate-700">{ifr.sub}</p>
        </div>
      )}

      {info.caps.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {info.caps.map((cap) => (
            <span
              key={cap.key}
              title={cap.hint}
              className={`inline-flex items-center rounded-full px-2.5 py-0.5 text-xs font-semibold ring-1 ${CAP_COLORS[cap.key] ?? 'bg-slate-100 text-slate-700 ring-slate-200'}`}
            >
              {cap.label}
            </span>
          ))}
        </div>
      )}

      <ul className="grid gap-x-4 gap-y-1 text-sm text-slate-600 sm:grid-cols-2">
        {info.items.map((item, i) => (
          <li key={i} className="flex items-center gap-1.5">
            <span className="h-1 w-1 shrink-0 rounded-full bg-slate-300" />
            {item}
          </li>
        ))}
      </ul>
      <p className="mt-3 text-xs text-slate-400">
        Equipment list extracted from the seller's description. Verify with logbooks before purchase.
      </p>
    </div>
  )
}


function EstRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-slate-500">{label}</dt>
      <dd className="font-semibold text-slate-800">{value}</dd>
    </div>
  )
}

// Per-verdict presentation for the ClubHanger Estimate badge + headline. The label
// is a DESCRIPTIVE market comparison (below / around / above the family median), not
// an endorsement — the comp set is the whole make+model family, so a gap can reflect
// year/hours/avionics rather than a bargain (see the caveat line below).
const ESTIMATE_META: Record<
  ClubHangerEstimate['verdict'],
  { label: string; chip: string; Icon: typeof TrendingDown }
> = {
  below: {
    label: 'Below market',
    chip: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
    Icon: TrendingDown,
  },
  around: {
    label: 'Around market',
    chip: 'bg-sky-50 text-sky-700 ring-sky-200',
    Icon: Scale,
  },
  above: {
    label: 'Above market',
    chip: 'bg-amber-50 text-amber-700 ring-amber-200',
    Icon: TrendingUp,
  },
}

// Per-verdict presentation for the ClubHanger Deal Check. Unlike the descriptive
// family-median estimate above, this IS a value judgement — earned by comparing only
// against similar-year + similar-hours comps (see `clubHangerDealVerdict`).
const DEAL_META: Record<
  ClubHangerDealVerdict['verdict'],
  { label: string; chip: string; Icon: typeof TrendingDown }
> = {
  good: {
    label: 'Good deal',
    chip: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
    Icon: TrendingDown,
  },
  fair: {
    label: 'Fair price',
    chip: 'bg-sky-50 text-sky-700 ring-sky-200',
    Icon: Scale,
  },
  high: {
    label: 'Priced high',
    chip: 'bg-amber-50 text-amber-700 ring-amber-200',
    Icon: TrendingUp,
  },
}

function DealCheck({ deal, familyLabel }: { deal: ClubHangerDealVerdict; familyLabel: string }) {
  const meta = DEAL_META[deal.verdict]
  const dir = deal.deltaDollars < 0 ? 'below' : 'above'
  // TTAF (total airframe time) is the default hours signal; when this listing has no
  // TTAF, the verdict falls back to SMOH (hours since overhaul) instead — name
  // whichever basis was actually used so the "comparable" claim stays honest.
  const hoursLabel = deal.hoursSignal === 'smoh' ? 'similar-year, similar engine-time' : 'similar-year, similar-hours'
  const comparableLabel = deal.hoursSignal === 'smoh' ? 'comparable engine time since overhaul' : 'comparable total time'
  const sentence =
    deal.verdict === 'fair'
      ? `Right around the going rate for ${hoursLabel} ${familyLabel} listings.`
      : `Asking ${formatPrice(Math.abs(deal.deltaDollars))} (${deal.deltaPct}%) ${dir} the median of ${hoursLabel} ${familyLabel} listings.`
  return (
    <div className="mt-4 border-t border-slate-100 pt-4">
      <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-400">Deal check</p>
      <span
        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold ring-1 ${meta.chip}`}
      >
        <meta.Icon className="h-4 w-4" /> {meta.label}
      </span>
      <p className="mt-3 text-sm font-medium leading-relaxed text-slate-700">{sentence}</p>
      <p className="mt-2 text-xs text-slate-500">
        Compared with {deal.compCount} {familyLabel} listing{deal.compCount === 1 ? '' : 's'} for sale
        now within ±{deal.yearBand} years and {comparableLabel} — controlling for the two biggest
        value drivers, so this is a genuine value read (median {formatPrice(deal.median)}).
      </p>
    </div>
  )
}

function EstimatePanel({
  estimate,
  deal,
  familyLabel,
  familyHref,
  listed,
  daysOnMarket,
  domContext,
}: {
  estimate: ClubHangerEstimate
  deal?: ClubHangerDealVerdict | null
  familyLabel: string
  familyHref?: string
  listed?: string | null
  daysOnMarket?: number | null
  domContext?: DaysOnMarketContext | null
}) {
  const meta = ESTIMATE_META[estimate.verdict]
  const dir = estimate.deltaDollars < 0 ? 'below' : 'above'
  const headline =
    estimate.verdict === 'around'
      ? `Asking price is around the median for ${familyLabel} listings.`
      : `Asking ${formatPrice(Math.abs(estimate.deltaDollars))} (${estimate.deltaPct}%) ${dir} the median ${familyLabel} listing.`

  // Visual low–high spread bar — only when there's a real range (high > low).
  // Positions derive purely from values already shown: the comp low/high/median and
  // this listing's own asking price (recovered as median + signed delta). The subject's
  // own price is excluded from the comp set, so it can fall at/beyond an endpoint —
  // clamp the marker to the track (consistent with the "priced below/above all" copy).
  const hasRange = estimate.high > estimate.low
  const askingPrice = estimate.median + estimate.deltaDollars
  const onBar = (value: number) =>
    Math.max(0, Math.min(100, ((value - estimate.low) / (estimate.high - estimate.low)) * 100))
  const medianPos = onBar(estimate.median)
  const subjectPos = onBar(askingPrice)

  return (
    <div className="ch-panel p-5">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
        <Scale className="h-4 w-4" /> ClubHanger Estimate
      </h2>
      <span
        className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold ring-1 ${meta.chip}`}
      >
        <meta.Icon className="h-4 w-4" /> {meta.label}
      </span>
      <p className="mt-3 text-sm font-medium leading-relaxed text-slate-700">{headline}</p>
      <p className="mt-2 text-xs text-slate-500">
        {estimate.high > estimate.low ? (
          <>
            {estimate.compCount} other {familyLabel} listing{estimate.compCount === 1 ? '' : 's'} for
            sale now range {formatPrice(estimate.low)}–{formatPrice(estimate.high)} (median{' '}
            {formatPrice(estimate.median)}) — this one is{' '}
            {estimate.percentile === 0
              ? 'priced below all of them'
              : estimate.percentile === 100
                ? 'priced above all of them'
                : `priced above ${estimate.percentile}% of them`}
            .
          </>
        ) : (
          <>
            Based on the median asking price ({formatPrice(estimate.median)}) of {estimate.compCount}{' '}
            other {familyLabel} listing{estimate.compCount === 1 ? '' : 's'} for sale now.
          </>
        )}
      </p>
      {hasRange && (
        <div className="mt-3">
          <div
            className="relative h-2 rounded-full bg-gradient-to-r from-emerald-200 via-slate-200 to-amber-200"
            role="img"
            aria-label={`This listing is priced ${
              estimate.percentile === 0
                ? 'below all'
                : estimate.percentile === 100
                  ? 'above all'
                  : `above ${estimate.percentile}% of`
            } comparable ${familyLabel} listings, which range ${formatPrice(estimate.low)} to ${formatPrice(
              estimate.high
            )} (median ${formatPrice(estimate.median)}).`}
          >
            {/* median tick */}
            <div
              className="absolute top-1/2 h-3.5 w-0.5 -translate-x-1/2 -translate-y-1/2 rounded bg-slate-400"
              style={{ left: `${medianPos}%` }}
            />
            {/* this listing */}
            <div
              className="absolute top-1/2 h-4 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-sky-600 shadow"
              style={{ left: `${subjectPos}%` }}
            />
          </div>
          <div className="mt-1.5 flex justify-between text-[11px] text-slate-400">
            <span>{formatPrice(estimate.low)}</span>
            <span>{formatPrice(estimate.high)}</span>
          </div>
          <div className="mt-1 flex items-center gap-3 text-[11px] text-slate-500">
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-2.5 w-2.5 rounded-full border border-white bg-sky-600 shadow-sm" />
              this listing
            </span>
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-3 w-0.5 rounded bg-slate-400" />
              median
            </span>
          </div>
        </div>
      )}
      {deal && <DealCheck deal={deal} familyLabel={familyLabel} />}
      {familyHref && (
        <Link
          href={familyHref}
          className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-sky-600 hover:text-sky-700 hover:underline"
        >
          See all {familyLabel} for sale <ArrowRight className="h-4 w-4" />
        </Link>
      )}
      <div className="mt-3 border-t border-slate-100 pt-3 space-y-1">
        <p className="text-xs text-slate-400">
          Compares this asking price to all {familyLabel} listings — actual value also depends on
          year, hours, and avionics. An estimate, not an appraisal or an offer.
        </p>
        {listed && (
          <p className="text-xs text-slate-500">
            <span className="font-medium">{listed}</span>
            {domContext && (
              domContext.relative === 'longer'
                ? ` — on the market longer than ~${domContext.percentileLongerThan}% of the ${domContext.compCount} similar ${familyLabel} listings for sale now${(daysOnMarket ?? 0) >= 30 ? ' — seller may have flexibility' : ''}`
                : domContext.relative === 'shorter'
                  ? ` — listed more recently than ~${100 - domContext.percentileLongerThan}% of the ${domContext.compCount} similar ${familyLabel} listings for sale now`
                  : ` — on the market about as long as the typical ${familyLabel} listing`
            )}
          </p>
        )}
      </div>
    </div>
  )
}

// ─── Deal Score Panel ────────────────────────────────────────────────────────

const SIGNAL_COLORS: Record<DealSignalKind, { dot: string; label: string }> = {
  positive: { dot: 'bg-emerald-400', label: 'text-emerald-700' },
  neutral:  { dot: 'bg-slate-300',   label: 'text-slate-700'   },
  negative: { dot: 'bg-amber-400',   label: 'text-amber-700'   },
}

// ─── Partnership Cross-Sell Panel ────────────────────────────────────────────

function PartnershipCrossSellPanel({
  make,
  model,
  count,
  minBuyIn,
  samples,
}: {
  make: string
  model: string | null
  count: number
  minBuyIn: number | null
  /** Up to 3 real matching partnership listings to preview inline. Empty → no rail. */
  samples: Partnership[]
}) {
  const fmt = (n: number) =>
    new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n)
  const makeEncoded = encodeURIComponent(make)
  const label = model ? `${make} ${model}` : make
  const ctaHref = model
    ? `/partnerships?make=${makeEncoded}&model=${encodeURIComponent(model)}`
    : `/partnerships?make=${makeEncoded}`
  return (
    <div className="ch-panel p-5">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
        <Users className="h-4 w-4" /> Co-ownership available
      </h2>
      <p className="text-sm font-medium text-slate-800">
        {count === 1 ? '1 co-ownership share' : `${count} co-ownership shares`} listed for{' '}
        {label} aircraft on ClubHanger.
      </p>
      {minBuyIn != null && (
        <p className="mt-1 text-sm text-slate-500">
          From <span className="font-semibold text-slate-700">{fmt(minBuyIn)}</span> buy-in — split the fixed costs with a partner instead of owning outright.
        </p>
      )}
      <Link
        href={ctaHref}
        className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-emerald-600 hover:text-emerald-700 hover:underline"
      >
        Browse {label} partnerships <ArrowRight className="h-4 w-4" />
      </Link>
      {samples.length > 0 && (
        <ul className="mt-4 flex gap-3 overflow-x-auto pb-1 [scrollbar-width:thin]">
          {samples.map((s) => (
            <li key={s.id} className="contents">
              <PartnershipRailCard p={s} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function SeekerCrossSellPanel({
  make,
  model,
  count,
  samples,
}: {
  make: string
  model: string | null
  count: number
  /** Up to 3 real matching seeker listings to preview inline. Empty → no rail. */
  samples: PartnershipSeeker[]
}) {
  const makeEncoded = encodeURIComponent(make)
  const label = model ? `${make} ${model}` : make
  const ctaHref = model
    ? `/partnerships/seeking?make=${makeEncoded}&model=${encodeURIComponent(model)}`
    : `/partnerships/seeking?make=${makeEncoded}`
  return (
    <div className="ch-panel p-5">
      <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-400">
        <Search className="h-4 w-4" /> Pilots looking to co-own
      </h2>
      <p className="text-sm font-medium text-slate-800">
        {count === 1 ? '1 pilot is' : `${count} pilots are`} looking to co-own a{' '}
        {label} on ClubHanger.
      </p>
      <Link
        href={ctaHref}
        className="mt-3 inline-flex items-center gap-1 text-sm font-medium text-emerald-600 hover:text-emerald-700 hover:underline"
      >
        See who&apos;s looking <ArrowRight className="h-4 w-4" />
      </Link>
      {samples.length > 0 && (
        <ul className="mt-4 flex gap-3 overflow-x-auto pb-1 [scrollbar-width:thin]">
          {samples.map((s) => (
            <li key={s.id} className="contents">
              <SeekerRailCard seeker={s} />
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function DealScorePanel({ rows }: { rows: DealSignalRow[] }) {
  if (rows.length < 2) return null
  // At-a-glance tally — counts ONLY the signals already listed below; neutral/context
  // rows are excluded so the summary never overstates the case either way. No score,
  // no new claim — purely a synthesis of the honest rows the panel already shows.
  const favorable = rows.filter((r) => r.kind === 'positive').length
  const watchOuts = rows.filter((r) => r.kind === 'negative').length
  const summary: { text: string; chip: string }[] = []
  if (favorable > 0)
    summary.push({
      text: `${favorable} in this listing's favor`,
      chip: 'bg-emerald-50 text-emerald-700 ring-emerald-200',
    })
  if (watchOuts > 0)
    summary.push({
      text: `${watchOuts} to ask about`,
      chip: 'bg-amber-50 text-amber-700 ring-amber-200',
    })
  return (
    <div className="ch-panel p-6">
      <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-400">
        How this stacks up
      </h2>
      {summary.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          {summary.map((s) => (
            <span
              key={s.text}
              className={`inline-flex items-center rounded-full px-3 py-1 text-sm font-bold ring-1 ${s.chip}`}
            >
              {s.text}
            </span>
          ))}
        </div>
      )}
      <ul className="space-y-3">
        {rows.map((row, i) => {
          const { dot, label } = SIGNAL_COLORS[row.kind]
          return (
            <li key={i} className="flex items-start gap-3">
              <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${dot}`} />
              <div>
                <p className={`text-sm font-semibold ${label}`}>{row.label}</p>
                <p className="text-xs text-slate-500 leading-relaxed">{row.detail}</p>
              </div>
            </li>
          )
        })}
      </ul>
      <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-400">
        This summary draws on signals shown in detail below — price comps, listing age, maintenance and engine status, and key specs.
        Read each section for full context. Not an appraisal.
      </p>
    </div>
  )
}

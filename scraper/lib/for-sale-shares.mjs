/**
 * Find share offers hiding in the planes-for-sale feed.
 *
 * Owners on Barnstormers often file "1/4 share" or "partnership offered" ads
 * under the plane's type (Cessna, Mooney, ...) and not under Partnerships, so
 * the partnership category alone misses them. ingest.mjs already stores those
 * type categories in aircraft_for_sale; this picks the share offers out of them.
 * Pure functions, no network or DB.
 */

import { extractAircraft, extractAirport, extractMonthly, extractHourly } from './craigslist-partnerships.mjs'

const FRACTION = String.raw`(?:1\s?\/\s?\d{1,2}|½|⅓|¼|\d{1,2}\s?%|one[\s-](?:half|third|quarter|fourth|fifth|sixth)|half|quarter)`

/** The ad type the seller picked, which Barnstormers prints near the start. */
const LABEL = /\b(?:PARTNERSHIP|FRACTIONAL OWNERSHIP) OFFERED\b/

/** A stated piece of the plane: "1/4 share", "1/4 ownership share", "25% Mooney partnership". */
const STATED_SHARE = new RegExp(
  String.raw`(?<![\d-])${FRACTION}\s+(?:[\w-]+\s+){0,3}?(?:shares?|partnership|ownership|interest)\b`,
  'i',
)

/** The whole plane is for sale, but the owner would take a partner. */
const OPEN_TO_PARTNER = [
  /\b(?:looking for|seeking|open to|want(?:ing)?|need)\s+(?:[\w-]+\s+){0,3}?(?:co-?owners?|partners?)\b/i,
  /\bpartnership\s+(?:will be |would be |is |also )?(?:considered|possible|available|an option)\b/i,
  /\b(?:discuss|consider|open to|or)\s+(?:for\s+)?(?:a\s+)?partnership\b/i,
  /\bpartnership\s+opportunit(?:y|ies)\b/i,
  /\bsale\s+or\s+partner/i,
]

// Clubs sell memberships, not a piece of one plane. A passing mention is fine.
const CLUB = /\b(?:flying|flight|aero)\s+club\b/i
const CLUB_SHARE = /\b(?:share|membership|equity)\b.{0,60}\b(?:flying|flight|aero)\s+club\b|\b(?:flying|flight|aero)\s+club\s+(?:share|membership)\b/i
/** Things sold in the plane categories that are not planes. */
const NOT_A_PLANE = /\b(?:hang[ae]rs?\s+share|insulated\s+hang[ae]r|flight\s+schools|raffle|win\s+(?:an?|this)|closing\s+(?:the\s+)?business|partner\s+(?:to|or)\s+(?:build|buyer))\b/i

/**
 * @returns {'share' | 'open' | null} 'share' when the ad sells a piece of the
 * plane, 'open' when it sells the whole plane but invites a partner.
 */
export function shareOffer({ title, description }) {
  const t = title || ''
  const d = description || ''
  if (CLUB.test(t) || CLUB_SHARE.test(d) || NOT_A_PLANE.test(t) || NOT_A_PLANE.test(d)) return null
  if (LABEL.test(d) || STATED_SHARE.test(t) || STATED_SHARE.test(d)) return 'share'
  if (/\bshare\s+for\s+sale\b|^partnership\b/i.test(t)) return 'share'
  if (OPEN_TO_PARTNER.some((re) => re.test(t) || re.test(d))) return 'open'
  return null
}

/** Share size from the title first, since the body can mention other fractions. */
export function shareSize(title, description) {
  for (const text of [title || '', description || '']) {
    const m = text.match(new RegExp(String.raw`(?<![\d-])${FRACTION}(?![\d"”'])`, 'i'))
    if (!m) continue
    const f = m[0].toLowerCase().replace(/\s/g, '')
    if (/^(1\/2|½|50%|(one-?)?half)$/.test(f)) return '1/2'
    if (/^(1\/3|⅓|33%|one-?third)$/.test(f)) return '1/3'
    if (/^(1\/4|¼|25%|(one-?)?(quarter|fourth))$/.test(f)) return '1/4'
    return 'other'
  }
  return 'other'
}

// Barnstormers categories that name a kind of plane, not its maker.
const NOT_A_MAKE = new Set(['Experimental', 'Biplane', 'Antique-Classic', 'Amphibian', 'Float Plane'])

/**
 * One aircraft_for_sale row → partnership row fields, or null when the ad is not
 * a share offer. The caller stores it hidden, for review.
 */
export function partnershipFromForSale(ad, { isKnownAirport } = {}) {
  const kind = shareOffer(ad)
  if (!kind) return null
  const title = ad.title || ''
  const desc = ad.description || ''
  const text = `${title}\n${desc}`
  const found = extractAircraft(title, desc)
  const make = ad.make && !NOT_A_MAKE.has(ad.make) ? ad.make : found.make
  return {
    source: 'barnstormers-partnerships',
    source_id: ad.source_id,
    source_url: ad.source_url,
    title: title.slice(0, 240),
    description: desc || null,
    make,
    model: (found.make === make && found.model) || ad.model || null,
    year: ad.year ?? null,
    home_airport: isKnownAirport ? extractAirport(text, isKnownAirport) : null,
    share_type: kind === 'share' ? shareSize(title, desc) : 'other',
    // With an open offer the asking price is for the whole plane, not a buy-in.
    buy_in_price: kind === 'share' ? ad.asking_price ?? null : null,
    monthly_fixed: extractMonthly(text),
    // The column means wet, so a rate counts only when the ad calls it wet.
    hourly_wet: /\bwet\b/i.test(text) && !/\bdry\b/i.test(text) ? extractHourly(text) : null,
    city: ad.location?.split(',')[0]?.trim() || null,
    state: ad.state ?? null,
    images: Array.isArray(ad.images) ? ad.images : [],
  }
}

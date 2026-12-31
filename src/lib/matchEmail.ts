import type { Partnership, PartnershipSeeker } from '@/lib/types'
import { isCompatibleMatch } from './matching.ts'
import { isMemberPost } from './memberPosts.ts'

/**
 * Which pilot posts and partnerships are worth an unprompted email.
 *
 * The match counts on the site treat missing data as "could fit", which is fine
 * for browsing. An email has to earn its place, so this is stricter: distance is
 * always known, and a named model, twins and unmet ratings count.
 */

type Coord = { lat: number; lng: number }

export type MatchVerdict = {
  /** Straight-line statute miles between the two airports. */
  miles: number
  /** Reasons and open questions, worded for the pilot. */
  pilot: { why: string[]; check: string[] }
  /** The same, worded for the partnership's owner. */
  owner: { why: string[]; check: string[] }
}

/** Used when a pilot gave no travel distance. */
export const DEFAULT_MATCH_MILES = 100
/** Imported listings older than this are probably gone. */
const MAX_IMPORT_AGE_DAYS = 365
const MILES_PER_NM = 1.15078

const TWIN_OR_JET =
  /\b(baron|duchess|travel ?air|seneca|seminole|aztec|apache|navajo|cheyenne|chieftain|twin comanche|aerostar|skymaster|sf50|vision jet|da[- ]?42|da[- ]?62|3[134]0[a-z]?|33[67][a-z]?|4[012]\d[a-z]?|citation|king ?air)\b/i

export function milesBetween(a: Coord, b: Coord): number {
  const rad = Math.PI / 180
  const h =
    Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lng - a.lng) * rad) / 2) ** 2
  return 3958.8 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h))
}

const words = (s: string) =>
  s
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.replace(/^c(?=\d{3})/, ''))

/** "182" fits "182S" but not "1820"; "Bonanza" fits "V-Tail Bonanza". */
function modelFits(token: string, aircraft: string): boolean {
  const have = words(aircraft)
  return words(token).every((t) =>
    have.some((w) => w === t || (/\d$/.test(t) && w.startsWith(t) && !/^\d/.test(w.slice(t.length))))
  )
}

function wantedModels(seeker: PartnershipSeeker): string[] {
  const tokens = (seeker.preferred_models ?? '').split(/[,;/]| or /i).map((t) => t.trim()).filter(Boolean)
  return tokens.some((t) => /^(any|open|flexible)\b/i.test(t)) ? [] : tokens
}

/** Share sizes from the form, else the ones named in the post's own title. */
function wantedShares(seeker: PartnershipSeeker): string[] {
  if (seeker.preferred_share_types?.length) return seeker.preferred_share_types
  const title = seeker.title ?? ''
  const range = title.match(/1\/([234])\s*(?:to|-|–)\s*1\/([234])/)
  if (range) {
    const [lo, hi] = [Number(range[1]), Number(range[2])].sort()
    return ['1/2', '1/3', '1/4'].filter((s) => Number(s[2]) >= lo && Number(s[2]) <= hi)
  }
  return title.match(/\b1\/[234]\b/g) ?? []
}

/** Someone looking for a share, filed as if it were one on offer. "Partner
 *  wanted" is a real offer and stays. */
export function isWantedPost(title: string | null | undefined): boolean {
  return /^\s*wanted\b|\b(share|partnership|membership)\s+wanted\b|\bseeking\s+(?:(?!partners?\b|co-?owners?\b)\S+\s+){0,4}(share|partnership)\b/i.test(
    title ?? ''
  )
}

const usd = (n: number) => `$${Math.round(n).toLocaleString('en-US')}`
const monthYear = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' })

export function matchForEmail(
  seeker: PartnershipSeeker,
  p: Partnership,
  coords: Record<string, Coord>,
  now: Date = new Date()
): MatchVerdict | null {
  // Only members' own pilot posts. Demo pilots are nobody to email or meet.
  if (!isMemberPost(seeker)) return null
  const imported = !!p.source_url
  if (!imported && !isMemberPost(p)) return null
  const email = (s: string | null) => (s ?? '').trim().toLowerCase()
  if (p.poster_id && p.poster_id === seeker.poster_id) return null
  if (email(p.contact_email) && email(p.contact_email) === email(seeker.contact_email)) return null

  if (!p.make || /^unknown$/i.test(p.make) || isWantedPost(p.title)) return null
  const postedAt = p.posted_at ?? p.created_at
  if (imported && now.getTime() - Date.parse(postedAt) > MAX_IMPORT_AGE_DAYS * 86_400_000) return null

  // Share type is checked below, where "other" means unknown instead of a no.
  if (!isCompatibleMatch({ ...seeker, preferred_share_types: null }, p)) return null
  if (p.ratings_required?.length && !seeker.ratings_held?.length) return null

  const plane = `${p.make} ${p.model ?? ''}`
  if (seeker.aircraft_category === 'sel' && TWIN_OR_JET.test(p.model ?? '')) return null
  const models = wantedModels(seeker)
  const model = models.find((m) => modelFits(m, plane))
  if (models.length && !model) return null
  if (p.year != null) {
    if (seeker.min_year != null && p.year < seeker.min_year) return null
    if (seeker.max_year != null && p.year > seeker.max_year) return null
  }
  const shares = wantedShares(seeker)
  const shareKnown = p.share_type !== 'other'
  if (shares.length && shareKnown && !shares.includes(p.share_type)) return null

  const there = coords[(p.home_airport ?? '').toUpperCase()]
  const bases = [seeker.home_airport, ...(seeker.additional_airports ?? [])]
    .filter(Boolean)
    .map((c) => ({ icao: c.toUpperCase(), at: coords[c.toUpperCase()] }))
    .filter((b) => b.at)
  if (!there || !bases.length) return null
  const near = bases
    .map((b) => ({ icao: b.icao, miles: milesBetween(b.at, there) }))
    .sort((a, b) => a.miles - b.miles)[0]
  const limit = seeker.willing_to_travel_nm != null ? seeker.willing_to_travel_nm * MILES_PER_NM : DEFAULT_MATCH_MILES
  if (near.miles > limit) return null

  const v: MatchVerdict = { miles: near.miles, pilot: { why: [], check: [] }, owner: { why: [], check: [] } }
  const mi = Math.round(near.miles)
  const away = mi < 1 ? 'Same airport' : `About ${mi} mile${mi === 1 ? '' : 's'}`
  v.pilot.why.push(mi < 1 ? `Based at ${near.icao}, your airport` : `${away} from ${near.icao}`)
  v.owner.why.push(mi < 1 ? `Based at ${p.home_airport}, your airport` : `${away} from ${p.home_airport}`)

  const make = seeker.preferred_makes?.length ? p.make : null
  const named = model ?? make
  if (named) {
    v.pilot.why.push(`You asked for a ${named}`)
    v.owner.why.push(`Asked for a ${named}`)
  }
  if (shares.length && shareKnown) {
    v.pilot.why.push(`${p.share_type} share, a size you asked for`)
    v.owner.why.push(`Asked for a ${p.share_type} share`)
  }
  if (p.buy_in_price != null && seeker.max_buy_in != null) {
    v.pilot.why.push(`Within your ${usd(seeker.max_buy_in)} budget`)
    v.owner.why.push(`Budget of ${usd(seeker.max_buy_in)} covers your buy-in`)
  }
  if (p.min_hours != null && seeker.total_hours != null) {
    v.pilot.why.push(`Asks for ${p.min_hours} hours, and you have ${seeker.total_hours}`)
    v.owner.why.push(`Has ${seeker.total_hours} hours, and you ask for ${p.min_hours}`)
  }

  if (p.buy_in_price == null) {
    v.pilot.check.push('No buy-in price is listed')
    if (seeker.max_buy_in != null) v.owner.check.push(`Budget is ${usd(seeker.max_buy_in)}`)
  } else if (seeker.max_buy_in == null) {
    v.owner.check.push('No budget is listed')
  }
  if (shares.length && !shareKnown) {
    v.pilot.check.push('The share size is not listed')
    v.owner.check.push(`Asked for a ${shares.join(' or ')} share`)
  }
  if (p.min_hours != null && seeker.total_hours == null) {
    v.pilot.check.push(`Asks for ${p.min_hours} hours, and your post doesn’t list yours`)
    v.owner.check.push('Total hours are not listed')
  }
  if (imported) {
    v.pilot.check.push(`Found on another site in ${monthYear(postedAt)}, so ask if it’s still available`)
  }
  return v
}

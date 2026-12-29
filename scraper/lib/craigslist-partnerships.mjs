// Craigslist aviation → partnership rows. Pure parsing, no network or DB, so it
// can be exercised against saved HTML.
//
// Craigslist's search page is a JS app, but the server still ships the first
// page of results twice in the HTML for no-JS clients: an
// <li class="cl-static-search-result"> list and a JSON-LD ItemList. We read the
// list (it carries the posting URL) and then open each posting, where the body
// text lives. No browser, no Unlocker.

import { decode, stripTags, extractYear } from './ingest-core.mjs'

/**
 * Metro subdomains to search. One request each per run, so keep this to places
 * with real GA activity rather than every Craigslist site.
 */
export const CRAIGSLIST_METROS = [
  'sfbay', 'sacramento', 'losangeles', 'orangecounty', 'sandiego', 'inlandempire',
  'fresno', 'seattle', 'portland', 'boise', 'reno', 'lasvegas', 'phoenix', 'tucson',
  'saltlakecity', 'denver', 'cosprings', 'albuquerque', 'dallas', 'houston',
  'austin', 'sanantonio', 'oklahomacity', 'kansascity', 'stlouis', 'minneapolis',
  'chicago', 'milwaukee', 'detroit', 'indianapolis', 'columbus', 'cleveland',
  'nashville', 'atlanta', 'charlotte', 'raleigh', 'orlando', 'tampa', 'miami',
  'jacksonville', 'washingtondc', 'baltimore', 'philadelphia', 'newjersey',
  'newyork', 'longisland', 'boston', 'anchorage',
]

/** One OR-query per metro instead of one request per phrase. */
export const CRAIGSLIST_QUERY =
  'partnership|partner|share|"flying club"|co-ownership|"co-owner"|leaseback|"dry lease"'

export function craigslistSearchUrl(metro) {
  return `https://${metro}.craigslist.org/search/ava?query=${encodeURIComponent(CRAIGSLIST_QUERY)}`
}

/** Seeker ads belong on /partnerships/seeking, not in the listings feed. */
const WANTED = /\b(wanted|wtb|iso|in search of|looking\s+(for|to)|seeking)\b/i

/** The search matches the whole posting, so "share" also finds "share the ramp fee". */
const RELEVANT =
  /\b(partner(ship)?s?|co-?own(er|ership)?s?|flying\s+club|club\s+(share|membership)|equity\s+share|leaseback|dry\s+lease|non-?equity|(1\/[2-9]|half|third|quarter|fifth|sixth)\s+(share|interest|ownership)|shares?\s+(available|for\s+sale|in)|membership)\b/i

/** Result links from a search page: [{ url, title }]. */
export function parseCraigslistSearch(html) {
  const out = []
  const seen = new Set()
  const re = /<li class="cl-static-search-result"[^>]*>\s*<a href="([^"]+)"[\s\S]*?<div class="title">([\s\S]*?)<\/div>/g
  for (const m of html.matchAll(re)) {
    const url = decode(m[1]).split('?')[0]
    const title = decode(stripTags(m[2])).replace(/\s+/g, ' ').trim()
    if (!url || seen.has(url) || !title) continue
    seen.add(url)
    out.push({ url, title })
  }
  return out
}

export function isWantedAd(title) {
  return WANTED.test(title || '')
}

function money(s) {
  const n = parseInt(String(s).replace(/[,\s]/g, ''), 10)
  if (!Number.isFinite(n)) return null
  return /k$/i.test(String(s).trim()) ? n * 1000 : n
}

/** "$175 monthly dues", "$250/mo" → 175. Only believes modest figures. */
export function extractMonthly(text) {
  const m =
    text.match(/\$\s?(\d{2,4})\s*(?:\/|per|a)?\s*(?:mo\b|month)/i) ||
    text.match(/\$\s?(\d{2,4})\s+monthly/i) ||
    text.match(/monthly\s+(?:dues|fee|fixed|cost)s?[^$\d]{0,20}\$\s?(\d{2,4})/i)
  const n = m ? money(m[1]) : null
  return n && n >= 25 && n <= 5000 ? n : null
}

/** "$40/hour dry", "$120 per hr wet" → 40 / 120. */
export function extractHourly(text) {
  const m = text.match(/\$\s?(\d{2,3})\s*(?:\/|per|an)?\s*(?:hr\b|hour)/i)
  const n = m ? money(m[1]) : null
  return n && n >= 15 && n <= 900 ? n : null
}

/** "$15K buy in", "buy-in $15,000", "1/4 share $22,500". Falls back to the ad's price. */
export function extractBuyIn(text, adPrice) {
  const m =
    text.match(/\$\s?(\d{1,3}(?:,\d{3})+|\d{1,3}\s?k|\d{4,7})\s*(?:buy[\s-]?in|per\s+share|share)/i) ||
    text.match(/(?:buy[\s-]?in|share\s+price|per\s+share)[^$\d]{0,25}\$\s?(\d{1,3}(?:,\d{3})+|\d{1,3}\s?k|\d{4,7})/i)
  const n = m ? money(m[1].replace(/\s/g, '')) : null
  if (n && n >= 500 && n <= 5_000_000) return n
  return adPrice && adPrice >= 500 ? adPrice : null
}

/**
 * Home airport from the ad text. An explicit K-prefixed ICAO wins; otherwise a
 * bare three-letter id is accepted only right after "at / based at / out of /
 * hangared at", and only if the caller knows it (`isKnownAirport`), so ordinary
 * capitalised words are never promoted to airports.
 */
export function extractAirport(text, isKnownAirport = () => true) {
  for (const m of text.matchAll(/\bK[A-Z0-9]{3}\b/g)) {
    if (isKnownAirport(m[0])) return m[0]
  }
  const re = /\b(?:based\s+(?:at|in|out\s+of)|hangar(?:ed)?\s+(?:at|in)|tied?\s*down\s+at|out\s+of|located\s+at|at)\s+([A-Z][A-Z0-9]{2})\b(?:\s+airport)?/g
  for (const m of text.matchAll(re)) {
    const icao = `K${m[1]}`
    if (isKnownAirport(icao)) return icao
  }
  return null
}

function shareType(text) {
  const t = text.toLowerCase()
  if (/(1\/2|½|\bhalf\b|50%)/.test(t)) return '1/2'
  if (/(1\/3|⅓|\bthird\b)/.test(t)) return '1/3'
  if (/(1\/4|¼|\bquarter\b|25%)/.test(t)) return '1/4'
  if (/leaseback/.test(t)) return 'leaseback'
  if (/dry\s*lease/.test(t)) return 'dry_lease'
  return 'other'
}

// "172", "PA-28-181", "SR22" and friends → { make, model }. Order matters:
// specific patterns first.
const MODEL_PATTERNS = [
  [/\b(?:cessna|c-?)\s?-?(1[2-9]\d[A-Z]{0,2}|2[01]\d[A-Z]{0,2}|3[0-4]\d[A-Z]?)\b/i, 'Cessna', (m) => m[1].toUpperCase()],
  [/\b(sky(?:hawk|lane|lark|catcher)|cardinal|centurion|stationair)\b/i, 'Cessna', (m) => cap(m[1])],
  [/\b(PA-?\d{2}(?:-\d{3})?[A-Z]?)\b/i, 'Piper', (m) => m[1].toUpperCase().replace(/^PA(\d)/, 'PA-$1')],
  [/\b(cherokee(?:\s+(?:six|140|180|235))?|archer(?:\s+I{1,3})?|warrior|arrow|dakota|saratoga|lance|comanche|seneca|aztec|cub|tomahawk)\b/i, 'Piper', (m) => cap(m[1])],
  [/\b(SR-?2[02]T?|SF50)\b/i, 'Cirrus', (m) => m[1].toUpperCase().replace('-', '')],
  [/\b(bonanza|baron|debonair|musketeer|sundowner|sierra|skipper|[AVFG]?3[356][A-Z]?\s+bonanza)\b/i, 'Beechcraft', (m) => cap(m[1])],
  [/\b(M20[A-Z]?|ovation|acclaim|bravo)\b/i, 'Mooney', (m) => (/^m20/i.test(m[1]) ? m[1].toUpperCase() : cap(m[1]))],
  [/\b(DA-?[24][02](?:NG)?)\b/i, 'Diamond', (m) => m[1].toUpperCase().replace('-', '')],
  [/\b(RV-?\d{1,2}A?)\b/i, "Van's", (m) => m[1].toUpperCase().replace(/^RV(\d)/, 'RV-$1')],
  [/\b(AA-?[15][A-Z]?|tiger|cheetah|traveler|yankee)\b/i, 'Grumman', (m) => (/^aa/i.test(m[1]) ? m[1].toUpperCase() : cap(m[1]))],
  [/\b(citabria|decathlon|scout)\b/i, 'American Champion', (m) => cap(m[1])],
  [/\b(husky|pitts(?:\s+S-?\d[A-Z]?)?)\b/i, 'Aviat', (m) => cap(m[1])],
]
const BARE_MAKES = ['Cessna', 'Piper', 'Cirrus', 'Beechcraft', 'Mooney', 'Diamond', 'Grumman', 'Maule', 'Bellanca', 'Aeronca', 'Luscombe', 'Taylorcraft', 'Stinson', 'Ercoupe']

function cap(s) {
  return s.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
}

/** Best-effort aircraft from free text; title is searched before the body. */
export function extractAircraft(title, body) {
  for (const text of [title, body]) {
    for (const [re, make, model] of MODEL_PATTERNS) {
      const m = text.match(re)
      if (m) return { make, model: model(m) }
    }
  }
  const all = `${title} ${body}`
  if (/\bbeech\b/i.test(all)) return { make: 'Beechcraft', model: null }
  for (const make of BARE_MAKES) {
    if (new RegExp(`\\b${make}\\b`, 'i').test(all)) return { make, model: null }
  }
  return { make: null, model: null }
}

/**
 * A posting page → partnership row fields, or null when the ad is not a
 * partnership/club/lease offer (a seeker ad, or a keyword false positive).
 */
export function parseCraigslistPosting(html, { url, isKnownAirport } = {}) {
  const title = decode(stripTags((html.match(/id="titletextonly">([\s\S]*?)<\/span>/) || [])[1] || ''))
    .replace(/\s+/g, ' ')
    .trim()
  const bodyHtml = (html.match(/<section id="postingbody">([\s\S]*?)<\/section>/) || [])[1] || ''
  const body = decode(
    stripTags(bodyHtml.replace(/<div class="print-information[\s\S]*?<\/div>\s*<\/div>/, '').replace(/<br\s*\/?>/gi, '\n')),
  )
    .replace(/QR Code Link to This Post/i, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*/g, '\n')
    .trim()
  if (!title) return null
  if (isWantedAd(title) || isWantedAd(body.slice(0, 160))) return null
  const text = `${title}\n${body}`
  const { make, model } = extractAircraft(title, body)
  // A share keyword in the title is enough. In the body alone it is not: parts
  // ads say "made in partnership with…" and "before the partnership split up",
  // so a body match only counts when the ad also names an aircraft.
  if (!RELEVANT.test(title) && !(RELEVANT.test(body) && make)) return null

  const postId = (html.match(/post id:\s*(\d+)/i) || [])[1] || null
  const canonical = (html.match(/<link rel="canonical" href="([^"]+)"/) || [])[1] || url
  const sourceId = postId || (canonical || '').split('/').filter(Boolean).pop()
  if (!sourceId) return null

  const adPrice = money(((html.match(/<span class="price">\s*\$([\d,]+)/) || [])[1]) || '')
  let ld = {}
  try {
    ld = JSON.parse((html.match(/id="ld_posting_data"[^>]*>([\s\S]*?)<\/script>/) || [])[1] || '{}')
  } catch {}
  const addr = ld?.offers?.availableAtOrFrom?.address || {}
  const images = Array.isArray(ld.image) ? ld.image : ld.image ? [ld.image] : []
  const posted = (html.match(/<time class="date timeago" datetime="([^"]+)"/) || [])[1] || null

  return {
    source: 'craigslist-partnerships',
    source_id: sourceId,
    source_url: canonical,
    title: title.slice(0, 240),
    description: body.slice(0, 1500) || null,
    make,
    model,
    year: extractYear(title, body),
    home_airport: extractAirport(text, isKnownAirport),
    // The title states the share on offer; the body often lists other fractions.
    share_type: shareType(title) !== 'other' ? shareType(title) : shareType(body),
    buy_in_price: extractBuyIn(text, adPrice),
    monthly_fixed: extractMonthly(text),
    hourly_wet: extractHourly(text),
    city: addr.addressLocality || null,
    state: addr.addressRegion || null,
    images: images.map((u) => u.replace('_600x450.', '_1200x900.')),
    posted_at: posted,
  }
}

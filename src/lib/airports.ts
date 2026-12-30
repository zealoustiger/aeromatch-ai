import { radiusBox } from '@/lib/radiusBox'
import { createPublicSupabaseClient } from './supabase-public'

export function haversineNm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 3440.065 // Earth radius in nautical miles
  const dLat = ((lat2 - lat1) * Math.PI) / 180
  const dLng = ((lng2 - lng1) * Math.PI) / 180
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a))
}

const MILES_PER_NM = 1.15078
const AIRPORT_PAGE = 1000
const MAX_AIRPORT_CODES = 300

/**
 * Returns ICAO codes of all airports within `radiusMiles` statute miles of `homeIcao`.
 * Always includes `homeIcao` itself even if not in the airports table. Past 300
 * codes, only airports with an active partnership or pilot listing are returned.
 */
export async function getAirportsWithinRadius(
  homeIcao: string,
  radiusMiles: number
): Promise<string[]> {
  const supabase = await createPublicSupabaseClient()

  const { data: home } = await supabase
    .from('airports')
    .select('lat, lng')
    .eq('icao', homeIcao.toUpperCase())
    .single()

  if (!home) return [homeIcao.toUpperCase()]

  const radiusNm = radiusMiles / MILES_PER_NM

  // The airports table holds ~17k rows and Supabase returns at most 1,000 per
  // request, so reading it unscoped silently dropped most nearby fields. Ask only
  // for a box around home, then page through it.
  const box = radiusBox(home.lat, home.lng, radiusNm)
  const all: { icao: string; lat: number; lng: number }[] = []
  for (let from = 0; ; from += AIRPORT_PAGE) {
    let query = supabase
      .from('airports')
      .select('icao, lat, lng')
      .gte('lat', box.minLat)
      .lte('lat', box.maxLat)
    if (box.minLng != null && box.maxLng != null) {
      query = query.gte('lng', box.minLng).lte('lng', box.maxLng)
    }
    const { data } = await query.order('icao').range(from, from + AIRPORT_PAGE - 1)
    all.push(...(data ?? []))
    if (!data || data.length < AIRPORT_PAGE) break
  }

  const nearby = all
    .filter((a) => haversineNm(home.lat, home.lng, a.lat, a.lng) <= radiusNm)
    .map((a) => a.icao)

  if (!nearby.includes(homeIcao.toUpperCase())) nearby.push(homeIcao.toUpperCase())
  return nearby.length > MAX_AIRPORT_CODES ? keepAirportsWithListings(nearby, homeIcao.toUpperCase()) : nearby
}

/**
 * Callers put these codes in a query string, and a 200-mile radius can hold
 * thousands of them, more than a URL can carry. For long lists keep only the
 * airports an active partnership or pilot listing uses; the rest can't match.
 */
async function keepAirportsWithListings(codes: string[], home: string): Promise<string[]> {
  const supabase = await createPublicSupabaseClient()
  const [parts, seekers] = await Promise.all([
    supabase.from('partnerships').select('home_airport').eq('status', 'active').limit(1000),
    // `*` because additional_airports may be missing on an older schema.
    supabase.from('partnership_seekers').select('*').eq('status', 'active').limit(1000),
  ])
  const used = new Set<string>([home])
  for (const r of parts.data ?? []) if (r.home_airport) used.add(String(r.home_airport).toUpperCase())
  for (const r of seekers.data ?? []) {
    if (r.home_airport) used.add(String(r.home_airport).toUpperCase())
    for (const a of (r.additional_airports as string[] | null) ?? []) used.add(a.toUpperCase())
  }
  return codes.filter((c) => used.has(c))
}

/**
 * Batched ICAO → lat/lng lookup against the seeded FAA `airports` table.
 * Codes that don't exist in the table are simply absent from the result (no
 * fabricated coordinates) — callers should drop anything not present.
 */
export async function resolveAirportCoords(
  icaos: string[]
): Promise<Record<string, { lat: number; lng: number }>> {
  const unique = Array.from(new Set(icaos.map((c) => c.trim().toUpperCase()))).filter(Boolean)
  if (unique.length === 0) return {}

  const supabase = await createPublicSupabaseClient()
  const { data } = await supabase.from('airports').select('icao, lat, lng').in('icao', unique)

  const out: Record<string, { lat: number; lng: number }> = {}
  for (const a of data ?? []) {
    out[a.icao] = { lat: a.lat, lng: a.lng }
  }
  return out
}

const AIRPORT_TYPE_RANK: Record<string, number> = {
  large_airport: 3,
  medium_airport: 2,
  small_airport: 1,
  heliport: 0,
}

/**
 * Approximate lat/lng for a free-text "City, ST" aircraft-listing location, by
 * matching city+state (case-insensitive) against the seeded FAA `airports`
 * table. Unlike `resolveAirportCoords`, `aircraft_for_sale` has no ICAO column
 * to join on — this is a coarser, city-level approximation, not the exact
 * field the aircraft sits at. When a city has multiple airports, prefers the
 * largest type (`large_airport` > `medium_airport` > `small_airport` >
 * `heliport`) for a stable pin. A city/state with no matching row is simply
 * absent from the result — no fabricated coordinates; callers must drop it.
 * Keyed by `"city|state"` (both lowercased) so callers can look up their own
 * parsed city/state pairs.
 */
export async function resolveLocationCoords(
  pairs: { city: string; state: string }[]
): Promise<Record<string, { lat: number; lng: number }>> {
  const states = Array.from(new Set(pairs.map((p) => p.state.trim().toUpperCase()))).filter(Boolean)
  if (states.length === 0) return {}

  const supabase = await createPublicSupabaseClient()
  const { data } = await supabase
    .from('airports')
    .select('city, state, lat, lng, type')
    .in('state', states)

  const best = new Map<string, { lat: number; lng: number; rank: number }>()
  for (const a of data ?? []) {
    if (!a.city || !a.state) continue
    const key = `${a.city.trim().toLowerCase()}|${a.state.trim().toLowerCase()}`
    const rank = AIRPORT_TYPE_RANK[a.type ?? ''] ?? 0
    const existing = best.get(key)
    if (!existing || rank > existing.rank) {
      best.set(key, { lat: a.lat, lng: a.lng, rank })
    }
  }

  const out: Record<string, { lat: number; lng: number }> = {}
  for (const p of pairs) {
    const key = `${p.city.trim().toLowerCase()}|${p.state.trim().toLowerCase()}`
    const match = best.get(key)
    if (match) out[key] = { lat: match.lat, lng: match.lng }
  }
  return out
}

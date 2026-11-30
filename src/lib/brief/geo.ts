/** Small-sphere geometry + weather math for the flight brief. No imports. */
import type { Cloud, FlightCategory, ProfilePoint } from './types.ts'

const R_NM = 3440.065
const rad = (d: number) => (d * Math.PI) / 180
const deg = (r: number) => (r * 180) / Math.PI

export type LatLon = { lat: number; lon: number }

export function distanceNm(a: LatLon, b: LatLon): number {
  const dLat = rad(b.lat - a.lat)
  const dLon = rad(b.lon - a.lon)
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(h)))
}

export function bearingTrue(a: LatLon, b: LatLon): number {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat))
  const x =
    Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) -
    Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon))
  return (deg(Math.atan2(y, x)) + 360) % 360
}

/** Point `fraction` (0–1) of the way along the great circle a→b. */
export function interpolate(a: LatLon, b: LatLon, fraction: number): LatLon {
  const d = distanceNm(a, b) / R_NM
  if (d === 0) return { ...a }
  const A = Math.sin((1 - fraction) * d) / Math.sin(d)
  const B = Math.sin(fraction * d) / Math.sin(d)
  const x = A * Math.cos(rad(a.lat)) * Math.cos(rad(a.lon)) + B * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon))
  const y = A * Math.cos(rad(a.lat)) * Math.sin(rad(a.lon)) + B * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon))
  const z = A * Math.sin(rad(a.lat)) + B * Math.sin(rad(b.lat))
  return { lat: deg(Math.atan2(z, Math.sqrt(x * x + y * y))), lon: deg(Math.atan2(y, x)) }
}

/** Where `p` sits relative to the track a→b: distance along it and off it. */
export function trackPosition(a: LatLon, b: LatLon, p: LatLon): { alongNm: number; offNm: number } {
  const total = distanceNm(a, b)
  const d13 = distanceNm(a, p) / R_NM
  const t13 = rad(bearingTrue(a, p))
  const t12 = rad(bearingTrue(a, b))
  const xt = Math.asin(Math.sin(d13) * Math.sin(t13 - t12))
  let along = Math.acos(Math.min(1, Math.max(-1, Math.cos(d13) / Math.cos(xt)))) * R_NM
  // Behind the departure point: acos can't tell, the bearing can.
  if (Math.cos(t13 - t12) < 0) along = -along
  const offNm = Math.abs(xt) * R_NM
  if (along < 0) return { alongNm: 0, offNm: distanceNm(a, p) }
  if (along > total) return { alongNm: total, offNm: distanceNm(b, p) }
  return { alongNm: along, offNm }
}

export function pointInPolygon(p: LatLon, poly: LatLon[]): boolean {
  let inside = false
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]
    const b = poly[j]
    if (a.lat > p.lat !== b.lat > p.lat && p.lon < ((b.lon - a.lon) * (p.lat - a.lat)) / (b.lat - a.lat) + a.lon) {
      inside = !inside
    }
  }
  return inside
}

/** Headwind (+) / crosswind (absolute) for a wind against a heading, both true. */
export function windComponents(windDir: number, windKt: number, headingTrue: number) {
  const a = rad(windDir - headingTrue)
  return { headwind: windKt * Math.cos(a), crosswind: Math.abs(windKt * Math.sin(a)) }
}

export function ceilingOf(clouds: Cloud[]): number | null {
  const bases = clouds
    .filter((c) => ['BKN', 'OVC', 'OVX', 'VV'].includes(c.cover) && c.baseFt != null)
    .map((c) => c.baseFt as number)
  return bases.length ? Math.min(...bases) : null
}

export function flightCategory(ceilingFt: number | null, visSm: number | null): FlightCategory {
  if (ceilingFt == null && visSm == null) return 'UNKN'
  const c = ceilingFt ?? 99999
  const v = visSm ?? 99
  if (c < 500 || v < 1) return 'LIFR'
  if (c < 1000 || v < 3) return 'IFR'
  if (c <= 3000 || v <= 5) return 'MVFR'
  return 'VFR'
}

/** Linear interpolation over the flight path profile. */
export function profileAt(profile: ProfilePoint[], nm: number): { altFt: number; timeMs: number } {
  if (profile.length === 0) return { altFt: 0, timeMs: 0 }
  if (nm <= profile[0].nm) return { altFt: profile[0].altFt, timeMs: profile[0].timeMs }
  for (let i = 1; i < profile.length; i++) {
    const a = profile[i - 1]
    const b = profile[i]
    if (nm <= b.nm) {
      const f = b.nm === a.nm ? 0 : (nm - a.nm) / (b.nm - a.nm)
      return { altFt: a.altFt + f * (b.altFt - a.altFt), timeMs: a.timeMs + f * (b.timeMs - a.timeMs) }
    }
  }
  const last = profile[profile.length - 1]
  return { altFt: last.altFt, timeMs: last.timeMs }
}

/** Density altitude (ft) from field elevation, temperature and altimeter (inHg). */
export function densityAltitudeFt(elevFt: number, tempC: number, altimInHg = 29.92): number {
  const pressureAlt = elevFt + (29.92 - altimInHg) * 1000
  const isa = 15 - 2 * (pressureAlt / 1000)
  return Math.round(pressureAlt + 120 * (tempC - isa))
}

/**
 * Sunrise/sunset (ms, UTC) for the UTC day containing `ms` — NOAA's simplified
 * solar position. Good to a couple of minutes, which is all "is it night at
 * arrival" needs. Returns nulls in polar day/night.
 */
export function sunTimes(ms: number, lat: number, lon: number): { sunriseMs: number | null; sunsetMs: number | null } {
  const dayStart = Math.floor(ms / 86400000) * 86400000
  const n = dayStart / 86400000 + 2440587.5 - 2451545.0 + 0.5 // days since J2000 at 12:00 UTC
  const Jstar = n - lon / 360
  const M = rad((357.5291 + 0.98560028 * Jstar) % 360)
  const C = 1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M)
  const lambda = rad((deg(M) + C + 180 + 102.9372) % 360)
  const Jtransit = 2451545.0 + Jstar + 0.0053 * Math.sin(M) - 0.0069 * Math.sin(2 * lambda)
  const decl = Math.asin(Math.sin(lambda) * Math.sin(rad(23.44)))
  const cosH = (Math.sin(rad(-0.833)) - Math.sin(rad(lat)) * Math.sin(decl)) / (Math.cos(rad(lat)) * Math.cos(decl))
  if (cosH < -1 || cosH > 1) return { sunriseMs: null, sunsetMs: null }
  const H = deg(Math.acos(cosH)) / 360
  const toMs = (jd: number) => (jd - 2440587.5) * 86400000
  return { sunriseMs: toMs(Jtransit - H), sunsetMs: toMs(Jtransit + H) }
}

/** Night for logging/currency purposes: end of evening civil twilight ≈ sunset + 30 min. */
export function isNight(ms: number, lat: number, lon: number): boolean {
  // Check the solar day whose transit is nearest `ms` (handles UTC date wrap for US longitudes).
  for (const shift of [0, -86400000, 86400000]) {
    const { sunriseMs, sunsetMs } = sunTimes(ms + shift, lat, lon)
    if (sunriseMs == null || sunsetMs == null) continue
    if (ms >= sunriseMs - 30 * 60000 && ms <= sunsetMs + 30 * 60000) return false
  }
  return true
}

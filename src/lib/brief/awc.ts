/**
 * Aviation Weather Center (aviationweather.gov) client + route enrichment.
 * Free, keyless, US-government data. Used by BOTH sources: ForeFlight briefs
 * get their METARs/TAFs/advisories from here too, because ForeFlight's
 * markdown briefing does not label TAFs with a station id.
 */
import type { Advisory, AirportInfo, BriefData, Cloud, Pirep, Station, TafPeriod, WxObs } from './types.ts'
import { ceilingOf, flightCategory, interpolate, pointInPolygon, profileAt, trackPosition } from './geo.ts'
import type { LatLon } from './geo.ts'

const BASE = 'https://aviationweather.gov/api/data'
const M_TO_FT = 3.28084

async function getJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${BASE}/${path}`, {
      headers: { 'user-agent': 'ClubHanger flight brief (clubhanger.com)', accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
      cache: 'no-store',
    })
    if (!res.ok || res.status === 204) return null
    const text = await res.text()
    return text.trim() ? (JSON.parse(text) as T) : null
  } catch {
    return null
  }
}

const num = (v: unknown): number | null => {
  if (v == null || v === '') return null
  const n = typeof v === 'number' ? v : parseFloat(String(v))
  return Number.isFinite(n) ? n : null
}
/** AWC visibility: number, or "6+" / "10+" strings. */
const vis = (v: unknown): number | null => (typeof v === 'string' ? num(v.replace('+', '')) : num(v))
const clouds = (c: unknown): Cloud[] =>
  Array.isArray(c) ? c.map((x) => ({ cover: String(x.cover ?? ''), baseFt: num(x.base) })) : []

function obs(src: Record<string, unknown>, raw?: string): WxObs {
  const cl = clouds(src.clouds)
  // Vertical visibility is an indefinite ceiling.
  if (num(src.vertVis) != null) cl.push({ cover: 'VV', baseFt: (num(src.vertVis) as number) * 100 })
  const ceilingFt = ceilingOf(cl)
  const visSm = vis(src.visib)
  return {
    windDir: typeof src.wdir === 'number' ? src.wdir : null,
    windKt: num(src.wspd),
    gustKt: num(src.wgst),
    visSm,
    clouds: cl,
    ceilingFt,
    wx: src.wxString ? String(src.wxString) : null,
    tempC: num(src.temp),
    dewC: num(src.dewp),
    cat: flightCategory(ceilingFt, visSm),
    shear:
      num(src.wshearHgt) != null && num(src.wshearSpd) != null
        ? { hgtFt: shearHeightFt(num(src.wshearHgt) as number), dir: num(src.wshearDir) ?? 0, kt: num(src.wshearSpd) as number }
        : null,
    raw,
  }
}

/**
 * The Aviation Weather Center keys US airports by a four-letter id, so an FAA
 * id like O22 (Columbia) is KO22 there. ForeFlight uses the FAA id.
 */
export const awcId = (id: string) => (/^[A-Z0-9]{3}$/i.test(id.trim()) ? `K${id.trim().toUpperCase()}` : id.trim().toUpperCase())
/** Same airport, whichever of the two id forms each side uses. */
export const sameAirport = (a: string, b: string) => awcId(a) === awcId(b)

type RawMetar = Record<string, unknown> & { icaoId: string; lat: number; lon: number }
type RawTaf = Record<string, unknown> & { icaoId: string; fcsts: Record<string, unknown>[] }

export async function fetchMetars(q: { ids: string[] } | { bbox: [number, number, number, number] }): Promise<RawMetar[]> {
  const param = 'ids' in q ? `ids=${q.ids.map(awcId).join(',')}` : `bbox=${q.bbox.map((n) => n.toFixed(2)).join(',')}`
  return (await getJson<RawMetar[]>(`metar?${param}&format=json`)) ?? []
}

export async function fetchTafs(ids: string[]): Promise<RawTaf[]> {
  if (!ids.length) return []
  return (await getJson<RawTaf[]>(`taf?ids=${ids.map(awcId).join(',')}&format=json`)) ?? []
}

export async function fetchAirport(id: string): Promise<AirportInfo | null> {
  const rows = await getJson<Record<string, unknown>[]>(`airport?ids=${encodeURIComponent(awcId(id))}&format=json`)
  const a = rows?.[0]
  if (!a || num(a.lat) == null || num(a.lon) == null) return null
  const runways = Array.isArray(a.runways)
    ? (a.runways as Record<string, unknown>[]).map((r) => {
        const [len, wid] = String(r.dimension ?? '').split('x').map((n) => num(n))
        return { id: String(r.id ?? ''), lengthFt: len ?? null, widthFt: wid ?? null, headingTrue: num(r.alignment) }
      })
    : []
  return {
    id: String(a.icaoId || a.faaId || id).toUpperCase(),
    name: String(a.name ?? id).trim(),
    lat: num(a.lat) as number,
    lon: num(a.lon) as number,
    elevFt: num(a.elev) != null ? Math.round((num(a.elev) as number) * M_TO_FT) : null,
    runways,
  }
}

function toTafPeriods(t: RawTaf): TafPeriod[] {
  return (t.fcsts ?? []).map((f) => ({
    ...obs(f),
    fromMs: (num(f.timeFrom) ?? 0) * 1000,
    toMs: (num(f.timeTo) ?? 0) * 1000,
    change: f.fcstChange ? String(f.fcstChange) : null,
    prob: num(f.probability),
  }))
}

/** Points every ~`stepNm` along the direct track, including both ends. */
export function samplePoints(a: LatLon, b: LatLon, totalNm: number, stepNm = 15): (LatLon & { nm: number })[] {
  const n = Math.max(2, Math.ceil(totalNm / stepNm))
  return Array.from({ length: n + 1 }, (_, i) => ({ ...interpolate(a, b, i / n), nm: (totalNm * i) / n }))
}

/**
 * Attach METAR + TAF for the route's stations. `ids` (ForeFlight path) names
 * the stations to use; otherwise every reporting station within `corridorNm`
 * of the direct track is used.
 */
export async function loadStations(
  data: Pick<BriefData, 'dep' | 'dest' | 'profile' | 'distanceNm'>,
  a: LatLon,
  b: LatLon,
  opts: { ids?: string[]; corridorNm?: number } = {}
): Promise<Station[]> {
  const corridor = opts.corridorNm ?? 25
  const pad = corridor / 50
  let metars: RawMetar[]
  if (opts.ids?.length) {
    metars = await fetchMetars({ ids: opts.ids })
  } else {
    const [box, ends] = await Promise.all([
      fetchMetars({
        bbox: [Math.min(a.lat, b.lat) - pad, Math.min(a.lon, b.lon) - pad, Math.max(a.lat, b.lat) + pad, Math.max(a.lon, b.lon) + pad],
      }),
      fetchMetars({ ids: [data.dep, data.dest] }),
    ])
    const seen = new Set<string>()
    metars = [...ends, ...box].filter((m) => (seen.has(m.icaoId) ? false : (seen.add(m.icaoId), true)))
  }
  const placed = metars
    .filter((m) => num(m.lat) != null && num(m.lon) != null)
    .map((m) => ({ m, ...trackPosition(a, b, { lat: m.lat, lon: m.lon }) }))
    .filter((r) => opts.ids?.length || r.offNm <= corridor || sameAirport(r.m.icaoId, data.dep) || sameAirport(r.m.icaoId, data.dest))
  const tafs = await fetchTafs(placed.map((r) => r.m.icaoId))
  const tafById = new Map(tafs.map((t) => [t.icaoId, t]))
  return placed
    .map(({ m, alongNm, offNm }): Station => {
      const t = tafById.get(m.icaoId)
      return {
        id: m.icaoId,
        name: m.name ? String(m.name).split(',')[0] : undefined,
        lat: m.lat,
        lon: m.lon,
        elevFt: num(m.elev) != null ? Math.round((num(m.elev) as number) * M_TO_FT) : null,
        alongNm,
        offNm,
        role: sameAirport(m.icaoId, data.dep) ? 'departure' : sameAirport(m.icaoId, data.dest) ? 'destination' : 'enroute',
        etaMs: profileAt(data.profile, alongNm).timeMs,
        metar: { ...obs(m, m.rawOb ? String(m.rawOb) : undefined), obsMs: (num(m.obsTime) ?? 0) * 1000 },
        taf: t
          ? { raw: String(t.rawTAF ?? ''), issuedMs: t.issueTime ? Date.parse(String(t.issueTime)) : null, periods: toTafPeriods(t) }
          : null,
      }
    })
    .sort((x, y) => x.alongNm - y.alongNm)
}

/** The API reports the shear height in feet (WS020 → 2000). Tolerate hundreds of feet too. */
export const shearHeightFt = (v: number) => (v < 100 ? v * 100 : v > 10000 ? v / 100 : v)

const flToFt = (v: unknown): number | null => {
  if (v == null) return null
  const s = String(v)
  if (s === 'SFC') return 0
  const n = num(s)
  return n == null ? null : n * 100
}

/** G-AIRMETs and SIGMETs whose area covers any sampled point of the route. */
export async function loadAdvisories(points: LatLon[], etdMs: number): Promise<{ advisories: Advisory[]; gaps: string[] }> {
  const gaps: string[] = []
  const [gairmets, sigmets] = await Promise.all([
    getJson<Record<string, unknown>[]>('gairmet?format=json'),
    getJson<Record<string, unknown>[]>('airsigmet?format=json'),
  ])
  if (gairmets == null) gaps.push('G-AIRMETs could not be loaded.')
  if (sigmets == null) gaps.push('SIGMETs could not be loaded.')
  const poly = (c: unknown): LatLon[] =>
    Array.isArray(c) ? c.map((p) => ({ lat: num(p.lat) as number, lon: num(p.lon) as number })).filter((p) => p.lat != null && p.lon != null) : []
  const covers = (c: unknown) => {
    const pg = poly(c)
    return pg.length >= 3 && points.some((p) => pointInPolygon(p, pg))
  }
  const out: Advisory[] = []
  const seen = new Set<string>()
  for (const g of gairmets ?? []) {
    if (g.geometryType !== 'AREA' || !covers(g.coords)) continue
    const hazard = String(g.hazard ?? '')
    // The base of an icing AIRMET is often "FZL": use the freezing-level band's lower edge.
    const baseFt = g.base === 'FZL' ? flToFt(g.fzlbase) : flToFt(g.base)
    const topFt = flToFt(g.top)
    const key = `${hazard}|${baseFt}|${topFt}|${g.validTime}`
    if (seen.has(key)) continue
    seen.add(key)
    const validMs = g.validTime ? Date.parse(String(g.validTime)) : null
    out.push({
      hazard,
      kind: 'G-AIRMET',
      severity: g.severity ? String(g.severity) : null,
      baseFt,
      topFt,
      validFromMs: validMs,
      validToMs: num(g.expireTime) != null ? (num(g.expireTime) as number) * 1000 : null,
      coords: poly(g.coords),
      detail: `G-AIRMET ${g.product ?? ''} ${hazard}${g.severity ? ` ${g.severity}` : ''}${baseFt != null || topFt != null ? ` ${g.base ?? ''}${g.base === 'FZL' ? ` (${g.fzlbase}-${g.fzltop})` : ''} to FL${g.top ?? '?'}` : ''}${g.due_to ? ` — ${g.due_to}` : ''} — valid ${g.validTime ?? '?'}`,
    })
  }
  for (const s of sigmets ?? []) {
    if (!covers(s.coords)) continue
    out.push({
      hazard: String(s.hazard ?? 'SIGMET'),
      kind: 'SIGMET',
      severity: s.severity != null ? String(s.severity) : null,
      baseFt: num(s.altitudeLow1) ?? 0,
      topFt: num(s.altitudeHi2) ?? num(s.altitudeHi1),
      validFromMs: num(s.validTimeFrom) != null ? (num(s.validTimeFrom) as number) * 1000 : null,
      validToMs: num(s.validTimeTo) != null ? (num(s.validTimeTo) as number) * 1000 : null,
      detail: String(s.rawAirSigmet ?? ''),
      coords: poly(s.coords),
    })
  }
  const latest = Math.max(0, ...out.map((a) => a.validToMs ?? 0))
  if (out.length && latest && latest < etdMs) {
    gaps.push('The advisories shown (AIRMETs and SIGMETs) expire before your departure time. Re-run the brief closer to departure.')
  }
  return { advisories: out, gaps }
}

export async function loadPireps(a: LatLon, b: LatLon): Promise<Pirep[]> {
  const pad = 0.6
  const bbox = [Math.min(a.lat, b.lat) - pad, Math.min(a.lon, b.lon) - pad, Math.max(a.lat, b.lat) + pad, Math.max(a.lon, b.lon) + pad]
  const rows = await getJson<Record<string, unknown>[]>(`pirep?bbox=${bbox.map((n) => n.toFixed(2)).join(',')}&age=3&format=json`)
  const seen = new Set<string>()
  return (rows ?? [])
    .map((r) => ({ raw: String(r.rawOb ?? '').trim(), urgent: /\bUUA\b/.test(String(r.rawOb ?? '')) || r.pirepType === 'Urgent PIREP' }))
    .filter((p) => p.raw && (seen.has(p.raw) ? false : (seen.add(p.raw), true)))
}

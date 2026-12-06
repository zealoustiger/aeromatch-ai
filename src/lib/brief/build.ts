/**
 * Assemble a `BriefData` from either source.
 *
 *  - `buildFromForeflight`: the owner's Claude session pulled a ForeFlight
 *    briefing; we parse it and add station METAR/TAF + advisories from AWC.
 *  - `buildFromAwc`: no ForeFlight. Everything comes from free sources:
 *    Aviation Weather Center (METAR, TAF, PIREP, G-AIRMET, SIGMET, airports)
 *    and Open-Meteo (GFS winds/temperatures aloft, terrain elevation).
 *    Coarser than ForeFlight: icing and turbulence come from AIRMET/SIGMET
 *    areas rather than a model grid, and terrain is sampled along the direct
 *    track only. The brief says so in `gaps`.
 */
import type { AircraftCaps, BriefData, CrossSection, FlightRules, ProfilePoint, TerrainSpan, WindCell } from './types.ts'
import { fetchAirport, loadAdvisories, loadPireps, loadStations, samplePoints } from './awc.ts'
import { parseForeflightBriefing } from './foreflight.ts'
import { bearingTrue, distanceNm, profileAt, windComponents } from './geo.ts'

export async function buildFromForeflight(markdown: string, nowMs = Date.now()): Promise<BriefData> {
  const { data, stationIds } = parseForeflightBriefing(markdown, nowMs)
  if (!data.dep || !data.dest) throw new Error('Could not read the departure and destination from the ForeFlight briefing.')
  const [dep, dest] = await Promise.all([fetchAirport(data.dep), fetchAirport(data.dest)])
  const gaps = [...data.gaps]
  if (!dep || !dest) gaps.push('Airport and runway data could not be loaded, so crosswind and night checks were skipped.')
  let stations: BriefData['stations'] = []
  let advisories: BriefData['advisories'] = []
  if (dep && dest) {
    const ids = Array.from(new Set([data.dep, ...stationIds, data.dest]))
    const [st, adv] = await Promise.all([
      loadStations(data, dep, dest, { ids }),
      loadAdvisories(samplePoints(dep, dest, data.distanceNm), data.etdMs),
    ])
    // Stations are placed on the direct track, but a routed flight is longer
    // than direct. Stretch their positions onto the planned distance so each
    // "when you pass" time lines up with ForeFlight's flight path. Approximate
    // for doglegs; exact for direct routes.
    const direct = distanceNm(dep, dest)
    const stretch = direct > 1 && data.distanceNm > direct ? data.distanceNm / direct : 1
    stations = st.map((x) => {
      const alongNm = x.role === 'destination' ? data.distanceNm : x.alongNm * stretch
      return { ...x, alongNm, etaMs: x.role === 'destination' ? data.etaMs : profileAt(data.profile, alongNm).timeMs }
    })
    advisories = adv.advisories
    gaps.push(...adv.gaps)
    if (!st.length) gaps.push('No METAR or TAF data could be loaded for the route.')
  }
  return { ...data, airports: { dep, dest }, stations, advisories, gaps }
}

const LEVELS_HPA = [1000, 925, 850, 700, 600, 500]
const GRID_FT = [2000, 4000, 6000, 8000, 10000, 12000, 14000, 16000, 18000]
const M_TO_FT = 3.28084

async function openMeteo<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000), cache: 'no-store' })
    return res.ok ? ((await res.json()) as T) : null
  } catch {
    return null
  }
}

/** Linear interpolation of (height → value) pairs onto one target height. */
function atHeight(pairs: { ft: number; v: number }[], target: number): number | null {
  const s = pairs.filter((p) => Number.isFinite(p.ft) && Number.isFinite(p.v)).sort((a, b) => a.ft - b.ft)
  if (s.length < 2 || target < s[0].ft - 1500 || target > s[s.length - 1].ft + 1500) return null
  for (let i = 1; i < s.length; i++) {
    if (target <= s[i].ft || i === s.length - 1) {
      const f = (target - s[i - 1].ft) / (s[i].ft - s[i - 1].ft)
      return s[i - 1].v + f * (s[i].v - s[i - 1].v)
    }
  }
  return null
}

export type AwcBriefInput = {
  dep: string
  dest: string
  rules: FlightRules
  cruiseAltFt: number
  etdMs: number
  caps: AircraftCaps
  aircraftLabel: string | null
}

export async function buildFromAwc(input: AwcBriefInput, nowMs = Date.now()): Promise<BriefData> {
  const depId = input.dep.trim().toUpperCase()
  const destId = input.dest.trim().toUpperCase()
  const [dep, dest] = await Promise.all([fetchAirport(depId), fetchAirport(destId)])
  if (!dep) throw new Error(`Airport ${depId} was not found.`)
  if (!dest) throw new Error(`Airport ${destId} was not found.`)
  const total = distanceNm(dep, dest)
  if (total < 1) throw new Error('Departure and destination are the same airport.')
  const gaps: string[] = [
    'Free-data brief: icing and turbulence come from AIRMET and SIGMET areas, not a forecast model grid, so "none shown" means "no advisory", not "none forecast".',
  ]
  const tas = input.caps.cruiseTasKt ?? 120
  const course = bearingTrue(dep, dest)

  // ── Winds / temps aloft along the route (GFS via Open-Meteo) ─────────
  const pts = samplePoints(dep, dest, total, Math.max(20, total / 8))
  const hour = new Date(input.etdMs + (total / tas) * 1800000).toISOString().slice(0, 13) + ':00'
  const vars = LEVELS_HPA.flatMap((p) => [`temperature_${p}hPa`, `wind_speed_${p}hPa`, `wind_direction_${p}hPa`, `geopotential_height_${p}hPa`]).join(',')
  type OM = { hourly?: Record<string, (number | null)[]> }
  const om = await openMeteo<OM | OM[]>(
    `https://api.open-meteo.com/v1/gfs?latitude=${pts.map((p) => p.lat.toFixed(3)).join(',')}&longitude=${pts.map((p) => p.lon.toFixed(3)).join(',')}&hourly=${vars}&wind_speed_unit=kn&start_hour=${hour}&end_hour=${hour}&timezone=GMT`
  )
  const omRows = om ? (Array.isArray(om) ? om : [om]) : []
  const cross: CrossSection = {
    segments: pts.map((p, i) => ({
      fromNm: i === 0 ? 0 : (pts[i - 1].nm + p.nm) / 2,
      toNm: i === pts.length - 1 ? total : (p.nm + pts[i + 1].nm) / 2,
    })),
    levelsFt: GRID_FT,
  }
  if (omRows.length === pts.length) {
    const col = (row: OM, name: string) => row.hourly?.[name]?.[0] ?? NaN
    cross.tempC = omRows.map((row) =>
      GRID_FT.map((lvl) => {
        const v = atHeight(LEVELS_HPA.map((p) => ({ ft: col(row, `geopotential_height_${p}hPa`) * M_TO_FT, v: col(row, `temperature_${p}hPa`) })), lvl)
        return v == null ? null : Math.round(v)
      })
    )
    cross.wind = omRows.map((row) =>
      GRID_FT.map((lvl): WindCell => {
        // Interpolate u/v components, not direction, so 350°→010° doesn't swing through south.
        const uv = LEVELS_HPA.map((p) => {
          const kt = col(row, `wind_speed_${p}hPa`)
          const d = (col(row, `wind_direction_${p}hPa`) * Math.PI) / 180
          return { ft: col(row, `geopotential_height_${p}hPa`) * M_TO_FT, u: -kt * Math.sin(d), v: -kt * Math.cos(d) }
        })
        const u = atHeight(uv.map((x) => ({ ft: x.ft, v: x.u })), lvl)
        const v = atHeight(uv.map((x) => ({ ft: x.ft, v: x.v })), lvl)
        if (u == null || v == null) return null
        return { dir: Math.round(((Math.atan2(-u, -v) * 180) / Math.PI + 360) % 360), kt: Math.round(Math.hypot(u, v)) }
      })
    )
  } else {
    gaps.push('Winds and temperatures aloft could not be loaded, so groundspeed assumes no wind and the freezing level is unknown.')
  }

  // ── Flight path: simple climb / cruise / descent at the aircraft's TAS ──
  const depElev = dep.elevFt ?? 0
  const destElev = dest.elevFt ?? 0
  let climbNm = (Math.max(0, input.cruiseAltFt - depElev) / 1000) * 2.5
  let descNm = (Math.max(0, input.cruiseAltFt - destElev) / 1000) * 3
  if (climbNm + descNm > total) {
    const k = total / (climbNm + descNm)
    climbNm *= k
    descNm *= k
  }
  const altAt = (nm: number) =>
    nm < climbNm
      ? depElev + ((input.cruiseAltFt - depElev) * nm) / Math.max(climbNm, 0.01)
      : nm > total - descNm
        ? destElev + ((input.cruiseAltFt - destElev) * (total - nm)) / Math.max(descNm, 0.01)
        : input.cruiseAltFt
  const cruiseLevel = GRID_FT.reduce((best, l, i) => (Math.abs(l - input.cruiseAltFt) < Math.abs(GRID_FT[best] - input.cruiseAltFt) ? i : best), 0)
  const marks = Array.from(new Set([0, climbNm, total - descNm, total, ...pts.map((p) => p.nm)])).sort((a, b) => a - b)
  const profile: ProfilePoint[] = []
  let t = input.etdMs
  let windSum = 0
  for (let i = 0; i < marks.length; i++) {
    if (i > 0) {
      const mid = (marks[i] + marks[i - 1]) / 2
      const seg = cross.segments.findIndex((s) => mid >= s.fromNm && mid <= s.toNm)
      const w = cross.wind?.[Math.max(0, seg)]?.[cruiseLevel]
      const head = w ? windComponents(w.dir, w.kt, course).headwind : 0
      // Climb is slower than cruise; descent roughly cruise speed.
      const speed = Math.max(40, (mid < climbNm ? tas * 0.8 : tas) - head)
      t += ((marks[i] - marks[i - 1]) / speed) * 3600000
      windSum += -head * (marks[i] - marks[i - 1])
    }
    profile.push({ nm: marks[i], altFt: Math.round(altAt(marks[i])), timeMs: Math.round(t) })
  }
  const etaMs = profile[profile.length - 1].timeMs

  // ── Terrain along the direct track ───────────────────────────────────
  const tpts = samplePoints(dep, dest, total, Math.max(1.5, total / 95))
  const elev = await openMeteo<{ elevation?: number[] }>(
    `https://api.open-meteo.com/v1/elevation?latitude=${tpts.map((p) => p.lat.toFixed(4)).join(',')}&longitude=${tpts.map((p) => p.lon.toFixed(4)).join(',')}`
  )
  const spans: TerrainSpan[] = []
  if (elev?.elevation?.length === tpts.length) {
    for (let i = 1; i < tpts.length; i++) {
      spans.push({ fromNm: tpts[i - 1].nm, toNm: tpts[i].nm, ft: Math.round(Math.max(elev.elevation[i - 1], elev.elevation[i]) * M_TO_FT) })
    }
  } else {
    gaps.push('Terrain elevation could not be loaded, so terrain clearance was not checked.')
  }

  const shell = { dep: dep.id, dest: dest.id, profile, distanceNm: total }
  const [stations, adv, pireps] = await Promise.all([
    loadStations(shell, dep, dest, { corridorNm: 25 }),
    loadAdvisories(pts, input.etdMs),
    loadPireps(dep, dest),
  ])
  if (!stations.length) gaps.push('No METAR or TAF data could be loaded for the route.')

  // Paint AIRMET/SIGMET altitude bands onto the hazard grid so the profile view shows them.
  const band = (match: (h: string) => boolean, value: (kind: string) => number) => {
    const hits = adv.advisories.filter((a) => match(a.hazard))
    if (!hits.length) return undefined
    return cross.segments.map(() =>
      GRID_FT.map((lvl) => Math.max(0, ...hits.filter((a) => lvl >= (a.baseFt ?? 0) && lvl <= (a.topFt ?? 99999)).map((a) => value(a.kind))))
    )
  }
  cross.icing = band((h) => h === 'ICE', (k) => (k === 'SIGMET' ? 4 : 3)) ?? cross.segments.map(() => GRID_FT.map(() => 0))
  cross.turb = band((h) => h.startsWith('TURB'), (k) => (k === 'SIGMET' ? 0.8 : 0.5)) ?? cross.segments.map(() => GRID_FT.map(() => 0))

  return {
    version: 1,
    source: 'awc',
    generatedMs: nowMs,
    dep: dep.id,
    dest: dest.id,
    route: 'DCT',
    rules: input.rules,
    cruiseAltFt: input.cruiseAltFt,
    etdMs: input.etdMs,
    etaMs,
    distanceNm: Math.round(total),
    eteMin: Math.round((etaMs - input.etdMs) / 60000),
    avgTasKt: tas,
    avgWindComponentKt: cross.wind ? Math.round(windSum / total) : null,
    aircraftLabel: input.aircraftLabel,
    fuel: null,
    airports: { dep, dest },
    profile,
    stations,
    cross,
    terrain: { kind: 'elevation', spans },
    pireps,
    tfrs: [],
    notams: { dep: [], dest: [], enrouteCount: 0 },
    advisories: adv.advisories,
    gaps: [...gaps, ...adv.gaps, 'TFRs and NOTAMs are not included in a free-data brief. Check them separately.'],
  }
}

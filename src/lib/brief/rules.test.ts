import { test } from 'node:test'
import assert from 'node:assert/strict'
import { evaluateBrief, turbulenceClass, withDefaults, wxAt } from './rules.ts'
import { DEFAULT_CAPS, DEFAULT_MINIMUMS } from './types.ts'
import type { AircraftCaps, BriefData, Minimums, Station, TafPeriod, WxObs } from './types.ts'

// A noon-local summer flight in California so nothing is "night".
const ETD = Date.UTC(2026, 6, 15, 19, 0)
const ETA = ETD + 60 * 60000

const obs = (over: Partial<WxObs> = {}): WxObs => ({
  windDir: 270, windKt: 5, gustKt: null, visSm: 10, clouds: [], ceilingFt: null, wx: null, tempC: 20, dewC: 5, cat: 'VFR', ...over,
})
const period = (over: Partial<WxObs> = {}, change: string | null = null): TafPeriod => ({
  ...obs(over), fromMs: ETD - 6 * 3600000, toMs: ETA + 6 * 3600000, change, prob: null,
})
const station = (id: string, role: Station['role'], alongNm: number, periods: TafPeriod[] | null, metar: Partial<WxObs> = {}): Station => ({
  id, lat: 37.5 + alongNm / 100, lon: -122, elevFt: 10, alongNm, offNm: 2, role, etaMs: ETD + (alongNm / 100) * 3600000,
  metar: { ...obs(metar), obsMs: ETD - 30 * 60000, raw: `METAR ${id}` },
  taf: periods ? { raw: `TAF ${id}`, issuedMs: ETD - 3600000, periods } : null,
})

function brief(over: Partial<BriefData> = {}): BriefData {
  return {
    version: 1, source: 'foreflight', generatedMs: ETD - 3600000, dep: 'KAAA', dest: 'KBBB', route: 'DCT', rules: 'VFR',
    cruiseAltFt: 6500, etdMs: ETD, etaMs: ETA, distanceNm: 100, eteMin: 60, avgTasKt: 110, avgWindComponentKt: 0, aircraftLabel: 'N1',
    fuel: { tripMin: 60, landingMin: 120, finalReserveMin: 45 },
    airports: {
      dep: { id: 'KAAA', name: 'A', lat: 37.5, lon: -122, elevFt: 10, runways: [{ id: '09/27', lengthFt: 5000, widthFt: 75, headingTrue: 90 }] },
      dest: { id: 'KBBB', name: 'B', lat: 38.5, lon: -122, elevFt: 10, runways: [{ id: '09/27', lengthFt: 5000, widthFt: 75, headingTrue: 90 }] },
    },
    profile: [
      { nm: 0, altFt: 0, timeMs: ETD }, { nm: 15, altFt: 6500, timeMs: ETD + 9 * 60000 },
      { nm: 80, altFt: 6500, timeMs: ETD + 48 * 60000 }, { nm: 100, altFt: 0, timeMs: ETA },
    ],
    stations: [station('KAAA', 'departure', 0, [period()]), station('KBBB', 'destination', 100, [period()])],
    cross: {
      segments: [{ fromNm: 0, toNm: 50 }, { fromNm: 50, toNm: 100 }],
      levelsFt: [2000, 4000, 6000, 8000, 10000],
      icing: [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0]],
      turb: [[0, 0, 0, 0, 0], [0, 0, 0, 0, 0]],
      tempC: [[15, 11, 7, 3, -1], [15, 11, 7, 3, -1]],
    },
    terrain: { kind: 'mora', spans: [{ fromNm: 0, toNm: 100, ft: 3000 }] },
    pireps: [], tfrs: [], notams: { dep: [], dest: [], enrouteCount: 0 }, advisories: [], gaps: [],
    ...over,
  }
}
const run = (d: BriefData, mins: Partial<Minimums> = {}, caps: Partial<AircraftCaps> = {}) =>
  evaluateBrief(d, { ...DEFAULT_MINIMUMS, ...mins }, { ...DEFAULT_CAPS, serviceCeilingFt: 14000, maxDemoCrosswindKt: 15, ...caps })
const ids = (d: BriefData, mins?: Partial<Minimums>, caps?: Partial<AircraftCaps>) => run(d, mins, caps).findings.map((f) => f.id)

test('a clear day with margin everywhere is a go with nothing flagged', () => {
  const r = run(brief())
  assert.equal(r.verdict, 'go')
  assert.deepEqual(r.findings, [])
})

test('icing on the flight path: no-go without ice protection, even VFR, when moderate or worse', () => {
  const d = brief()
  d.cross.icing = [[0, 0, 3, 3, 0], [0, 0, 3, 3, 0]]
  const r = run(d)
  const f = r.findings.find((x) => x.id === 'icing-path')
  assert.equal(r.verdict, 'nogo')
  assert.equal(f?.severity, 'nogo')
  assert.equal(r.findings[0].id, 'icing-path', 'icing is the top-ranked finding')
  assert.match(f?.evidence[0].raw ?? '', /6000/, 'evidence carries the grid it was read from')
})

test('the same icing in a FIKI aircraft is a caution, not a no-go', () => {
  const d = brief()
  d.cross.icing = [[0, 0, 3, 3, 0], [0, 0, 3, 3, 0]]
  assert.equal(run(d, {}, { fiki: true }).findings.find((x) => x.id === 'icing-path')?.severity, 'caution')
})

test('an icing layer well above the path is reported but does not block the flight', () => {
  const d = brief({ cruiseAltFt: 4500 })
  d.profile = d.profile.map((p) => ({ ...p, altFt: Math.min(p.altFt, 4500) }))
  d.cross.icing = [[0, 0, 0, 0, 3], [0, 0, 0, 0, 3]]
  const r = run(d)
  assert.ok(r.findings.some((f) => f.id === 'icing-layer'))
  assert.ok(!r.findings.some((f) => f.id === 'icing-path'))
  assert.notEqual(r.verdict, 'nogo')
})

test('destination below personal VFR minimums is a no-go and shows yours vs actual', () => {
  const d = brief()
  d.stations[1] = station('KBBB', 'destination', 100, [period({ ceilingFt: 1800, clouds: [{ cover: 'OVC', baseFt: 1800 }], cat: 'MVFR' })])
  const f = run(d).findings.find((x) => x.id === 'ceiling-vis-destination')
  assert.equal(f?.severity, 'nogo')
  assert.match(f?.limit?.yours ?? '', /3,000 ft/)
  assert.match(f?.limit?.actual ?? '', /1,800 ft/)
})

test('raising the personal minimum turns the same forecast from fine into a no-go', () => {
  const d = brief()
  d.stations[1] = station('KBBB', 'destination', 100, [period({ ceilingFt: 4500, clouds: [{ cover: 'BKN', baseFt: 4500 }] })])
  assert.ok(!ids(d).includes('ceiling-vis-destination'))
  assert.equal(run(d, { vfrCeilingFt: 5000 }).findings.find((x) => x.id === 'ceiling-vis-destination')?.severity, 'nogo')
})

test('a TEMPO group below minimums counts, because the worst case is what you plan for', () => {
  const d = brief()
  d.stations[1] = station('KBBB', 'destination', 100, [period(), period({ visSm: 2, cat: 'IFR' }, 'TEMPO')])
  const f = run(d).findings.find((x) => x.id === 'ceiling-vis-destination')
  assert.equal(f?.severity, 'nogo')
  assert.match(f?.limit?.actual ?? '', /TEMPO/)
})

test('missing destination weather is flagged, never treated as good weather', () => {
  const d = brief()
  d.stations = [d.stations[0]]
  const r = run(d)
  assert.ok(r.findings.some((f) => f.id === 'wx-missing-destination' && f.severity === 'caution'))
  assert.equal(r.verdict, 'caution')
})

test('an airport with only a stale observation borrows the nearest TAF instead of ruling on old data', () => {
  const d = brief()
  const stale = station('KAAA', 'departure', 0, null, { ceilingFt: 400, clouds: [{ cover: 'OVC', baseFt: 400 }], cat: 'LIFR' })
  stale.metar!.obsMs = ETD - 16 * 3600000
  const neighbour = station('KNBR', 'enroute', 3, [period()])
  neighbour.lat = stale.lat + 0.05
  d.stations = [stale, neighbour, d.stations[1]]
  const r = run(d)
  assert.ok(!r.findings.some((f) => f.id === 'ceiling-vis-departure'), 'no ruling from a 16-hour-old METAR')
  assert.ok(r.findings.some((f) => f.id === 'no-taf-departure'))
})

test('crosswind uses the stricter of the pilot limit and the aircraft demonstrated value', () => {
  const d = brief()
  d.stations[1] = station('KBBB', 'destination', 100, [period({ windDir: 180, windKt: 14 })]) // straight across 09/27
  assert.equal(run(d, { maxCrosswindKt: 20 }, { maxDemoCrosswindKt: 12 }).findings.find((x) => x.id === 'crosswind-destination')?.severity, 'nogo')
  assert.ok(!ids(d, { maxCrosswindKt: 20 }, { maxDemoCrosswindKt: 25 }).includes('crosswind-destination'))
})

test('gusts over the limit are a no-go', () => {
  const d = brief()
  d.stations[1] = station('KBBB', 'destination', 100, [period({ windDir: 270, windKt: 18, gustKt: 31 })])
  assert.equal(run(d).findings.find((x) => x.id === 'gust-destination')?.severity, 'nogo')
})

test('IFR without instrument currency is a no-go regardless of weather', () => {
  const r = run(brief({ rules: 'IFR' }))
  assert.equal(r.findings[0].id, 'pilot-ifr')
  assert.equal(r.verdict, 'nogo')
  assert.ok(!ids(brief({ rules: 'IFR' }), { instrumentRated: true, instrumentCurrent: true }).includes('pilot-ifr'))
})

test('widespread IFR en route blocks a VFR flight', () => {
  const d = brief()
  const low = { ceilingFt: 600, clouds: [{ cover: 'OVC', baseFt: 600 }], visSm: 2, cat: 'IFR' as const }
  d.stations = [d.stations[0], station('KE1', 'enroute', 30, [period(low)]), station('KE2', 'enroute', 50, [period(low)]), station('KE3', 'enroute', 70, [period(low)]), d.stations[1]]
  assert.equal(run(d).findings.find((x) => x.id === 'ceiling-vis-enroute')?.severity, 'nogo')
})

test('cruise above the service ceiling and high cruise without oxygen are no-gos', () => {
  const d = brief({ cruiseAltFt: 15000 })
  const got = ids(d, {}, { serviceCeilingFt: 14000 })
  assert.ok(got.includes('service-ceiling'))
  assert.ok(got.includes('oxygen'))
})

test('thin fuel in the ForeFlight plan is only a note to fill the tanks, never a no-go', () => {
  const r = run(brief({ fuel: { tripMin: 60, landingMin: 40, finalReserveMin: 45 } }))
  assert.equal(r.findings.find((x) => x.id === 'fuel')?.severity, 'info')
  assert.equal(r.verdict, 'go')
})

test('an active convective SIGMET is a no-go; one that lapsed hours before departure is a caution', () => {
  const sig = { hazard: 'CONVECTIVE', kind: 'SIGMET' as const, severity: '5', baseFt: 0, topFt: 34000, validFromMs: ETD - 3600000, detail: 'CONVECTIVE SIGMET 1W' }
  assert.equal(run(brief({ advisories: [{ ...sig, validToMs: ETD + 3600000 }] })).findings[0].severity, 'nogo')
  const stale = run(brief({ advisories: [{ ...sig, validToMs: ETD - 10 * 3600000 }] })).findings[0]
  assert.equal(stale.severity, 'caution')
  assert.match(stale.detail, /reissued/)
})

test('data gaps surface as findings', () => {
  assert.ok(run(brief({ gaps: ['Terrain could not be loaded.'] })).findings.some((f) => f.category === 'data'))
})

test('findings are sorted most serious first', () => {
  const d = brief({ fuel: { tripMin: 60, landingMin: 40, finalReserveMin: 45 }, gaps: ['x'] })
  d.cross.icing = [[0, 0, 4, 4, 0], [0, 0, 4, 4, 0]]
  const scores = run(d).findings.map((f) => f.score)
  assert.deepEqual(scores, [...scores].sort((a, b) => b - a))
})

test('wxAt prefers the forecast for the time over the current observation', () => {
  const st = station('KBBB', 'destination', 100, [period({ visSm: 4 })], { visSm: 10 })
  assert.equal(wxAt(st, ETA)?.basis, 'taf')
  assert.equal(wxAt(st, ETA)?.obs.visSm, 4)
})

test('helpers: turbulence classes and tolerant defaults', () => {
  assert.equal(turbulenceClass(0.1), 'smooth')
  assert.equal(turbulenceClass(0.5), 'moderate')
  assert.equal(turbulenceClass(0.9), 'severe')
  const m = withDefaults(DEFAULT_MINIMUMS, { vfrCeilingFt: 4000, maxTurbulence: 7, junk: true })
  assert.equal(m.vfrCeilingFt, 4000)
  assert.equal(m.maxTurbulence, 'light', 'wrong-typed stored values fall back to the default')
  assert.equal(withDefaults(DEFAULT_CAPS, { serviceCeilingFt: 18000 }).serviceCeilingFt, 18000)
})

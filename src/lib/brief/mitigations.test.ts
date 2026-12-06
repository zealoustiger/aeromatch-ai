import { test } from 'node:test'
import assert from 'node:assert/strict'
import { scanDepartures } from './scan.ts'
import { mitigationsFor } from './mitigations.ts'
import { toBullets } from './text.ts'
import { DEFAULT_CAPS, DEFAULT_MINIMUMS } from './types.ts'
import type { BriefData, Station, TafPeriod, WxObs } from './types.ts'

const ETD = Date.UTC(2026, 6, 15, 19, 0)
const ETA = ETD + 60 * 60000
const H = 3600000
const MINS = DEFAULT_MINIMUMS
const CAPS = { ...DEFAULT_CAPS, serviceCeilingFt: 14000, maxDemoCrosswindKt: 15 }

const obs = (over: Partial<WxObs> = {}): WxObs => ({ windDir: 270, windKt: 5, gustKt: null, visSm: 10, clouds: [], ceilingFt: null, wx: null, tempC: 20, dewC: 5, cat: 'VFR', ...over })
const period = (fromMs: number, toMs: number, over: Partial<WxObs> = {}): TafPeriod => ({ ...obs(over), fromMs, toMs, change: null, prob: null })
const station = (id: string, role: Station['role'], alongNm: number, periods: TafPeriod[]): Station => ({
  id, lat: 37.5 + alongNm / 100, lon: -122, elevFt: 10, alongNm, offNm: 2, role, etaMs: ETD + (alongNm / 100) * H,
  metar: { ...obs(), obsMs: ETD - 30 * 60000, raw: `METAR ${id}` },
  taf: { raw: `TAF ${id}`, issuedMs: ETD - H, periods },
})
const good = [period(ETD - 6 * H, ETD + 30 * H)]
const brief = (over: Partial<BriefData> = {}): BriefData => ({
  version: 1, source: 'foreflight', generatedMs: ETD - H, dep: 'KAAA', dest: 'KBBB', route: 'DCT', rules: 'VFR',
  cruiseAltFt: 6500, etdMs: ETD, etaMs: ETA, distanceNm: 100, eteMin: 60, avgTasKt: 110, avgWindComponentKt: 0, aircraftLabel: 'N1',
  fuel: { tripMin: 60, landingMin: 120, finalReserveMin: 45 },
  airports: {
    dep: { id: 'KAAA', name: 'A', lat: 37.5, lon: -122, elevFt: 10, runways: [{ id: '09/27', lengthFt: 5000, widthFt: 75, headingTrue: 90 }] },
    dest: { id: 'KBBB', name: 'B', lat: 38.5, lon: -122, elevFt: 10, runways: [{ id: '09/27', lengthFt: 5000, widthFt: 75, headingTrue: 90 }] },
  },
  profile: [{ nm: 0, altFt: 0, timeMs: ETD }, { nm: 15, altFt: 6500, timeMs: ETD + 9 * 60000 }, { nm: 80, altFt: 6500, timeMs: ETD + 48 * 60000 }, { nm: 100, altFt: 0, timeMs: ETA }],
  stations: [station('KAAA', 'departure', 0, good), station('KBBB', 'destination', 100, good)],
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
})
const options = (d: BriefData, id: string) => {
  const scan = scanDepartures(d, MINS, CAPS, 24)
  const f = scan[0].evaluation.findings.find((x) => x.id === id)
  assert.ok(f, `expected finding ${id}, got ${scan[0].evaluation.findings.map((x) => x.id).join(', ')}`)
  return mitigationsFor(f, d, MINS, CAPS, scan)
}

test('a low ceiling that lifts: the wait option names the first hour it clears', () => {
  const low = { ceilingFt: 800, cat: 'IFR' as const }
  // Low until 4 h after the planned arrival, clear afterwards.
  const d = brief({ stations: [station('KAAA', 'departure', 0, good), station('KBBB', 'destination', 100, [period(ETD - 6 * H, ETA + 4 * H, low), period(ETA + 4 * H, ETD + 30 * H)])] })
  const wait = options(d, 'ceiling-vis-destination')[0]
  assert.match(wait.label, /^Wait \d+ h: this clears/)
  // Judged on a window ending an hour after arrival, so it clears at +5 h or +6 h, never sooner.
  assert.ok(wait.atMs != null && wait.atMs >= ETD + 5 * H && wait.atMs <= ETD + 6 * H)
  assert.match(wait.detail ?? '', /within your limits/)
})

test('waiting that fixes one airport but leaves another no-go says so', () => {
  const low = { ceilingFt: 800, cat: 'IFR' as const }
  const d = brief({
    stations: [
      station('KAAA', 'departure', 0, [period(ETD - 6 * H, ETD + 30 * H, low)]),
      station('KBBB', 'destination', 100, [period(ETD - 6 * H, ETA + 2 * H, low), period(ETA + 2 * H, ETD + 30 * H)]),
    ],
  })
  const wait = options(d, 'ceiling-vis-destination')[0]
  assert.match(wait.detail ?? '', /still a no-go/)
  assert.match(wait.detail ?? '', /KAAA/)
})

test('weather that never improves is reported as not fixed by waiting, not as cleared when the forecast runs out', () => {
  const low = { ceilingFt: 800, cat: 'IFR' as const }
  // Forecast ends 8 h out; after that there is no data, which is not an improvement.
  const d = brief({ stations: [station('KAAA', 'departure', 0, good), station('KBBB', 'destination', 100, [period(ETD - 6 * H, ETD + 8 * H, low)])] })
  const wait = options(d, 'ceiling-vis-destination')[0]
  assert.match(wait.label, /does not fix this/)
  assert.equal(wait.atMs, undefined)
})

test('a better nearby airport is only offered when it is forecast VFR', () => {
  const low = { ceilingFt: 800, cat: 'IFR' as const }
  const d = brief({
    stations: [
      station('KAAA', 'departure', 0, good),
      station('KNEAR', 'enroute', 85, good),
      station('KBAD', 'enroute', 90, [period(ETD - 6 * H, ETD + 30 * H, low)]),
      station('KBBB', 'destination', 100, [period(ETD - 6 * H, ETD + 30 * H, low)]),
    ],
  })
  const land = options(d, 'ceiling-vis-destination').find((m) => /Land short/.test(m.label))
  assert.ok(land)
  assert.match(land.detail ?? '', /KNEAR/)
  assert.doesNotMatch(land.detail ?? '', /KBAD/)
})

test('turbulence: suggests a smoother level only when the grid has one', () => {
  const rough = brief({ cross: { ...brief().cross, turb: [[0.1, 0.1, 0.5, 0.5, 0.1], [0.1, 0.1, 0.5, 0.5, 0.1]] } })
  const o = options(rough, 'turbulence-path')
  assert.match(o[0].label, /^Try (4,000|10,000) ft/)
  const allRough = brief({ cross: { ...brief().cross, turb: [[0.5, 0.5, 0.5, 0.5, 0.5], [0.5, 0.5, 0.5, 0.5, 0.5]] } })
  assert.match(options(allRough, 'turbulence-path')[0].label, /No smoother level/)
})

test('toBullets splits sentences without breaking decimals, and keeps existing lists', () => {
  assert.deepEqual(toBullets('Ceiling is 800 ft. Visibility is 2.5 SM in mist. Your minimum is 3,000 ft.'), ['Ceiling is 800 ft.', 'Visibility is 2.5 SM in mist.', 'Your minimum is 3,000 ft.'])
  assert.deepEqual(toBullets('- one\n- two\n3. three'), ['one', 'two', 'three'])
  assert.deepEqual(toBullets('One thing. Two things. Three things.', 2).length, 2)
  assert.deepEqual(toBullets(null), [])
})

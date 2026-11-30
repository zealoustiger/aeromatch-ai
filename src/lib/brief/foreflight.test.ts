import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseForeflightBriefing } from './foreflight.ts'

// A cut-down briefing in the exact shape ForeFlight's connector returns,
// including CRLF line endings and the unbalanced code fence it emits after PIREPs.
const MD = [
  '# Flight Briefing: KSQL -> KTRK',
  '',
  '## Summary',
  '',
  '**KSQL — KTRK** | 30NOV2026 | TAILNO (C182) | VFR',
  '',
  '| Field | Value |',
  '|-------|-------|',
  '| ETE | 1:05 |',
  '| ETD | 1700Z |',
  '| ETA | 1804Z |',
  '| Avg TAS | 115 kt |',
  '| Avg Wind Component | +21 kt |',
  '| Distance | 147 NM |',
  '',
  '**Route:**',
  '',
  'N0125VFR DCT',
  '',
  '## Fuel Summary',
  '',
  '| Fuel Category | Amount (lbs) | Time |',
  '|---------------|-------------|------|',
  '| Trip | 77 | 1:05 |',
  '| Final Reserve | 43 | 0:45 |',
  '| **Total** | **139** | **2:09** |',
  '| Landing | 61 | 1:00 |',
  '',
  '## METARs',
  '',
  '### Departure',
  '',
  '**KSQL** - Flight Category: **IFR**',
  '',
  '### Route',
  '',
  '**KSFO** - Flight Category: **IFR**',
  '**KPAO** - Flight Category: **MVFR**',
  '',
  '### Destination',
  '',
  '**KTRK** - Flight Category: **VFR**',
  '',
  '## PIREPs',
  '',
  '### Urgent',
  '',
  '```',
  '000 UBNV90 KWBC 300055 NV 300055 RNO UUA /OV KRNO347010/TM 0047/FL090/TP E135/TB LGT-MOD BLO 090',
  '```',
  '',
  '```',
  'RNO UUA /OV KRNO347010/TM 0047/FL090/TP E135/TB LGT-MOD BLO 090',
  '```',
  '',
  '### Routine',
  '',
  '```',
  'SQL UA /OV SQL120002/TM 0015/FL023/TP PC12/SK BKN023',
  '```',
  '',
  '```',
  '',
  '## Temporary Flight Restrictions',
  '',
  "### Levi's Stadium",
  '',
  '- Passing: Nov 30, 1700Z to Nov 30, 1712Z',
  '',
  '```',
  'Event: Seahawks at 49ers',
  '```',
  '',
  '## NOTAMs',
  '',
  '### Departure - San Carlos (KSQL)',
  '',
  '#### Runway',
  '',
  '- SQL 06/061 SQL RWY 30 RWY END ID LGT U/S 2606301523-2701012359EST',
  '',
  '### Destination - Truckee-Tahoe (KTRK)',
  '',
  '#### Runway',
  '',
  '- TRK 11/055 TRK RWY 20 VASI U/S 2611251526-2701012359EST',
  '- TRK 10/014 TRK RWY 11 RWY END ID LGT U/S 2610190502-2701072359EST',
  '',
  '### Enroute NOTAMs',
  '',
  '#### Navigation',
  '',
  '- SAC 11/001 SAC NAV VOR U/S',
  '',
  '## Vertical Cross-Section Data',
  '',
  '### Flight Path Profile',
  '',
  '| Waypoint | Distance (NM) | FL | Time (UTC) |',
  '|----------|---------------|-----|------------|',
  '| KSQL | 0 | 0 | 17:00Z |',
  '| -TOC- | 32 | FL115 | 17:19Z |',
  '| -TOD- | 119 | FL115 | 17:53Z |',
  '| KTRK | 147 | FL059 | 18:05Z |',
  '',
  '### Turbulence Risk (0=None, 1.0=Severe)',
  '',
  '| Segment | FL20 | FL100 | FL120 |',
  '|---------|-------|-------|-------|',
  '| 0-100 NM | 0.1 | 0.1 | 0.1 |',
  '| 100-147 NM | 0.0 | 0.3 | 0.3 |',
  '',
  '### Icing Severity (0=None, 4=Severe)',
  '',
  '| Segment | FL20 | FL100 | FL120 |',
  '|---------|-------|-------|-------|',
  '| 0-100 NM | 0 | 4 | 3 |',
  '| 100-147 NM | 0 | 4 | 3 |',
  '',
  '### Temperature (C)',
  '',
  '| Segment | FL20 | FL100 | FL120 |',
  '|---------|-------|-------|-------|',
  '| 0-100 NM | +11 | -2 | -5 |',
  '| 100-147 NM | +13 | -4 | -5 |',
  '',
  '### Wind (dir/kts)',
  '',
  '| Segment | FL20 | FL100 | FL120 |',
  '|---------|-------|-------|-------|',
  '| 0-100 NM | 187/10 | 228/22 | 244/27 |',
  '| 100-147 NM | 203/11 | 207/32 | 242/33 |',
  '',
  '### Terrain (Grid MORA)',
  '',
  '| From (NM) | To (NM) | MORA (FL) |',
  '|-----------|---------|-----------|',
  '| 0 | 100 | 038 |',
  '| 100 | 100 | 041 |',
  '| 100 | 147 | 094 |',
  '',
].join('\r\n')

test('foreflight: route, times and fuel come out of the summary tables', () => {
  const { data } = parseForeflightBriefing(MD)
  assert.equal(data.dep, 'KSQL')
  assert.equal(data.dest, 'KTRK')
  assert.equal(data.rules, 'VFR')
  assert.equal(new Date(data.etdMs).toISOString(), '2026-11-30T17:00:00.000Z')
  assert.equal(new Date(data.etaMs).toISOString(), '2026-11-30T18:04:00.000Z')
  assert.equal(data.distanceNm, 147)
  assert.equal(data.eteMin, 65)
  assert.equal(data.avgWindComponentKt, 21)
  assert.deepEqual(data.fuel, { tripMin: 65, landingMin: 60, finalReserveMin: 45 })
  assert.equal(data.aircraftLabel, 'C182', 'the TAILNO placeholder is dropped')
})

test('foreflight: the cross-section grids and flight path parse into aligned arrays', () => {
  const { data } = parseForeflightBriefing(MD)
  assert.equal(data.cruiseAltFt, 11500)
  assert.equal(data.profile.length, 4)
  assert.deepEqual(data.cross.levelsFt, [2000, 10000, 12000])
  assert.deepEqual(data.cross.segments, [{ fromNm: 0, toNm: 100 }, { fromNm: 100, toNm: 147 }])
  assert.deepEqual(data.cross.icing, [[0, 4, 3], [0, 4, 3]])
  assert.deepEqual(data.cross.turb?.[1], [0, 0.3, 0.3])
  assert.deepEqual(data.cross.tempC?.[0], [11, -2, -5])
  assert.deepEqual(data.cross.wind?.[1][2], { dir: 242, kt: 33 })
  assert.equal(data.terrain.kind, 'mora')
  assert.deepEqual(data.terrain.spans, [{ fromNm: 0, toNm: 100, ft: 3800 }, { fromNm: 100, toNm: 147, ft: 9400 }], 'zero-width spans are dropped')
})

test('foreflight: stations, PIREPs, TFRs and NOTAMs survive the unbalanced code fence', () => {
  const { data, stationIds } = parseForeflightBriefing(MD)
  assert.deepEqual(stationIds, ['KSQL', 'KSFO', 'KPAO', 'KTRK'])
  assert.equal(data.pireps.length, 2, 'the urgent report repeated with a WMO header is de-duplicated')
  assert.equal(data.pireps.filter((p) => p.urgent).length, 1)
  assert.equal(data.tfrs.length, 1)
  assert.equal(data.tfrs[0].name, "Levi's Stadium")
  assert.match(data.tfrs[0].passing ?? '', /1700Z/)
  assert.equal(data.notams.dep.length, 1)
  assert.equal(data.notams.dest.length, 2)
  assert.equal(data.notams.enrouteCount, 1)
  assert.deepEqual(data.gaps, [])
})

test('foreflight: a briefing with no cross-section reports gaps instead of pretending the sky is clear', () => {
  const { data } = parseForeflightBriefing(MD.split('## Vertical Cross-Section Data')[0])
  assert.equal(data.cross.icing, undefined)
  assert.ok(data.gaps.some((g) => /icing/i.test(g)))
  assert.ok(data.gaps.some((g) => /terrain/i.test(g)))
  assert.ok(data.gaps.some((g) => /flight path/i.test(g)))
})

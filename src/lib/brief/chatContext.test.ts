import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildChatContext, CHAT_INSTRUCTIONS } from './chatContext.ts'
import { DEFAULT_CAPS, DEFAULT_MINIMUMS } from './types.ts'
import type { BriefData } from './types.ts'

const ETD = Date.UTC(2026, 6, 15, 19, 0)
const data: BriefData = {
  version: 1, source: 'foreflight', generatedMs: ETD - 3600000, dep: 'KAAA', dest: 'KBBB', route: 'DCT', rules: 'VFR', cruiseAltFt: 6500,
  etdMs: ETD, etaMs: ETD + 3600000, distanceNm: 100, eteMin: 60, avgTasKt: 110, avgWindComponentKt: -5, aircraftLabel: 'N1 · Test',
  fuel: { tripMin: 60, landingMin: 40, finalReserveMin: 45 },
  airports: { dep: null, dest: null },
  profile: [{ nm: 0, altFt: 0, timeMs: ETD }, { nm: 15, altFt: 6500, timeMs: ETD + 600000 }, { nm: 85, altFt: 6500, timeMs: ETD + 3000000 }, { nm: 100, altFt: 0, timeMs: ETD + 3600000 }],
  stations: [],
  cross: { segments: [{ fromNm: 0, toNm: 100 }], levelsFt: [6000, 8000], icing: [[3, 4]], wind: [[{ dir: 240, kt: 30 }, null]] },
  terrain: { kind: 'mora', spans: [{ fromNm: 0, toNm: 100, ft: 4200 }] },
  pireps: [{ raw: 'SCK UA /OV MOD/TM 0155/FL140/IC LGT RIME', urgent: false }],
  tfrs: [], notams: { dep: ['RWY 12 CLSD'], dest: [], enrouteCount: 0 }, advisories: [], gaps: ['Terrain could not be loaded.'],
}

test('chat context carries the verdict, the findings and the raw data they came from', () => {
  const ctx = buildChatContext(data, DEFAULT_MINIMUMS, DEFAULT_CAPS, null)
  assert.match(ctx, /RULE VERDICT: NOGO/)
  assert.match(ctx, /icing forecast on your flight path/i)
  assert.match(ctx, /Landing with 40 minutes of fuel/)
  assert.match(ctx, /ICING SEVERITY 0-4/)
  assert.match(ctx, /240\/30/, 'wind grid is rendered')
  assert.match(ctx, /IC LGT RIME/, 'PIREPs are included')
  assert.match(ctx, /RWY 12 CLSD/, 'departure NOTAMs are included')
  assert.match(ctx, /DATA GAPS: Terrain could not be loaded\./)
  assert.match(ctx, /"vfrCeilingFt":3000/, "the pilot's own minimums are in the context")
})

test('chat context includes the earlier written summary when there is one', () => {
  const ctx = buildChatContext(data, DEFAULT_MINIMUMS, DEFAULT_CAPS, {
    headline: 'Icing at cruise', why: 'Because.', whatWouldChangeIt: 'A higher freezing level.', alternatives: [], rankedIds: [], model: 'x', generatedMs: 1,
  })
  assert.match(ctx, /EARLIER WRITTEN SUMMARY: Icing at cruise/)
})

test('chat instructions forbid softening a no-go', () => {
  assert.match(CHAT_INSTRUCTIONS, /do not soften a no-go/)
})

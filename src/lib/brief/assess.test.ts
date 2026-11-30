import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseAssessment, resolveAssessment, unaccounted } from './assess.ts'
import type { Analysis, Evaluation, Finding } from './types.ts'

const check = (id: string, severity: Finding['severity'], over: Partial<Finding> = {}): Finding => ({
  id, category: 'wind', severity, score: severity === 'nogo' ? 80 : 40, title: `check ${id}`, detail: 'd', where: 'KAAA', limit: null, evidence: [{ label: `${id} TAF`, raw: 'TAF …' }], ...over,
})
const evaluation: Evaluation = {
  verdict: 'nogo',
  findings: [check('crosswind-destination', 'nogo', { limit: { name: 'Max crosswind', yours: '10 kt', actual: '17 kt' } }), check('fuel', 'caution'), check('night', 'info')],
}
const base = { headline: 'h', why: 'w', whatWouldChangeIt: 'c', alternatives: [], rankedIds: [], model: 'm', generatedMs: 1 }
const risk = (over: Record<string, unknown> = {}) => ({ id: 'xwind', severity: 'nogo', title: 'Crosswind', bullets: ['17 kt across'], options: ['Wait'], checks: ['crosswind-destination'], ...over })

test('without a Claude assessment the limit checks are the risks and set the verdict', () => {
  const a = resolveAssessment(null, evaluation)
  assert.equal(a.by, 'checks')
  assert.equal(a.verdict, 'nogo')
  assert.deepEqual(a.risks.map((r) => r.id), ['crosswind-destination', 'fuel', 'night'])
})

test("Claude's risks replace the checks, keep its order, and set the verdict", () => {
  const analysis: Analysis = { ...base, ...parseAssessment({ risks: [risk({ id: 'marine-layer', severity: 'caution', checks: [], title: 'Marine layer moving in' }), risk({ severity: 'caution' })], setAside: [{ id: 'fuel', reason: 'Tanks will be topped.' }] }) }
  const a = resolveAssessment(analysis, evaluation)
  assert.equal(a.by, 'claude')
  assert.deepEqual(a.risks.map((r) => r.id), ['marine-layer', 'xwind'])
  // Claude called the broken crosswind limit a caution: its call stands.
  assert.equal(a.verdict, 'caution')
  assert.deepEqual(a.options.xwind, ['Wait'])
  assert.equal(a.setAside[0].check.id, 'fuel')
  assert.deepEqual(a.unaccounted, [])
})

test('a risk borrows the limit numbers and raw reports of the checks it covers', () => {
  const a = resolveAssessment({ ...base, ...parseAssessment({ risks: [risk({ quotes: [{ label: 'PIREP', raw: 'UA /OV …' }] })], setAside: [{ id: 'fuel', reason: 'ok' }] }) }, evaluation)
  assert.equal(a.risks[0].limit?.actual, '17 kt')
  assert.deepEqual(a.risks[0].evidence.map((e) => e.label), ['PIREP', 'crosswind-destination TAF'])
})

test('a failed check nobody accounted for is reported, info checks are not', () => {
  const parsed = parseAssessment({ risks: [risk()] })
  assert.deepEqual(unaccounted(parsed, evaluation.findings).map((c) => c.id), ['fuel'])
  // Same thing on the page when minimums change after the analysis was written.
  assert.deepEqual(resolveAssessment({ ...base, ...parsed }, evaluation).unaccounted.map((c) => c.id), ['fuel'])
})

test('a no-go or caution risk must come with at least one option', () => {
  assert.throws(() => parseAssessment({ risks: [risk({ options: [] })] }), /needs at least one option/)
  assert.doesNotThrow(() => parseAssessment({ risks: [risk({ severity: 'info', options: [] })] }))
  assert.throws(() => parseAssessment({ risks: [risk(), risk()] }), /unique/)
  assert.throws(() => parseAssessment({}), /risks must be an array/)
})

test('an empty risk list is a go', () => {
  assert.equal(resolveAssessment({ ...base, risks: [] }, { verdict: 'go', findings: [] }).verdict, 'go')
})

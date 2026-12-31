/**
 * Unit tests for the pure partnership-model matching helpers shared by
 * `alertMatchCounts.ts` (`/alerts/manage` live match counts) and the
 * alert-digest cron — mirrors the exact-match OR semantics
 * `partnershipsQuery.ts`'s real-Supabase branch uses for `/partnerships`'s
 * own `model` filter, so an alert never over- or under-matches relative to
 * what the browse page itself would show.
 * Run: node --experimental-strip-types --test src/lib/partnershipModelFilter.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  parsePartnershipModelList,
  applyPartnershipModelFilter,
  applyPartnershipAlertFilters,
  parsePartnershipAlertExtras,
} from './partnershipModelFilter.ts'

test('parsePartnershipModelList: undefined/empty → []', () => {
  assert.deepEqual(parsePartnershipModelList(undefined), [])
  assert.deepEqual(parsePartnershipModelList(''), [])
})

test('parsePartnershipModelList: single value', () => {
  assert.deepEqual(parsePartnershipModelList('172'), ['172'])
})

test('parsePartnershipModelList: comma-joined multi-select, trims whitespace', () => {
  assert.deepEqual(parsePartnershipModelList('172, 182 ,  206'), ['172', '182', '206'])
})

test('parsePartnershipModelList: drops empty tokens (trailing/double commas)', () => {
  assert.deepEqual(parsePartnershipModelList('172,,182,'), ['172', '182'])
})

// Fake Supabase query-builder: records which filter method was called with
// which args instead of hitting a real database.
function fakeQuery() {
  const calls: { method: string; args: unknown[] }[] = []
  const q: any = {
    eq: (...args: unknown[]) => {
      calls.push({ method: 'eq', args })
      return q
    },
    in: (...args: unknown[]) => {
      calls.push({ method: 'in', args })
      return q
    },
  }
  return { q, calls }
}

test('applyPartnershipModelFilter: no model → query untouched', () => {
  const { q, calls } = fakeQuery()
  const result = applyPartnershipModelFilter(q, undefined)
  assert.equal(result, q)
  assert.deepEqual(calls, [])
})

test('applyPartnershipModelFilter: one model → single .eq (matches browse page)', () => {
  const { q, calls } = fakeQuery()
  applyPartnershipModelFilter(q, '172')
  assert.deepEqual(calls, [{ method: 'eq', args: ['model', '172'] }])
})

test('applyPartnershipModelFilter: multiple models → .in with the full list (OR match)', () => {
  const { q, calls } = fakeQuery()
  applyPartnershipModelFilter(q, '172, 182')
  assert.deepEqual(calls, [{ method: 'in', args: ['model', ['172', '182']] }])
})

test('parsePartnershipAlertExtras: keeps every airport and the budget of a saved search', () => {
  const params = new URLSearchParams('max_buyin=40000&airports=krhv%2CKSJC%2CKRHV&max_monthly=500&share_type=1/4')
  assert.deepEqual(parsePartnershipAlertExtras(params), {
    icaos: ['KRHV', 'KSJC'],
    shareType: '1/4',
    maxBuyIn: 40000,
    maxMonthly: 500,
  })
})

test('parsePartnershipAlertExtras: a plain search adds nothing', () => {
  const extras = parsePartnershipAlertExtras(new URLSearchParams('state=CA&max_buyin='))
  assert.deepEqual(Object.values(extras).filter((v) => v !== undefined), [])
})

test('applyPartnershipAlertFilters: applies share size and budget like the browse page', () => {
  const calls: unknown[][] = []
  const q: any = {
    eq: (...a: unknown[]) => (calls.push(['eq', ...a]), q),
    lte: (...a: unknown[]) => (calls.push(['lte', ...a]), q),
  }
  applyPartnershipAlertFilters(q, { model: '172', shareType: '1/4', maxBuyIn: 40000, maxMonthly: 500 })
  assert.deepEqual(calls, [
    ['eq', 'model', '172'],
    ['eq', 'share_type', '1/4'],
    ['lte', 'monthly_fixed', 500],
    ['lte', 'buy_in_price', 40000],
  ])
})

test('parsePartnershipAlertExtras: one airport stays a single code so its radius applies', () => {
  const extras = parsePartnershipAlertExtras(new URLSearchParams('airports=KRHV&radius=50'))
  assert.equal(extras.icao, 'KRHV')
  assert.equal('icaos' in extras, false)
  assert.equal('icao' in parsePartnershipAlertExtras(new URLSearchParams('airport=KRHV')), false)
})

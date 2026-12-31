/**
 * Worked-example tests for the financial calculators.
 * Run: node --experimental-strip-types --test src/lib/calculators.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  compareSellOrShare,
  computeCost,
  computeEarnings,
  estimateFixedPerYear,
  estimateShareCosts,
  shareFractionFromType,
} from './calculators.ts'

test('shareFractionFromType maps fractional shares', () => {
  assert.equal(shareFractionFromType('1/3'), 1 / 3)
  assert.equal(shareFractionFromType('1/2'), 0.5)
  assert.equal(shareFractionFromType('leaseback'), null)
})

test('cost calculator — 1/3 C172 share worked example', () => {
  const r = computeCost({
    buyIn: 18000,
    monthlyFixed: 320,
    hourlyWet: 85,
    hoursPerMonth: 10,
    shareFraction: 1 / 3,
    capitalRate: 0.05,
    rentalRate: 160,
  })
  assert.equal(r.operatingMonthly, 1170)
  assert.equal(r.allInMonthly, 1245) // + $75/mo capital opportunity cost on $18k @5%
  assert.equal(r.annual, 14940)
  assert.equal(r.trueCostPerHour, 117)
  assert.equal(r.rentingMonthly, 1600)
  assert.equal(r.vsRentingMonthlySavings, 430)
  assert.equal(Math.round(r.fullOwnershipMonthly!), 1810)
  assert.equal(Math.round(r.vsFullOwnershipMonthlySavings!), 640)
  assert.equal(r.breakEvenHoursVsRenting, 320 / (160 - 85)) // monthlyFixed / (rentalRate - hourlyWet)
})

test('cost calculator — break-even hours vs. renting', () => {
  // Normal case: rental beats wet rate, so a break-even point exists.
  const normal = computeCost({ buyIn: 0, monthlyFixed: 300, hourlyWet: 80, hoursPerMonth: 10, rentalRate: 150 })
  assert.equal(normal.breakEvenHoursVsRenting, 300 / (150 - 80))

  // Renting never loses (wet rate >= rental rate) — no break-even exists.
  const neverBeats = computeCost({ buyIn: 0, monthlyFixed: 300, hourlyWet: 150, hoursPerMonth: 10, rentalRate: 150 })
  assert.equal(neverBeats.breakEvenHoursVsRenting, null)

  // No rental rate given — no comparison requested, no divide-by-zero.
  const noRental = computeCost({ buyIn: 0, monthlyFixed: 300, hourlyWet: 80, hoursPerMonth: 10 })
  assert.equal(noRental.breakEvenHoursVsRenting, null)
})

test('cost calculator — zero hours falls back to wet rate for $/hr, no divide-by-zero', () => {
  const r = computeCost({ buyIn: 0, monthlyFixed: 300, hourlyWet: 90, hoursPerMonth: 0 })
  assert.equal(r.operatingMonthly, 300)
  assert.equal(r.trueCostPerHour, 90)
  assert.equal(r.fullOwnershipMonthly, null) // no share fraction provided
})

test('estimateShareCosts — buy-in per share is asking price ÷ shares', () => {
  const rows = estimateShareCosts(300_000)
  const byShares = Object.fromEntries(rows.map((r) => [r.shares, r.buyInPerShare]))
  assert.equal(byShares[1], 300_000) // sole owner buys in at the full asking price
  assert.equal(byShares[2], 150_000)
  assert.equal(byShares[3], 100_000)
  assert.equal(byShares[4], 75_000)
})

test('estimateShareCosts — costPerHour is totalAnnual ÷ 100 (the assumed hrs/yr)', () => {
  const rows = estimateShareCosts(300_000)
  for (const r of rows) {
    assert.equal(r.costPerHour, Math.round(r.totalAnnual / 100))
  }
  // Sole owner carries all fixed cost, so $/hr is highest; more partners → lower $/hr.
  const byShares = Object.fromEntries(rows.map((r) => [r.shares, r.costPerHour]))
  assert.ok(byShares[1] > byShares[2])
  assert.ok(byShares[2] > byShares[3])
})

test('earnings calculator — owner offering 2 shares worked example', () => {
  const r = computeEarnings({
    monthlyFixedTotal: 960,
    sharePrice: 18000,
    sharesOffered: 2,
    monthlyDuesPerShare: 320,
    hourlyWet: 85,
    hourlyCost: 55,
    expectedHoursPerShare: 10,
  })
  assert.equal(r.monthlyDuesIncome, 640)
  assert.equal(r.monthlyHourlyMargin, 600)
  assert.equal(r.monthlyOffset, 1240)
  assert.equal(r.annualOffset, 14880)
  assert.equal(r.upfrontFromBuyIns, 36000)
  assert.ok(Math.abs(r.fixedCoverage - 0.6667) < 0.001)
  assert.equal(r.netMonthlyFixedAfterDues, 320)
  assert.equal(r.partnersToBreakEvenFixed, 3)
  assert.equal(r.upfrontCoversMonthsOfFixedCost, 36000 / 960)
})

test('earnings calculator — upfront buy-in runway (months of fixed cost covered)', () => {
  // Normal case: both a fixed cost and buy-ins exist, so a runway figure exists.
  const normal = computeEarnings({
    monthlyFixedTotal: 960,
    sharePrice: 18000,
    sharesOffered: 2,
    monthlyDuesPerShare: 320,
    hourlyWet: 85,
    hourlyCost: 55,
    expectedHoursPerShare: 10,
  })
  assert.equal(normal.upfrontCoversMonthsOfFixedCost, 36000 / 960) // upfrontFromBuyIns / monthlyFixedTotal

  // No buy-in collected (free shares) — nothing to derive a runway from.
  const noBuyIn = computeEarnings({
    monthlyFixedTotal: 960,
    sharePrice: 0,
    sharesOffered: 2,
    monthlyDuesPerShare: 320,
    hourlyWet: 85,
    hourlyCost: 55,
    expectedHoursPerShare: 10,
  })
  assert.equal(noBuyIn.upfrontCoversMonthsOfFixedCost, null)

  // No fixed cost entered — no divide-by-zero, no fabricated number.
  const noFixedCost = computeEarnings({
    monthlyFixedTotal: 0,
    sharePrice: 18000,
    sharesOffered: 2,
    monthlyDuesPerShare: 320,
    hourlyWet: 85,
    hourlyCost: 55,
    expectedHoursPerShare: 10,
  })
  assert.equal(noFixedCost.upfrontCoversMonthsOfFixedCost, null)
})

test('sell or share: $90k plane, two partners, bought for $60k', () => {
  const r = compareSellOrShare({
    planeValue: 90000, partners: 2, fixedPerYear: 10900, brokerPct: 6, setupCost: 1000,
    costBasis: 60000, gainRatePct: 15, nextPlanePrice: 90000, salesTaxPct: 9,
  })
  assert.equal(r.sharePrice, 30000)
  assert.equal(r.sell.cash, 84600)
  assert.equal(r.share.cash, 59000)
  assert.equal(r.share.keptValue, 30000)
  assert.equal(Math.round(r.fixedSavedPerYear), 7267)
  assert.equal(Math.round(r.sell.taxNow!), 3690) // (90,000 - 5,400 - 60,000) x 15%
  assert.equal(Math.round(r.share.taxNow!), 3000) // (60,000 - 40,000) x 15%
  assert.equal(Math.round(r.taxPutOff!), 690)
  assert.equal(r.nextPlaneSalesTax, 8100)
})

test('sell or share: a loss is no tax, and an unknown cost gives no tax figure', () => {
  const loss = compareSellOrShare({ planeValue: 90000, partners: 1, fixedPerYear: 0, costBasis: 120000, gainRatePct: 15 })
  assert.equal(loss.sell.taxNow, 0)
  assert.equal(loss.share.taxNow, 0)
  assert.equal(loss.taxPutOff, 0)
  const unknown = compareSellOrShare({ planeValue: 90000, partners: 1, fixedPerYear: 0, gainRatePct: 15 })
  assert.equal(unknown.sell.taxNow, null)
  assert.equal(unknown.taxPutOff, null)
})

test('sell or share: bad input never gives NaN', () => {
  const r = compareSellOrShare({ planeValue: NaN, partners: 0, fixedPerYear: NaN, setupCost: 0 })
  assert.equal(r.sharePrice, 0)
  assert.equal(r.keptFraction, 0.5)
  assert.equal(r.share.fixedPerYear, 0)
  assert.equal(estimateFixedPerYear(90000), 10900)
})

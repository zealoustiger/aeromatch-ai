/**
 * Pure financial-calculator math for ClubHanger's decision tools.
 *
 * No DB, no React — just numbers in, numbers out, so the same functions back both
 * the standalone /tools pages and the compact embeds, and are unit-testable.
 * All money values are whole USD (matching the listing schema).
 */

/** Map a share type to the ownership fraction it represents (null when not fractional). */
export function shareFractionFromType(shareType: string | null | undefined): number | null {
  switch (shareType) {
    case '1/2':
      return 1 / 2
    case '1/3':
      return 1 / 3
    case '1/4':
      return 1 / 4
    default:
      return null
  }
}

export interface CostInputs {
  /** One-time buy-in for this share (USD). */
  buyIn: number
  /** This pilot's monthly fixed cost share (USD/mo). */
  monthlyFixed: number
  /** Wet (fuel-inclusive) hourly rate (USD/hr). */
  hourlyWet: number
  /** Expected hours flown per month. */
  hoursPerMonth: number
  /** Fraction of the aircraft this share represents (e.g. 1/3). Used for the full-ownership comparison. */
  shareFraction?: number | null
  /** Annual opportunity cost rate applied to the buy-in capital (e.g. 0.05). Default 0. */
  capitalRate?: number
  /** Comparable hourly rental/club rate for the "vs. renting" comparison (USD/hr). */
  rentalRate?: number
}

export interface CostResult {
  /** Operating cost per month (fixed + hourly), excluding capital. */
  operatingMonthly: number
  /** Operating cost + monthly opportunity cost of the buy-in capital. */
  allInMonthly: number
  /** allInMonthly × 12. */
  annual: number
  /** True $/hr including fixed costs spread over the flown hours. */
  trueCostPerHour: number
  /** Monthly cost of flying the same hours at the comparable rental rate. */
  rentingMonthly: number
  /** Positive = partnership saves this much vs. renting each month. */
  vsRentingMonthlySavings: number
  /** Estimated monthly cost of sole ownership flying the same hours (null if share unknown). */
  fullOwnershipMonthly: number | null
  /** Positive = partnership saves this much vs. full ownership each month (null if share unknown). */
  vsFullOwnershipMonthlySavings: number | null
  /** Hours/month needed for this share to cost less than renting (null if renting can never lose, i.e. hourlyWet >= rentalRate, or no rentalRate given). */
  breakEvenHoursVsRenting: number | null
}

export function computeCost(input: CostInputs): CostResult {
  const buyIn = Math.max(0, input.buyIn || 0)
  const monthlyFixed = Math.max(0, input.monthlyFixed || 0)
  const hourlyWet = Math.max(0, input.hourlyWet || 0)
  const hours = Math.max(0, input.hoursPerMonth || 0)
  const capitalRate = Math.max(0, input.capitalRate ?? 0)
  const rentalRate = Math.max(0, input.rentalRate ?? 0)
  const frac = input.shareFraction ?? null

  const operatingMonthly = monthlyFixed + hourlyWet * hours
  const capitalMonthly = (buyIn * capitalRate) / 12
  const allInMonthly = operatingMonthly + capitalMonthly
  const annual = allInMonthly * 12
  const trueCostPerHour = hours > 0 ? operatingMonthly / hours : hourlyWet

  const rentingMonthly = rentalRate * hours
  const vsRentingMonthlySavings = rentingMonthly - operatingMonthly

  // Break-even: monthlyFixed + hourlyWet*h = rentalRate*h  =>  h = monthlyFixed / (rentalRate - hourlyWet)
  const breakEvenHoursVsRenting =
    rentalRate > hourlyWet ? monthlyFixed / (rentalRate - hourlyWet) : null

  // Full ownership: the same hourly, but you carry ALL of the fixed cost
  // (your share's fixed scaled up by 1/fraction).
  let fullOwnershipMonthly: number | null = null
  let vsFullOwnershipMonthlySavings: number | null = null
  if (frac && frac > 0) {
    const fullFixed = monthlyFixed / frac
    fullOwnershipMonthly = fullFixed + hourlyWet * hours
    vsFullOwnershipMonthlySavings = fullOwnershipMonthly - operatingMonthly
  }

  return {
    operatingMonthly,
    allInMonthly,
    annual,
    trueCostPerHour,
    rentingMonthly,
    vsRentingMonthlySavings,
    fullOwnershipMonthly,
    vsFullOwnershipMonthlySavings,
    breakEvenHoursVsRenting,
  }
}

export interface OwnershipEstimate {
  insuranceAnnual: number
  hangarAnnual: number
  annualInspection: number
  hoursPerYear: number
  operatingPerHour: number
  operatingAnnual: number
  totalAnnual: number
  totalMonthly: number
}

/** Rough-estimate sole-ownership cost from asking price only. All figures are
 *  typical US piston-GA averages — not an appraisal or quote. */
export function estimateOwnershipCost(askingPrice: number): OwnershipEstimate {
  const insuranceAnnual = Math.round(askingPrice * 0.01)
  const hangarAnnual = 7500
  const annualInspection = 2500
  const hoursPerYear = 100
  const operatingPerHour = 120
  const operatingAnnual = hoursPerYear * operatingPerHour
  const totalAnnual = insuranceAnnual + hangarAnnual + annualInspection + operatingAnnual
  return {
    insuranceAnnual,
    hangarAnnual,
    annualInspection,
    hoursPerYear,
    operatingPerHour,
    operatingAnnual,
    totalAnnual,
    totalMonthly: Math.round(totalAnnual / 12),
  }
}

export interface ShareCostRow {
  /** Number of equal shares (1 = sole owner, 2 = half share, etc.). */
  shares: number
  label: string
  /** One-time capital to buy into this share = asking price ÷ shares (whole USD). */
  buyInPerShare: number
  /** Fixed costs allocated to this share per year (insurance + hangar + annual + engine reserve, ÷ shares). */
  fixedPerShareAnnual: number
  /** Variable operating costs per year — same for every partner since each flies the same hours. */
  operatingAnnual: number
  totalAnnual: number
  totalMonthly: number
  /** True cost per flight hour at the given hrs/yr = totalAnnual ÷ hoursPerYear (whole USD). */
  costPerHour: number
}

/** Default annual hours flown assumed by `estimateShareCosts` (also drives the fuel/oil line). */
export const ASSUMED_HOURS_PER_YEAR = 100

/**
 * Returns per-share ownership cost rows for 1 (sole), 2, 3, and 4 equal partners.
 *
 * Fixed costs (insurance, hangar, annual inspection, optional engine reserve) are
 * split equally; operating costs (fuel/oil) stay the same regardless of N partners
 * because each partner flies the same assumed hours.
 */
export function estimateShareCosts(
  askingPrice: number,
  engineReservePerYear = 0,
  hoursPerYear = ASSUMED_HOURS_PER_YEAR
): ShareCostRow[] {
  const insuranceAnnual = Math.round(askingPrice * 0.01)
  const hangarAnnual = 7_500
  const annualInspection = 2_500
  const fixedTotal = insuranceAnnual + hangarAnnual + annualInspection + Math.round(engineReservePerYear)
  const operatingAnnual = hoursPerYear * 120 // hrs/yr × $120/hr fuel+oil

  return [
    { shares: 1, label: 'Full ownership (sole)' },
    { shares: 2, label: '1/2 share' },
    { shares: 3, label: '1/3 share' },
    { shares: 4, label: '1/4 share' },
  ].map(({ shares, label }) => {
    const fixedPerShareAnnual = Math.round(fixedTotal / shares)
    const totalAnnual = fixedPerShareAnnual + operatingAnnual
    return {
      shares,
      label,
      buyInPerShare: Math.round(askingPrice / shares),
      fixedPerShareAnnual,
      operatingAnnual,
      totalAnnual,
      totalMonthly: Math.round(totalAnnual / 12),
      costPerHour: hoursPerYear > 0 ? Math.round(totalAnnual / hoursPerYear) : 0,
    }
  })
}

export interface EarningsInputs {
  /** Full aircraft monthly fixed cost the owner carries today (USD/mo). */
  monthlyFixedTotal: number
  /** One-time buy-in charged to each partner (USD). */
  sharePrice: number
  /** Number of partners (shares) brought in. */
  sharesOffered: number
  /** Monthly fixed dues each partner pays the owner (USD/mo). */
  monthlyDuesPerShare: number
  /** Wet rate charged to partners (USD/hr). */
  hourlyWet: number
  /** Owner's variable cost per flown hour — fuel/oil/reserves (USD/hr). */
  hourlyCost: number
  /** Average hours each partner flies per month. */
  expectedHoursPerShare: number
}

export interface EarningsResult {
  /** Monthly income from partner dues. */
  monthlyDuesIncome: number
  /** Monthly margin from partner flying (wet − cost) × partner-hours. */
  monthlyHourlyMargin: number
  /** Total monthly offset/earnings to the owner. */
  monthlyOffset: number
  /** monthlyOffset × 12. */
  annualOffset: number
  /** One-time capital collected from buy-ins. */
  upfrontFromBuyIns: number
  /** Share of the owner's fixed cost covered by dues (0–1+). */
  fixedCoverage: number
  /** Owner's net monthly fixed burden after dues (negative = net positive). */
  netMonthlyFixedAfterDues: number
  /** Partners needed for dues alone to fully cover the owner's fixed cost. */
  partnersToBreakEvenFixed: number | null
  /** Months of the aircraft's full monthly fixed cost the one-time buy-ins alone would cover, if set aside as a reserve (null if there's no fixed cost or no buy-in to derive this from). */
  upfrontCoversMonthsOfFixedCost: number | null
}

export function computeEarnings(input: EarningsInputs): EarningsResult {
  const monthlyFixedTotal = Math.max(0, input.monthlyFixedTotal || 0)
  const sharePrice = Math.max(0, input.sharePrice || 0)
  const shares = Math.max(0, Math.floor(input.sharesOffered || 0))
  const duesPerShare = Math.max(0, input.monthlyDuesPerShare || 0)
  const hourlyWet = Math.max(0, input.hourlyWet || 0)
  const hourlyCost = Math.max(0, input.hourlyCost || 0)
  const hoursPerShare = Math.max(0, input.expectedHoursPerShare || 0)

  const monthlyDuesIncome = shares * duesPerShare
  const monthlyHourlyMargin = (hourlyWet - hourlyCost) * shares * hoursPerShare
  const monthlyOffset = monthlyDuesIncome + monthlyHourlyMargin
  const annualOffset = monthlyOffset * 12
  const upfrontFromBuyIns = shares * sharePrice
  const fixedCoverage = monthlyFixedTotal > 0 ? monthlyDuesIncome / monthlyFixedTotal : 0
  const netMonthlyFixedAfterDues = monthlyFixedTotal - monthlyDuesIncome
  const partnersToBreakEvenFixed = duesPerShare > 0 ? Math.ceil(monthlyFixedTotal / duesPerShare) : null
  const upfrontCoversMonthsOfFixedCost =
    monthlyFixedTotal > 0 && upfrontFromBuyIns > 0 ? upfrontFromBuyIns / monthlyFixedTotal : null

  return {
    monthlyDuesIncome,
    monthlyHourlyMargin,
    monthlyOffset,
    annualOffset,
    upfrontFromBuyIns,
    fixedCoverage,
    netMonthlyFixedAfterDues,
    partnersToBreakEvenFixed,
    upfrontCoversMonthsOfFixedCost,
  }
}

export interface SellOrShareInputs {
  /** What the whole plane would sell for (USD). */
  planeValue: number
  /** Partners the owner brings in. Shares are equal, so the owner keeps 1 / (partners + 1). */
  partners: number
  /** Hangar, insurance, annual inspection and other yearly costs that don't depend on hours (USD/yr). */
  fixedPerYear: number
  /** Broker's cut of a full sale, 0-100. Zero when the owner sells it themselves. */
  brokerPct?: number
  /** One-time cost of setting the partnership up (USD). */
  setupCost?: number
  /** What the owner has in the plane: purchase price plus improvements. Null when not given. */
  costBasis?: number | null
  /** Federal long-term capital gains rate, 0-100. */
  gainRatePct?: number
  /** Price of the plane they'd buy later if they sold this one, and the sales tax on it (0-100). */
  nextPlanePrice?: number
  salesTaxPct?: number
}

export interface SellOrShareSide {
  /** Money in hand after the broker or setup cost, before income tax. */
  cash: number
  /** Value of the part of the plane still owned. */
  keptValue: number
  /** Yearly fixed cost still carried. */
  fixedPerYear: number
  /** Estimated federal tax on the gain now. Null when the cost basis is unknown. */
  taxNow: number | null
}

export interface SellOrShareResult {
  sharePrice: number
  /** Fraction of the plane the owner keeps. */
  keptFraction: number
  sell: SellOrShareSide
  share: SellOrShareSide
  brokerFee: number
  fixedSavedPerYear: number
  /** Tax on the gain that sharing puts off (it is still owed when the kept share is sold). */
  taxPutOff: number | null
  /** Sales tax on a replacement plane the owner no longer needs to buy. */
  nextPlaneSalesTax: number
}

/** Yearly hangar, insurance and annual inspection, from the same rules of thumb as the listing page. */
export function estimateFixedPerYear(planeValue: number): number {
  const e = estimateOwnershipCost(Math.max(0, planeValue || 0))
  return e.insuranceAnnual + e.hangarAnnual + e.annualInspection
}

/**
 * Selling the whole plane against selling equal shares and keeping one.
 *
 * Tax covers a plane flown for personal use only. Selling part of a property
 * spreads its cost over the parts and taxes each sale on its own (26 CFR
 * 1.61-6(a)); a loss on personal-use property isn't deductible (IRS Pub. 544),
 * so a loss is zero tax, never a credit. Depreciated business planes are taxed
 * differently and must not be run through this.
 */
export function compareSellOrShare(input: SellOrShareInputs): SellOrShareResult {
  const pos = (n: number | null | undefined) => (Number.isFinite(n) ? Math.max(0, n as number) : 0)
  const pct = (n: number | null | undefined) => Math.min(100, pos(n)) / 100
  const value = pos(input.planeValue)
  const partners = Math.max(1, Math.floor(pos(input.partners)))
  const fixed = pos(input.fixedPerYear)
  const setup = pos(input.setupCost)
  const rate = pct(input.gainRatePct)
  const basis = input.costBasis == null ? null : pos(input.costBasis)

  const sharePrice = value / (partners + 1)
  const keptFraction = 1 / (partners + 1)
  const soldFraction = 1 - keptFraction
  const sold = sharePrice * partners
  const brokerFee = value * pct(input.brokerPct)

  const sellTax = basis == null ? null : Math.max(0, value - brokerFee - basis) * rate
  const shareTax = basis == null ? null : Math.max(0, sold - basis * soldFraction) * rate

  return {
    sharePrice,
    keptFraction,
    sell: { cash: value - brokerFee, keptValue: 0, fixedPerYear: 0, taxNow: sellTax },
    share: { cash: sold - setup, keptValue: sharePrice, fixedPerYear: fixed * keptFraction, taxNow: shareTax },
    brokerFee,
    fixedSavedPerYear: fixed * soldFraction,
    taxPutOff: sellTax == null || shareTax == null ? null : Math.max(0, sellTax - shareTax),
    nextPlaneSalesTax: pos(input.nextPlanePrice) * pct(input.salesTaxPct),
  }
}

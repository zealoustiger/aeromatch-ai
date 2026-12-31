'use client'

import { useMemo, useState } from 'react'
import Link from 'next/link'
import { ArrowRight } from 'lucide-react'
import { track } from '@/lib/analytics'
import { compareSellOrShare, estimateFixedPerYear } from '@/lib/calculators'

const money = (n: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(Math.round(n))

const PARTNER_OPTIONS = [1, 2, 3, 4]
const KEPT: Record<number, string> = { 1: 'half', 2: 'a third', 3: 'a quarter', 4: 'a fifth' }
const SHARE_TYPE: Record<number, string> = { 1: '1/2', 2: '1/3', 3: '1/4', 4: 'other' }

/** Blank stays blank, so clearing a field to retype doesn't leave a stray 0. */
function NumberField({
  label,
  hint,
  value,
  onChange,
  prefix,
  suffix,
  step = 1,
}: {
  label: string
  hint?: string
  value: number | null
  onChange: (n: number | null) => void
  prefix?: string
  suffix?: string
  step?: number
}) {
  return (
    <label className="block text-sm font-medium text-slate-700">
      {label}
      <span className="mt-1 flex items-center rounded-lg border border-slate-300 bg-white focus-within:border-sky-500 focus-within:ring-1 focus-within:ring-sky-500">
        {prefix && <span className="pl-3 text-sm text-slate-500">{prefix}</span>}
        <input
          type="number"
          inputMode="decimal"
          min={0}
          step={step}
          value={value ?? ''}
          onChange={(e) => {
            const n = parseFloat(e.target.value)
            onChange(Number.isFinite(n) ? Math.max(0, n) : null)
          }}
          className="w-full bg-transparent px-3 py-2 text-base text-slate-900 focus:outline-none sm:text-sm"
        />
        {suffix && <span className="whitespace-nowrap pr-3 text-sm text-slate-500">{suffix}</span>}
      </span>
      {hint && <span className="mt-1 block text-xs font-normal text-slate-500">{hint}</span>}
    </label>
  )
}

export interface SellOrShareAircraft {
  make?: string | null
  model?: string | null
  year?: number | null
}

export default function SellOrShareCalculator({
  initialPrice = 90_000,
  initialPartners = 2,
  aircraft,
}: {
  initialPrice?: number
  initialPartners?: number
  aircraft?: SellOrShareAircraft
}) {
  const [price, setPrice] = useState<number | null>(initialPrice)
  const [partners, setPartners] = useState(initialPartners)
  // Follows the price until the owner types their own figure.
  const [fixedEdit, setFixedEdit] = useState<{ value: number | null } | null>(null)
  const [paid, setPaid] = useState<number | null>(null)
  const [gainRate, setGainRate] = useState<number | null>(15)
  const [business, setBusiness] = useState(false)
  const [brokerPct, setBrokerPct] = useState<number | null>(0)
  const [setupCost, setSetupCost] = useState<number | null>(1_000)
  const [nextPrice, setNextPrice] = useState<number | null>(null)
  const [salesTax, setSalesTax] = useState<number | null>(null)

  const value = price ?? 0
  const fixed = fixedEdit ? fixedEdit.value : estimateFixedPerYear(value)

  const r = useMemo(
    () =>
      compareSellOrShare({
        planeValue: value,
        partners,
        fixedPerYear: fixed ?? 0,
        brokerPct: brokerPct ?? 0,
        setupCost: setupCost ?? 0,
        costBasis: business ? null : paid,
        gainRatePct: gainRate ?? 0,
        nextPlanePrice: nextPrice ?? 0,
        salesTaxPct: salesTax ?? 0,
      }),
    [value, partners, fixed, brokerPct, setupCost, business, paid, gainRate, nextPrice, salesTax]
  )

  const taxText = (n: number | null) => (n != null ? money(n) : business ? 'Ask your accountant' : 'Add what you paid')
  const rows = [
    { label: 'Cash to you', sell: money(r.sell.cash), share: money(r.share.cash) },
    { label: 'Plane you still own', sell: 'None', share: `${money(r.share.keptValue)} (${KEPT[partners]})` },
    { label: 'Federal tax on the gain now', sell: taxText(r.sell.taxNow), share: taxText(r.share.taxNow) },
    { label: 'Fixed costs you pay a year', sell: money(0), share: money(r.share.fixedPerYear) },
    { label: 'Your flying', sell: 'Rent or buy again', share: 'Same plane, shared schedule' },
  ]

  const postParams = new URLSearchParams()
  if (aircraft?.make) postParams.set('make', aircraft.make)
  if (aircraft?.model) postParams.set('model', aircraft.model)
  if (aircraft?.year) postParams.set('year', String(aircraft.year))
  postParams.set('share_type', SHARE_TYPE[partners])
  postParams.set('total_shares', String(partners + 1))
  postParams.set('shares_available', String(partners))
  if (value > 0) postParams.set('buy_in_price', String(Math.round(r.sharePrice)))

  return (
    <div className="space-y-6">
      <div className="ch-panel p-5 sm:p-6">
        <div className="grid gap-4 sm:grid-cols-2">
          <NumberField label="What the whole plane is worth" value={price} onChange={setPrice} prefix="$" step={1000} />
          <NumberField
            label="Fixed costs a year"
            hint="Hangar, insurance and annual. We guess this from the price, so use your own number."
            value={fixed}
            onChange={(n) => setFixedEdit({ value: n })}
            prefix="$"
            step={100}
          />
        </div>

        <fieldset className="mt-5">
          <legend className="text-sm font-medium text-slate-700">Partners you bring in</legend>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {PARTNER_OPTIONS.map((n) => (
              <button
                key={n}
                type="button"
                aria-pressed={partners === n}
                onClick={() => setPartners(n)}
                className={`rounded-xl px-3 py-3 text-left ring-1 transition-colors ${
                  partners === n ? 'bg-sky-600 text-white ring-sky-600' : 'bg-white text-slate-700 ring-slate-200 hover:ring-sky-400'
                }`}
              >
                <span className="block text-sm font-semibold">
                  {n} partner{n === 1 ? '' : 's'}
                </span>
                <span className={`block text-sm tabular-nums ${partners === n ? 'text-sky-50' : 'text-slate-500'}`}>
                  {money(value / (n + 1))} each
                </span>
              </button>
            ))}
          </div>
        </fieldset>
      </div>

      <div className="rounded-2xl bg-sky-50 p-5 ring-1 ring-sky-100 sm:p-6" aria-live="polite">
        <p className="text-lg font-semibold leading-snug text-slate-900 sm:text-xl">
          Collect {money(r.share.cash)}, keep {KEPT[partners]} of the plane, and cut your fixed costs by{' '}
          {money(r.fixedSavedPerYear)} a year.
        </p>
        <p className="mt-2 text-sm text-slate-600">
          Selling outright brings in {money(Math.abs(r.sell.cash - r.share.cash))}{' '}
          {r.sell.cash >= r.share.cash ? 'more' : 'less'} cash today and ends your fixed costs, but you no longer have a plane.
        </p>
      </div>

      <div className="ch-panel p-5 sm:p-6">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-slate-200 text-left text-slate-500">
              <th scope="col" className="pb-2 pr-3 font-medium">
                <span className="sr-only">Item</span>
              </th>
              <th scope="col" className="pb-2 pr-3 font-medium">Sell it all</th>
              <th scope="col" className="pb-2 font-semibold text-sky-700">Share it</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((row) => (
              <tr key={row.label} className="align-top">
                <th scope="row" className="py-3 pr-3 text-left font-normal text-slate-600">{row.label}</th>
                <td className="py-3 pr-3 tabular-nums text-slate-700">{row.sell}</td>
                <td className="py-3 font-semibold tabular-nums text-slate-900">{row.share}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {((r.taxPutOff ?? 0) > 0 || r.brokerFee > 0 || r.nextPlaneSalesTax > 0) && (
          <div className="mt-4 border-t border-slate-100 pt-4 text-sm text-slate-700">
            <h2 className="font-semibold text-slate-900">Costs of a full sale you avoid or put off</h2>
            <ul className="mt-2 space-y-2">
            {(r.taxPutOff ?? 0) > 0 && (
              <li>
                <strong>{money(r.taxPutOff!)}</strong> of federal tax put off until you sell the share you kept.
              </li>
            )}
            {r.brokerFee > 0 && (
              <li>
                <strong>{money(r.brokerFee)}</strong> broker fee avoided, if you find the partners yourself.
              </li>
            )}
            {r.nextPlaneSalesTax > 0 && (
              <li>
                <strong>{money(r.nextPlaneSalesTax)}</strong> sales tax on the next plane, avoided if you keep this one.
              </li>
            )}
            </ul>
          </div>
        )}

        <details className="mt-4 border-t border-slate-100 pt-4">
          <summary className="cursor-pointer text-sm font-semibold text-sky-700">Add taxes and selling costs</summary>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <NumberField label="What you have in the plane" hint="What you paid, plus improvements." value={paid} onChange={setPaid} prefix="$" step={1000} />
            <NumberField label="Your federal long-term gains rate" hint="15% for most people with a gain. 0% or 20% for some." value={gainRate} onChange={setGainRate} suffix="%" />
            <NumberField label="Broker fee on a full sale" hint="Leave at 0 if you would sell it yourself." value={brokerPct} onChange={setBrokerPct} suffix="%" step={0.5} />
            <NumberField label="Cost to set up the partnership" hint="Our guess. A lawyer may cost more." value={setupCost} onChange={setSetupCost} prefix="$" step={100} />
            <NumberField label="Price of your next plane" hint="Only if you would sell this one and buy another." value={nextPrice} onChange={setNextPrice} prefix="$" step={1000} />
            <NumberField label="Sales tax where you would keep it" value={salesTax} onChange={setSalesTax} suffix="%" step={0.25} />
          </div>
          <label className="mt-4 flex items-start gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={business} onChange={(e) => setBusiness(e.target.checked)} className="mt-0.5 h-4 w-4" />
            I have taken depreciation on this plane for a business
          </label>
          {business && (
            <p className="mt-2 text-sm text-slate-600">
              Gain up to the depreciation you took is usually taxed as ordinary income, so this calculator leaves the tax
              out. Ask your accountant about both options.
            </p>
          )}
        </details>
      </div>

      <Link
        href={`/partnerships/new?${postParams.toString()}`}
        onClick={() => track('sell_or_share_post_clicked', { partners, plane_value: value })}
        className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-sky-600 px-5 py-3 text-base font-semibold text-white hover:bg-sky-700 sm:w-auto"
      >
        Post these shares for free <ArrowRight className="h-4 w-4" />
      </Link>
    </div>
  )
}

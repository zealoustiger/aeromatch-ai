import type { Metadata } from 'next'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { ArrowLeft, Plane, Gauge } from 'lucide-react'
import { SITE_NAME } from '@/lib/seo'
import { getPilotContext, type FlightAircraftRow } from '@/lib/brief/server'
import { DEFAULT_CAPS } from '@/lib/brief/types'
import { saveMinimums, saveAircraft, deleteAircraft } from '../actions'

export const metadata: Metadata = {
  title: { absolute: `Minimums & aircraft | ${SITE_NAME}` },
  robots: { index: false, follow: false },
}

const input =
  'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500'
const labelCls = 'block text-xs font-medium uppercase tracking-wide text-slate-500'
const button = 'inline-flex items-center justify-center rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-sky-700'

function Num({ name, label, value, unit, step = 1 }: { name: string; label: string; value: number | null; unit: string; step?: number }) {
  return (
    <label>
      <span className={labelCls}>
        {label} <span className="normal-case text-slate-400">({unit})</span>
      </span>
      <input name={name} type="number" step={step} defaultValue={value ?? ''} className={input} />
    </label>
  )
}

function Check({ name, label, hint, checked }: { name: string; label: string; hint?: string; checked: boolean }) {
  return (
    <label className="flex items-start gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-2.5">
      <input name={name} type="checkbox" defaultChecked={checked} className="mt-0.5 h-4 w-4 rounded border-slate-300 text-sky-600 focus:ring-sky-500" />
      <span>
        <span className="block text-sm font-medium text-slate-800">{label}</span>
        {hint && <span className="block text-xs text-slate-500">{hint}</span>}
      </span>
    </label>
  )
}

function AircraftForm({ a }: { a: FlightAircraftRow | null }) {
  const c = a?.caps ?? DEFAULT_CAPS
  return (
    <form action={saveAircraft} className="space-y-4">
      {a && <input type="hidden" name="id" value={a.id} />}
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <label>
          <span className={labelCls}>Tail number</span>
          <input name="tail" required defaultValue={a?.tail ?? ''} placeholder="N123AB" className={`${input} uppercase`} />
        </label>
        <label className="sm:col-span-2">
          <span className={labelCls}>Name</span>
          <input name="label" defaultValue={a?.label ?? ''} placeholder="Cirrus SR22T" className={input} />
        </label>
        <label>
          <span className={labelCls}>Type code</span>
          <input name="type" defaultValue={c.type} placeholder="S22T" className={`${input} uppercase`} />
        </label>
        <Num name="serviceCeilingFt" label="Service ceiling" unit="ft" value={c.serviceCeilingFt} step={500} />
        <Num name="cruiseTasKt" label="Cruise speed" unit="kt TAS" value={c.cruiseTasKt} />
        <Num name="maxDemoCrosswindKt" label="Demonstrated crosswind" unit="kt" value={c.maxDemoCrosswindKt} />
        <Num name="minRunwayFt" label="Minimum runway" unit="ft" value={c.minRunwayFt} step={100} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Check name="fiki" label="Certified for known icing (FIKI)" hint="Leave off for TKS “no-hazard” systems." checked={c.fiki} />
        <Check name="ifrEquipped" label="IFR equipped" checked={c.ifrEquipped} />
        <Check name="oxygen" label="Supplemental oxygen on board" checked={c.oxygen} />
        <Check name="turbo" label="Turbocharged" hint="Softens density-altitude warnings." checked={c.turbo} />
        <Check name="isDefault" label="My default aircraft" checked={a?.is_default ?? false} />
      </div>
      <button type="submit" className={button}>
        {a ? 'Save aircraft' : 'Add aircraft'}
      </button>
    </form>
  )
}

export default async function BriefSettingsPage({ searchParams }: { searchParams: Promise<{ saved?: string; error?: string }> }) {
  const { saved, error } = await searchParams
  const ctx = await getPilotContext()
  if (!ctx) redirect('/auth?next=/brief/settings')
  const m = ctx.minimums

  return (
    <div className="mx-auto max-w-4xl px-4 py-10 sm:px-6 lg:px-8">
      <Link href="/brief" className="inline-flex items-center gap-1.5 text-sm font-medium text-sky-700 hover:underline">
        <ArrowLeft className="h-4 w-4" /> Flight Brief
      </Link>
      <h1 className="mt-3 text-2xl font-bold text-slate-900">Minimums &amp; aircraft</h1>
      <p className="mt-1 text-slate-600">Every brief is judged against these. Changing them re-scores your saved briefs straight away.</p>

      {saved && (
        <p className="mt-5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {saved === 'minimums' ? 'Minimums saved.' : `${saved} saved.`}
        </p>
      )}
      {error === 'tail' && <p className="mt-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">Enter a tail number.</p>}

      <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          <Gauge className="h-5 w-5 text-sky-600" /> Personal minimums
        </h2>
        {!ctx.minimumsSaved && <p className="mt-1 text-sm text-slate-500">These are starting defaults. Adjust them and save.</p>}
        <form action={saveMinimums} className="mt-4 space-y-6">
          <div className="grid gap-3 sm:grid-cols-3">
            <Check name="instrumentRated" label="Instrument rated" checked={m.instrumentRated} />
            <Check name="instrumentCurrent" label="Instrument current" hint="Six approaches in six months." checked={m.instrumentCurrent} />
            <Check name="nightOk" label="I fly at night" checked={m.nightOk} />
          </div>
          <fieldset>
            <legend className="text-sm font-semibold text-slate-800">Ceiling and visibility</legend>
            <div className="mt-2 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Num name="vfrCeilingFt" label="VFR day ceiling" unit="ft" value={m.vfrCeilingFt} step={100} />
              <Num name="vfrVisSm" label="VFR day visibility" unit="SM" value={m.vfrVisSm} />
              <span className="hidden sm:block" />
              <Num name="vfrNightCeilingFt" label="VFR night ceiling" unit="ft" value={m.vfrNightCeilingFt} step={100} />
              <Num name="vfrNightVisSm" label="VFR night visibility" unit="SM" value={m.vfrNightVisSm} />
              <span className="hidden sm:block" />
              <Num name="ifrCeilingFt" label="IFR ceiling" unit="ft" value={m.ifrCeilingFt} step={100} />
              <Num name="ifrVisSm" label="IFR visibility" unit="SM" value={m.ifrVisSm} />
            </div>
          </fieldset>
          <fieldset>
            <legend className="text-sm font-semibold text-slate-800">Wind and turbulence</legend>
            <div className="mt-2 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Num name="maxWindKt" label="Max surface wind" unit="kt" value={m.maxWindKt} />
              <Num name="maxGustKt" label="Max gust" unit="kt" value={m.maxGustKt} />
              <Num name="maxGustSpreadKt" label="Max gust spread" unit="kt" value={m.maxGustSpreadKt} />
              <Num name="maxCrosswindKt" label="Max crosswind" unit="kt" value={m.maxCrosswindKt} />
              <label>
                <span className={labelCls}>Max turbulence</span>
                <select name="maxTurbulence" defaultValue={m.maxTurbulence} className={input}>
                  <option value="light">Light</option>
                  <option value="moderate">Moderate</option>
                </select>
              </label>
            </div>
          </fieldset>
          <fieldset>
            <legend className="text-sm font-semibold text-slate-800">Fuel, runway and performance</legend>
            <div className="mt-2 grid grid-cols-2 gap-4 sm:grid-cols-3">
              <Num name="minFuelReserveMin" label="Fuel reserve at landing" unit="min" value={m.minFuelReserveMin} step={5} />
              <Num name="minRunwayFt" label="Shortest runway I use" unit="ft" value={m.minRunwayFt} step={100} />
              <Num name="maxDensityAltFt" label="Max density altitude" unit="ft" value={m.maxDensityAltFt} step={500} />
            </div>
          </fieldset>
          <button type="submit" className={button}>
            Save minimums
          </button>
        </form>
      </section>

      <section className="mt-8">
        <h2 className="flex items-center gap-2 text-base font-semibold text-slate-900">
          <Plane className="h-5 w-5 text-sky-600" /> Aircraft
        </h2>
        <p className="mt-1 text-sm text-slate-500">What each aircraft can and cannot do. Check the numbers against the POH: imported values come from ForeFlight.</p>
        <div className="mt-4 space-y-3">
          {ctx.aircraft.map((a) => (
            <details key={a.id} className="group rounded-2xl border border-slate-200 bg-white shadow-sm" open={saved === a.tail}>
              <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-3 gap-y-1 px-5 py-4">
                <span className="font-semibold text-slate-900">{a.tail}</span>
                <span className="text-slate-600">{a.label}</span>
                {a.is_default && <span className="rounded-full bg-sky-100 px-2 py-0.5 text-xs font-semibold text-sky-800">Default</span>}
                <span className="ml-auto flex flex-wrap gap-1.5 text-xs">
                  <span className={`rounded-full px-2 py-0.5 font-medium ${a.caps.fiki ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-100 text-slate-600'}`}>{a.caps.fiki ? 'FIKI' : 'No ice protection'}</span>
                  {a.caps.serviceCeilingFt != null && <span className="rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-600">Ceiling {a.caps.serviceCeilingFt.toLocaleString('en-US')} ft</span>}
                  {a.caps.maxDemoCrosswindKt == null && <span className="rounded-full bg-amber-100 px-2 py-0.5 font-medium text-amber-900">Crosswind not set</span>}
                </span>
              </summary>
              <div className="border-t border-slate-100 px-5 py-4">
                <AircraftForm a={a} />
                <form action={deleteAircraft} className="mt-3">
                  <input type="hidden" name="id" value={a.id} />
                  <button type="submit" className="text-sm font-medium text-red-600 hover:underline">
                    Remove {a.tail}
                  </button>
                </form>
              </div>
            </details>
          ))}
          <details className="rounded-2xl border border-dashed border-slate-300 bg-white" open={ctx.aircraft.length === 0}>
            <summary className="cursor-pointer list-none px-5 py-4 text-sm font-semibold text-sky-700">+ Add an aircraft</summary>
            <div className="border-t border-slate-100 px-5 py-4">
              <AircraftForm a={null} />
            </div>
          </details>
        </div>
      </section>
    </div>
  )
}

'use client'

import { useState, useSyncExternalStore } from 'react'
import { useFormStatus } from 'react-dom'
import { queueFlightBrief, queueFlightSync } from '@/app/brief/actions'

export type SavedFlight = {
  id: string
  dep: string
  dest: string
  route: string | null
  rules: string | null
  cruiseAltFt: number | null
  etdMs: number | null
  tail: string | null
}

const pad = (n: number) => String(n).padStart(2, '0')
const toLocalInput = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const nextHalfHour = () => {
  const d = new Date(Date.now() + 3600000)
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0)
  return d.getTime()
}

const subscribeNever = () => () => {}

function Go({ children }: { children: string }) {
  const { pending } = useFormStatus()
  return (
    <button type="submit" disabled={pending} className="rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white shadow-sm hover:bg-sky-700 disabled:cursor-wait disabled:bg-sky-400">
      {pending ? 'Sending…' : children}
    </button>
  )
}

function Row({ f }: { f: SavedFlight }) {
  // "Now" is fixed at mount so render stays pure.
  const [now] = useState(() => Date.now())
  const future = f.etdMs != null && f.etdMs > now
  // A saved plan whose time has passed is re-briefed for a time you choose.
  const [local, setLocal] = useState(() => toLocalInput(f.etdMs != null && f.etdMs > Date.now() ? f.etdMs : nextHalfHour()))
  const chosenMs = new Date(local).getTime()
  const changed = !future || Math.abs(chosenMs - (f.etdMs as number)) > 60000
  return (
    <li className="py-3">
      <form action={queueFlightBrief} className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <input type="hidden" name="planId" value={f.id} />
        <input type="hidden" name="etd" value={changed && Number.isFinite(chosenMs) ? new Date(chosenMs).toISOString() : ''} />
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-slate-900">
            {f.dep} → {f.dest}
            <span className="ml-2 text-sm font-normal text-slate-500">
              {[f.rules, f.cruiseAltFt ? `${f.cruiseAltFt.toLocaleString('en-US')} ft` : null, f.tail].filter(Boolean).join(' · ')}
            </span>
          </div>
          <div className="truncate text-xs text-slate-500">
            {f.route ? `via ${f.route} · ` : ''}
            {f.etdMs == null
              ? 'no saved time'
              : `${future ? 'departs' : 'was'} ${new Date(f.etdMs).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`}
          </div>
        </div>
        <label className="text-xs text-slate-500">
          <span className="sr-only">Departure time to brief</span>
          <input type="datetime-local" value={local} onChange={(e) => setLocal(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 shadow-sm" />
        </label>
        <Go>Analyze</Go>
      </form>
    </li>
  )
}

export default function SavedFlights({ flights, syncedMs }: { flights: SavedFlight[]; syncedMs: number | null }) {
  const [showAll, setShowAll] = useState(false)
  // Times are shown and edited in the browser's timezone, which the server
  // can't know, so the rows render only after hydration.
  const mounted = useSyncExternalStore(subscribeNever, () => true, () => false)
  const shown = !mounted ? [] : showAll ? flights : flights.slice(0, 6)
  return (
    <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Your ForeFlight flights</h2>
          <p className="mt-1 text-sm text-slate-500">
            Pick a saved flight and Claude briefs it from ForeFlight with your route, aircraft and fuel plan.
            {mounted && syncedMs ? ` List refreshed ${new Date(syncedMs).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}.` : ''}
          </p>
        </div>
        <form action={queueFlightSync}>
          <button type="submit" className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium text-slate-700 shadow-sm hover:bg-slate-50">
            Refresh from ForeFlight
          </button>
        </form>
      </div>
      {flights.length === 0 ? (
        <p className="mt-4 rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500">No flights synced yet. Use Refresh from ForeFlight.</p>
      ) : (
        <>
          <ul className="mt-2 divide-y divide-slate-100">
            {shown.map((f) => (
              <Row key={f.id} f={f} />
            ))}
          </ul>
          {mounted && flights.length > shown.length && (
            <button type="button" onClick={() => setShowAll(true)} className="mt-2 text-sm font-medium text-sky-700 hover:underline">
              Show all {flights.length}
            </button>
          )}
        </>
      )}
    </section>
  )
}

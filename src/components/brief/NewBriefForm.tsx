'use client'

import { useState } from 'react'
import { useFormStatus } from 'react-dom'
import { createAwcBrief } from '@/app/brief/actions'

type AircraftOption = { id: string; tail: string; label: string | null; isDefault: boolean }

const input =
  'mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500'
const label = 'block text-xs font-medium uppercase tracking-wide text-slate-500'

function Submit() {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className="inline-flex items-center justify-center rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white shadow-sm transition-colors hover:bg-sky-700 disabled:cursor-wait disabled:bg-sky-400"
    >
      {pending ? 'Pulling weather…' : 'Brief this flight'}
    </button>
  )
}

/** Local "YYYY-MM-DDTHH:mm" one hour from now, rounded to the half hour. */
function defaultLocal(): string {
  const d = new Date(Date.now() + 3600000)
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}

export default function NewBriefForm({ aircraft }: { aircraft: AircraftOption[] }) {
  // The server can't know the browser's timezone, so the local departure time
  // is converted to an absolute instant here and posted as ISO.
  const [local, setLocal] = useState(defaultLocal)
  const iso = local && !Number.isNaN(new Date(local).getTime()) ? new Date(local).toISOString() : ''
  return (
    <form action={createAwcBrief} className="grid grid-cols-2 gap-4 sm:grid-cols-6">
      <input type="hidden" name="etd" value={iso} />
      <label className="col-span-1 sm:col-span-1">
        <span className={label}>From</span>
        <input name="from" required maxLength={4} placeholder="KSQL" autoCapitalize="characters" className={`${input} uppercase`} />
      </label>
      <label className="col-span-1 sm:col-span-1">
        <span className={label}>To</span>
        <input name="to" required maxLength={4} placeholder="KTRK" autoCapitalize="characters" className={`${input} uppercase`} />
      </label>
      <label className="col-span-2 sm:col-span-2">
        <span className={label}>Departure (your local time)</span>
        <input type="datetime-local" required value={local} onChange={(e) => setLocal(e.target.value)} className={input} />
      </label>
      <label className="col-span-1 sm:col-span-1">
        <span className={label}>Cruise (ft)</span>
        <input name="cruiseAltFt" type="number" min={1000} max={45000} step={500} defaultValue={6500} className={input} />
      </label>
      <label className="col-span-1 sm:col-span-1">
        <span className={label}>Rules</span>
        <select name="rules" defaultValue="VFR" className={input}>
          <option>VFR</option>
          <option>IFR</option>
        </select>
      </label>
      <label className="col-span-2 sm:col-span-4">
        <span className={label}>Aircraft</span>
        <select name="aircraftId" defaultValue={aircraft.find((a) => a.isDefault)?.id ?? ''} className={input}>
          {aircraft.length === 0 && <option value="">Generic piston single (add yours in settings)</option>}
          {aircraft.map((a) => (
            <option key={a.id} value={a.id}>
              {a.tail}
              {a.label ? ` · ${a.label}` : ''}
            </option>
          ))}
        </select>
      </label>
      <div className="col-span-2 flex items-end sm:col-span-2 sm:justify-end">
        <Submit />
      </div>
    </form>
  )
}

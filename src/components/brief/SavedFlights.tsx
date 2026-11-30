'use client'

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'
import { useFormStatus } from 'react-dom'
import { RefreshCw } from 'lucide-react'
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
  /** This flight's one brief, once it has been analysed. */
  brief: { id: string; verdictLabel: string; chip: string; headline: string; pulledMs: number; etdMs: number } | null
}

export type FlightJob = {
  id: string
  kind: 'brief' | 'sync_flights'
  status: 'queued' | 'running' | 'done' | 'error'
  payload: { plan_id?: string }
  error: string | null
  created_at: string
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
const when = (ms: number) => new Date(ms).toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const isOpen = (j: FlightJob) => j.status === 'queued' || j.status === 'running'

const subscribeNever = () => () => {}

function Go({ children, quiet }: { children: string; quiet?: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className={`rounded-lg px-3 py-1.5 text-sm font-semibold shadow-sm disabled:cursor-wait disabled:opacity-60 ${
        quiet ? 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50' : 'bg-sky-600 text-white hover:bg-sky-700'
      }`}
    >
      {pending ? 'Sending…' : children}
    </button>
  )
}

function SyncButton() {
  const { pending } = useFormStatus()
  return (
    <button type="submit" disabled={pending} title="Update this list from ForeFlight" aria-label="Update this list from ForeFlight" className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 disabled:opacity-60">
      <RefreshCw className={`h-3.5 w-3.5 ${pending ? 'animate-spin' : ''}`} />
    </button>
  )
}

function Row({ f, job }: { f: SavedFlight; job: FlightJob | null }) {
  // "Now" is fixed at mount so render stays pure.
  const [now] = useState(() => Date.now())
  const future = f.etdMs != null && f.etdMs > now
  // A saved plan whose time has passed is briefed for a time you choose.
  const [local, setLocal] = useState(() => toLocalInput(nextHalfHour()))
  const chosenMs = new Date(local).getTime()
  const [picking, setPicking] = useState(false)
  const working = job != null && isOpen(job)
  const failed = job?.status === 'error' ? job.error : null
  return (
    <li className="py-3">
      <form action={queueFlightBrief} className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <input type="hidden" name="planId" value={f.id} />
        {/* Empty = brief the plan as saved in ForeFlight. */}
        <input type="hidden" name="etd" value={!future && Number.isFinite(chosenMs) ? new Date(chosenMs).toISOString() : ''} />
        <div className="min-w-0 flex-1 basis-64">
          <div className="font-semibold text-slate-900">
            {f.dep} → {f.dest}
            <span className="ml-2 text-sm font-normal text-slate-500">
              {[f.rules, f.cruiseAltFt ? `${f.cruiseAltFt.toLocaleString('en-US')} ft` : null, f.tail].filter(Boolean).join(' · ')}
            </span>
          </div>
          <div className="truncate text-xs text-slate-500">
            {f.etdMs == null ? 'no saved time' : `${future ? 'departs' : 'was'} ${when(f.etdMs)}`}
            {f.route ? ` · via ${f.route}` : ''}
          </div>
          {f.brief && (
            <Link href={`/brief/${f.brief.id}`} className="group mt-1.5 flex items-center gap-2 text-sm">
              <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset ${f.brief.chip}`}>{f.brief.verdictLabel}</span>
              <span className="truncate text-slate-700 group-hover:text-sky-700 group-hover:underline">{f.brief.headline}</span>
            </Link>
          )}
          {f.brief && (
            <div className="mt-0.5 text-xs text-slate-400">
              Analyzed {when(f.brief.pulledMs)}
              {Math.abs(f.brief.etdMs - (f.etdMs ?? f.brief.etdMs)) > 60000 ? ` for a ${when(f.brief.etdMs)} departure` : ''}
            </div>
          )}
          {failed && <div className="mt-1 text-xs text-red-700">Last attempt failed: {failed}</div>}
        </div>
        {working ? (
          <span className="inline-flex items-center gap-2 rounded-lg bg-sky-50 px-3 py-1.5 text-sm font-medium text-sky-800">
            <span className="h-2 w-2 animate-pulse rounded-full bg-sky-500" />
            {job.status === 'running' ? (f.brief ? 'Refreshing…' : 'Analyzing…') : 'Waiting for Claude…'}
          </span>
        ) : picking ? (
          // The saved time has passed, so ask which departure time to brief before sending.
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-2 text-xs text-slate-500">
              <span>Brief for</span>
              <input
                type="datetime-local"
                autoFocus
                value={local}
                onChange={(e) => setLocal(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 shadow-sm"
              />
            </label>
            <Go>{f.brief ? 'Refresh' : 'Analyze'}</Go>
            <button type="button" onClick={() => setPicking(false)} className="rounded-lg px-2 py-1.5 text-sm font-medium text-slate-500 hover:bg-slate-100">
              Cancel
            </button>
          </div>
        ) : (
          <>
            {f.brief && (
              <Link href={`/brief/${f.brief.id}`} className="rounded-lg bg-sky-600 px-3 py-1.5 text-sm font-semibold text-white shadow-sm hover:bg-sky-700">
                Open
              </Link>
            )}
            {future ? (
              <Go quiet={Boolean(f.brief)}>{f.brief ? 'Refresh' : 'Analyze'}</Go>
            ) : (
              <button
                type="button"
                onClick={() => setPicking(true)}
                className={`rounded-lg px-3 py-1.5 text-sm font-semibold shadow-sm ${
                  f.brief ? 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50' : 'bg-sky-600 text-white hover:bg-sky-700'
                }`}
              >
                {f.brief ? 'Refresh' : 'Analyze'}
              </button>
            )}
          </>
        )}
      </form>
    </li>
  )
}

/**
 * The pilot's saved ForeFlight flights. Each flight has one brief: Analyze
 * creates it, Refresh re-runs it in place. Work is done by Claude, so a row
 * shows its own progress and the list polls until nothing is pending.
 */
export default function SavedFlights({ flights, syncedMs, initialJobs }: { flights: SavedFlight[]; syncedMs: number | null; initialJobs: FlightJob[] }) {
  const [showAll, setShowAll] = useState(false)
  const [polled, setPolled] = useState<{ jobs: FlightJob[]; now: number } | null>(null)
  const router = useRouter()
  // Times are shown and edited in the browser's timezone, which the server
  // can't know, so the rows render only after hydration.
  const mounted = useSyncExternalStore(subscribeNever, () => true, () => false)

  // Fresh server data (after a refresh) wins over an older poll.
  const [seen, setSeen] = useState(initialJobs)
  if (seen !== initialJobs) {
    setSeen(initialJobs)
    setPolled(null)
  }
  const jobs = polled?.jobs ?? initialJobs
  const open = jobs.some(isOpen)
  const wasOpen = useRef(open)

  useEffect(() => {
    if (!open) return
    let stop = false
    const tick = async () => {
      try {
        const res = await fetch('/api/brief/status', { cache: 'no-store' })
        if (res.ok && !stop) setPolled({ jobs: (await res.json()).jobs, now: Date.now() })
      } catch {
        /* transient; try again next tick */
      }
    }
    const t = setInterval(tick, 4000)
    return () => {
      stop = true
      clearInterval(t)
    }
  }, [open])
  // Something finished: pull the new brief or the refreshed list from the server.
  useEffect(() => {
    if (wasOpen.current && !open) router.refresh()
    wasOpen.current = open
  }, [open, router])

  // Newest job per flight (jobs arrive newest first).
  const jobFor = (planId: string) => jobs.find((j) => j.kind === 'brief' && j.payload.plan_id === planId) ?? null
  const sync = jobs.find((j) => j.kind === 'sync_flights') ?? null
  const waiting = jobs.filter((j) => j.status === 'queued')
  const waitMin = waiting.length && polled ? Math.round((polled.now - Math.min(...waiting.map((j) => Date.parse(j.created_at)))) / 60000) : 0

  // Flights with a brief or work in progress stay visible above the fold.
  const active = flights.filter((f) => f.brief || jobFor(f.id))
  const rest = flights.filter((f) => !active.includes(f))
  const ordered = [...active, ...rest]
  const shown = !mounted ? [] : showAll ? ordered : ordered.slice(0, Math.max(6, active.length))

  return (
    <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <div>
        <div className="flex items-center gap-1.5">
          <h2 className="text-base font-semibold text-slate-900">Your ForeFlight flights</h2>
          {sync && isOpen(sync) ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-sky-700" role="status">
              <RefreshCw className="h-3.5 w-3.5 animate-spin" /> Updating…
            </span>
          ) : (
            <form action={queueFlightSync} className="flex">
              <SyncButton />
            </form>
          )}
        </div>
        <p className="mt-1 text-sm text-slate-500">
          Each flight has one brief. Analyze it once, then refresh it when the weather moves.
          {mounted && syncedMs ? ` List updated ${when(syncedMs)}.` : ''}
        </p>
      </div>
      {sync?.status === 'error' && <p className="mt-2 text-sm text-red-700">Could not update the list: {sync.error}</p>}
      {waiting.length > 0 && waitMin >= 1 && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Waiting {waitMin} min. Nothing is picking up the work. Start the bridge on your Mac (<code className="text-[13px]">node scripts/flight-bridge.mjs</code>) or tell Claude “process
          my flight brief queue”.
        </p>
      )}
      {flights.length === 0 ? (
        <p className="mt-4 rounded-xl border border-dashed border-slate-300 px-4 py-6 text-center text-sm text-slate-500">No flights yet. Use the refresh icon above to load them from ForeFlight.</p>
      ) : (
        <>
          <ul className="mt-2 divide-y divide-slate-100">
            {shown.map((f) => (
              <Row key={f.id} f={f} job={jobFor(f.id)} />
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

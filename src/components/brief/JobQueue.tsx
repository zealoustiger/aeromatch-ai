'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useRouter } from 'next/navigation'

type Job = {
  id: string
  kind: 'brief' | 'sync_flights'
  status: 'queued' | 'running' | 'done' | 'error'
  payload: { from?: string; to?: string }
  brief_id: string | null
  error: string | null
  created_at: string
}

const label = (j: Job) => (j.kind === 'sync_flights' ? 'Refresh flights from ForeFlight' : `Brief ${j.payload.from ?? '?'} → ${j.payload.to ?? '?'}`)

/**
 * Live status of work handed to Claude. Polls while anything is open, and
 * refreshes the page's server data once when a job finishes so the new brief
 * or the refreshed flight list appears without a manual reload.
 */
export default function JobQueue({ initial }: { initial: Job[] }) {
  const [jobs, setJobs] = useState<Job[]>(initial)
  // Advances with each poll, so elapsed time is state rather than a clock read during render.
  const [now, setNow] = useState<number | null>(null)
  const router = useRouter()
  const open = jobs.some((j) => j.status === 'queued' || j.status === 'running')
  const wasOpen = useRef(open)

  useEffect(() => {
    if (!open) return
    let stop = false
    const tick = async () => {
      try {
        const res = await fetch('/api/brief/status', { cache: 'no-store' })
        if (res.ok && !stop) {
          setJobs((await res.json()).jobs)
          setNow(Date.now())
        }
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

  useEffect(() => {
    if (wasOpen.current && !open) router.refresh()
    wasOpen.current = open
  }, [open, router])

  if (jobs.length === 0) return null
  const waiting = jobs.filter((j) => j.status === 'queued')
  const oldestWaitMin = waiting.length && now != null ? Math.round((now - Math.min(...waiting.map((j) => Date.parse(j.created_at)))) / 60000) : 0

  return (
    <section className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
      <h2 className="text-base font-semibold text-slate-900">With Claude</h2>
      <ul className="mt-3 divide-y divide-slate-100">
        {jobs.map((j) => (
          <li key={j.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
            <span
              className={`rounded-full px-2 py-0.5 text-xs font-semibold ${
                j.status === 'done' ? 'bg-emerald-100 text-emerald-800' : j.status === 'error' ? 'bg-red-100 text-red-800' : j.status === 'running' ? 'bg-sky-100 text-sky-800' : 'bg-slate-100 text-slate-600'
              }`}
            >
              {j.status === 'queued' ? 'Waiting' : j.status === 'running' ? 'Working' : j.status === 'done' ? 'Done' : 'Failed'}
            </span>
            <span className="font-medium text-slate-800">{label(j)}</span>
            {j.status === 'done' && j.brief_id && (
              <Link href={`/brief/${j.brief_id}`} className="font-semibold text-sky-700 hover:underline">
                Open brief
              </Link>
            )}
            {j.status === 'error' && <span className="text-red-700">{j.error}</span>}
          </li>
        ))}
      </ul>
      {waiting.length > 0 && oldestWaitMin >= 1 && (
        <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
          Waiting {oldestWaitMin} min. Nothing is picking up the queue. Start the bridge on your Mac (<code className="text-[13px]">node scripts/flight-bridge.mjs</code>) or tell
          Claude “process my flight brief queue”.
        </p>
      )}
    </section>
  )
}

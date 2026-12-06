'use client'

import { useEffect, useRef, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useFormStatus } from 'react-dom'
import { RefreshCw } from 'lucide-react'
import { queueFlightBrief } from '@/app/brief/actions'

type Job = { id: string; kind: string; status: 'queued' | 'running' | 'done' | 'error'; payload: { plan_id?: string }; error: string | null; created_at: string }

const pad = (n: number) => String(n).padStart(2, '0')
const toLocalInput = (ms: number) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const isOpen = (j: Job | null) => j?.status === 'queued' || j?.status === 'running'

function Submit({ quiet }: { quiet?: boolean }) {
  const { pending } = useFormStatus()
  return (
    <button
      type="submit"
      disabled={pending}
      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold shadow-sm disabled:cursor-wait disabled:opacity-60 ${
        quiet ? 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50' : 'bg-sky-600 text-white hover:bg-sky-700'
      }`}
    >
      <RefreshCw className={`h-4 w-4 ${pending ? 'animate-spin' : ''}`} /> {pending ? 'Sending…' : 'Refresh'}
    </button>
  )
}

/**
 * Refresh this flight's one brief with new weather. Claude does the work, so
 * this shows progress and reloads the page's data when the new brief lands.
 * If the flight's saved ForeFlight time has passed, it first asks which
 * departure time to brief.
 */
export default function RefreshBrief({ planId, briefId, planEtdMs, briefEtdMs, initialJob }: { planId: string; briefId: string; planEtdMs: number | null; briefEtdMs: number; initialJob: Job | null }) {
  const router = useRouter()
  const [polled, setPolled] = useState<Job | null>(null)
  const [seen, setSeen] = useState(initialJob)
  if (seen !== initialJob) {
    setSeen(initialJob)
    setPolled(null)
  }
  const job = polled ?? initialJob
  const open = isOpen(job)
  const wasOpen = useRef(open)
  const [picking, setPicking] = useState(false)
  // Decided once at mount so render stays pure.
  const [init] = useState(() => {
    const now = Date.now()
    const future = planEtdMs != null && planEtdMs > now
    // Default to the time this brief was last run for, if that is still ahead; otherwise an hour from now.
    const d = new Date(now + 3600000)
    d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0)
    return { future, local: toLocalInput(briefEtdMs > now ? briefEtdMs : d.getTime()) }
  })
  const [local, setLocal] = useState(init.local)
  const chosenMs = new Date(local).getTime()

  useEffect(() => {
    if (!open) return
    let stop = false
    const t = setInterval(async () => {
      try {
        const res = await fetch('/api/brief/status', { cache: 'no-store' })
        if (!res.ok || stop) return
        const mine = ((await res.json()).jobs as Job[]).find((j) => j.kind === 'brief' && j.payload.plan_id === planId)
        if (mine) setPolled(mine)
      } catch {
        /* transient; try again next tick */
      }
    }, 4000)
    return () => {
      stop = true
      clearInterval(t)
    }
  }, [open, planId])
  useEffect(() => {
    if (wasOpen.current && !open) router.refresh()
    wasOpen.current = open
  }, [open, router])

  if (open) {
    return (
      <span role="status" className="inline-flex items-center gap-2 rounded-lg bg-sky-50 px-3 py-2 text-sm font-medium text-sky-800">
        <RefreshCw className="h-4 w-4 animate-spin" /> {job?.status === 'running' ? 'Refreshing…' : 'Waiting for Claude…'}
      </span>
    )
  }

  return (
    <form action={queueFlightBrief} className="flex flex-wrap items-center justify-end gap-2">
      <input type="hidden" name="planId" value={planId} />
      <input type="hidden" name="returnTo" value={briefId} />
      {/* Empty = brief the plan as saved in ForeFlight. */}
      <input type="hidden" name="etd" value={!init.future && Number.isFinite(chosenMs) ? new Date(chosenMs).toISOString() : ''} />
      {job?.status === 'error' && !picking && <span className="text-xs text-red-700">Refresh failed: {job.error}</span>}
      {init.future ? (
        <Submit quiet />
      ) : picking ? (
        <>
          <label className="flex items-center gap-2 text-xs text-slate-500">
            <span>Brief for</span>
            <input type="datetime-local" autoFocus value={local} onChange={(e) => setLocal(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm text-slate-900 shadow-sm" />
          </label>
          <Submit />
          <button type="button" onClick={() => setPicking(false)} className="rounded-lg px-2 py-2 text-sm font-medium text-slate-500 hover:bg-slate-100">
            Cancel
          </button>
        </>
      ) : (
        <button type="button" onClick={() => setPicking(true)} className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 shadow-sm hover:bg-slate-50">
          <RefreshCw className="h-4 w-4" /> Refresh
        </button>
      )}
    </form>
  )
}

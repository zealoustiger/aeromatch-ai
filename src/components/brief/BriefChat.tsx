'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { askAboutBrief } from '@/app/brief/actions'

type Msg = { id: string; role: 'user' | 'assistant'; content: string; created_at: string }
type ChatJob = { id: string; status: 'queued' | 'running' | 'done' | 'error'; error: string | null; created_at: string } | null

const SUGGESTIONS = ['What is the earliest this could become a go?', 'Would a lower altitude help?', 'Explain the icing risk like my CFI would.']

/**
 * Ask Claude about this brief. Questions are queued and answered by a Claude
 * session on the pilot's own subscription (which can also reach ForeFlight),
 * so replies take a little while; this polls until the answer lands.
 */
export default function BriefChat({ briefId, initialMessages, initialJob }: { briefId: string; initialMessages: Msg[]; initialJob: ChatJob }) {
  const [messages, setMessages] = useState<Msg[]>(initialMessages)
  const [job, setJob] = useState<ChatJob>(initialJob)
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [now, setNow] = useState<number | null>(null)
  const endRef = useRef<HTMLDivElement>(null)
  const waiting = job?.status === 'queued' || job?.status === 'running'

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`/api/brief/status?brief=${briefId}`, { cache: 'no-store' })
      if (!res.ok) return
      const data = await res.json()
      setMessages(data.messages)
      setJob(data.chatJob)
      setNow(Date.now())
    } catch {
      /* transient */
    }
  }, [briefId])

  useEffect(() => {
    if (!waiting) return
    const t = setInterval(refresh, 3000)
    return () => clearInterval(t)
  }, [waiting, refresh])

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [messages.length, waiting])

  async function send(q: string) {
    const question = q.trim()
    if (!question || sending || waiting) return
    setSending(true)
    setError(null)
    const res = await askAboutBrief(briefId, question)
    setSending(false)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setText('')
    setMessages((m) => [...m, { id: `local-${res.jobId}`, role: 'user', content: question, created_at: new Date().toISOString() }])
    setJob({ id: res.jobId, status: 'queued', error: null, created_at: new Date().toISOString() })
  }

  const waitedSec = job && waiting && now != null ? Math.round((now - Date.parse(job.created_at)) / 1000) : 0

  return (
    <div>
      {messages.length === 0 && !waiting && (
        <div className="flex flex-wrap gap-2">
          {SUGGESTIONS.map((s) => (
            <button key={s} type="button" onClick={() => send(s)} className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50">
              {s}
            </button>
          ))}
        </div>
      )}
      {(messages.length > 0 || waiting) && (
        <div className="max-h-[28rem] space-y-3 overflow-y-auto pr-1">
          {messages.map((m) => (
            <div key={m.id} className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
              <div className={`max-w-[85%] whitespace-pre-wrap rounded-2xl px-4 py-2.5 text-sm leading-relaxed ${m.role === 'user' ? 'bg-sky-600 text-white' : 'bg-slate-100 text-slate-800'}`}>{m.content}</div>
            </div>
          ))}
          {waiting && (
            <div className="flex justify-start">
              <div className="rounded-2xl bg-slate-100 px-4 py-2.5 text-sm text-slate-500">
                {job?.status === 'running' ? 'Claude is working on it…' : 'Waiting for Claude…'}
                {waitedSec >= 60 && job?.status === 'queued' && (
                  <span className="mt-1 block text-xs text-amber-800">
                    Nothing has picked this up yet. Start the bridge on your Mac (node scripts/flight-bridge.mjs) or tell Claude “process my flight brief queue”.
                  </span>
                )}
              </div>
            </div>
          )}
          {job?.status === 'error' && <p className="text-sm text-red-700">Claude could not answer: {job.error}</p>}
          <div ref={endRef} />
        </div>
      )}
      <form
        className="mt-4 flex gap-2"
        onSubmit={(e) => {
          e.preventDefault()
          send(text)
        }}
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          maxLength={2000}
          placeholder="Ask about this flight…"
          aria-label="Ask Claude about this flight"
          className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
        />
        <button type="submit" disabled={sending || waiting || !text.trim()} className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-sky-700 disabled:bg-slate-300">
          Ask
        </button>
      </form>
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
    </div>
  )
}

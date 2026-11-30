'use client'

import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { askAboutBrief } from '@/app/brief/actions'

export type ChatMsg = { id: string; role: 'user' | 'assistant'; content: string; created_at: string }
export type ChatJob = { id: string; status: 'queued' | 'running' | 'done' | 'error'; error: string | null; created_at: string } | null

const SUGGESTIONS = ['What is the earliest this could become a go?', 'Would a different altitude help?', 'Explain the biggest risk like my CFI would.']

/** A question asked "about" something is stored with a leading `Re: <thing>` line. */
function splitAbout(content: string): { about: string | null; body: string } {
  const m = /^Re: (.+)\n([\s\S]*)$/.exec(content)
  return m ? { about: m[1], body: m[2] } : { about: null, body: content }
}

/** Scroll to a finding on the page, open it and flash it. */
function showFinding(id: string) {
  const el = document.getElementById(`finding-${id}`)
  if (!el) return
  if (el instanceof HTMLDetailsElement) el.open = true
  el.scrollIntoView({ block: 'center', behavior: 'smooth' })
  el.classList.add('ring-2', 'ring-sky-400', 'ring-offset-2')
  window.setTimeout(() => el.classList.remove('ring-2', 'ring-sky-400', 'ring-offset-2'), 2200)
}

/**
 * Ask Claude about this brief. Questions are queued and answered by a Claude
 * session on the pilot's own subscription (which can also reach ForeFlight),
 * so replies take a little while; this polls until the answer lands.
 *
 * Claude marks findings it refers to as `[[finding-id]]`; those render as
 * links that jump to the finding on the page.
 */
export default function BriefChat({
  briefId,
  initialMessages,
  initialJob,
  findings,
  attached,
  onClearAttached,
  onJump,
}: {
  briefId: string
  initialMessages: ChatMsg[]
  initialJob: ChatJob
  findings: { id: string; title: string }[]
  attached: { label: string } | null
  onClearAttached: () => void
  /** Called after jumping to a finding (the panel hides itself on phones, where it covers the page). */
  onJump?: () => void
}) {
  const [messages, setMessages] = useState<ChatMsg[]>(initialMessages)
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

  // Pick up anything that happened while the panel was closed, then poll while waiting.
  useEffect(() => {
    const first = window.setTimeout(refresh, 0)
    if (!waiting) return () => window.clearTimeout(first)
    const t = window.setInterval(refresh, 3000)
    return () => {
      window.clearTimeout(first)
      window.clearInterval(t)
    }
  }, [waiting, refresh])

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'nearest' })
  }, [messages.length, waiting])

  async function send(q: string) {
    const question = q.trim()
    if (!question || sending || waiting) return
    const content = attached ? `Re: ${attached.label}\n${question}` : question
    setSending(true)
    setError(null)
    const res = await askAboutBrief(briefId, content)
    setSending(false)
    if (!res.ok) {
      setError(res.error)
      return
    }
    setText('')
    onClearAttached()
    setMessages((m) => [...m, { id: `local-${res.jobId}`, role: 'user', content, created_at: new Date().toISOString() }])
    setJob({ id: res.jobId, status: 'queued', error: null, created_at: new Date().toISOString() })
  }

  const titleOf = (id: string) => findings.find((f) => f.id === id)?.title
  const renderAnswer = (content: string) =>
    content.split(/(\[\[[a-z0-9-]+\]\])/gi).map((part, i) => {
      const m = /^\[\[([a-z0-9-]+)\]\]$/i.exec(part)
      if (!m) return <Fragment key={i}>{part}</Fragment>
      const title = titleOf(m[1])
      // An id that isn't on this page (old brief, re-scored findings) is dropped, not shown raw.
      if (!title) return null
      return (
        <button key={i} type="button" onClick={() => {
            onJump?.()
            showFinding(m[1])
          }}
          title={title} className="mx-0.5 inline rounded bg-white px-1.5 py-0.5 text-xs font-semibold text-sky-700 ring-1 ring-sky-200 hover:bg-sky-50">
          ↗ show
        </button>
      )
    })

  const waitedSec = job && waiting && now != null ? Math.round((now - Date.parse(job.created_at)) / 1000) : 0

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-4">
        {messages.length === 0 && !waiting && (
          <div>
            <p className="text-sm text-slate-500">Ask anything about this flight. Claude answers from this brief’s data on your subscription, so replies take up to a minute.</p>
            <div className="mt-3 flex flex-col items-start gap-2">
              {SUGGESTIONS.map((s) => (
                <button key={s} type="button" onClick={() => send(s)} className="rounded-full border border-slate-300 bg-white px-3 py-1.5 text-left text-sm text-slate-700 hover:bg-slate-50">
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map((m) => {
          const { about, body } = m.role === 'user' ? splitAbout(m.content) : { about: null, body: m.content }
          return (
            <div key={m.id} className={m.role === 'user' ? 'flex justify-end' : 'flex justify-start'}>
              <div className={`max-w-[92%] whitespace-pre-wrap rounded-2xl px-3.5 py-2.5 text-sm leading-relaxed ${m.role === 'user' ? 'bg-sky-600 text-white' : 'bg-slate-100 text-slate-800'}`}>
                {about && <span className="mb-1 block rounded bg-white/20 px-1.5 py-0.5 text-xs font-medium">About: {about}</span>}
                {m.role === 'assistant' ? renderAnswer(body) : body}
              </div>
            </div>
          )
        })}
        {waiting && (
          <div className="flex justify-start">
            <div className="rounded-2xl bg-slate-100 px-3.5 py-2.5 text-sm text-slate-500">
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

      <div className="border-t border-slate-200 px-4 py-3">
        {attached && (
          <div className="mb-2 flex items-center gap-2 rounded-lg bg-sky-50 px-2.5 py-1.5 text-xs text-sky-900">
            <span className="min-w-0 flex-1 truncate">
              <span className="font-semibold">About:</span> {attached.label}
            </span>
            <button type="button" onClick={onClearAttached} aria-label="Remove attached context" className="rounded p-0.5 hover:bg-sky-100">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault()
            send(text)
          }}
        >
          <input
            data-chat-input
            value={text}
            onChange={(e) => setText(e.target.value)}
            maxLength={1800}
            placeholder={attached ? 'What do you want to know about it?' : 'Ask about this flight…'}
            aria-label="Ask Claude about this flight"
            className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 shadow-sm focus:border-sky-500 focus:outline-none focus:ring-1 focus:ring-sky-500"
          />
          <button type="submit" disabled={sending || waiting || !text.trim()} className="rounded-lg bg-sky-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-sky-700 disabled:bg-slate-300">
            Ask
          </button>
        </form>
        {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
      </div>
    </div>
  )
}

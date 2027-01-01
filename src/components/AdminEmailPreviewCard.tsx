'use client'

import { useTransition, useState } from 'react'
import { ChevronRight, Send } from 'lucide-react'
import { adminSendEmailPreview } from '@/app/admin/emails/actions'

export type EmailStatus = 'on' | 'paused' | 'setup'

const STATUS: Record<EmailStatus, { label: string; cls: string }> = {
  on: { label: 'On', cls: 'bg-emerald-50 text-emerald-700' },
  paused: { label: 'Paused', cls: 'bg-amber-50 text-amber-800' },
  setup: { label: 'Needs a database change', cls: 'bg-slate-100 text-slate-600' },
}

/** One email on one line. Its preview is only drawn once the line is opened. */
export default function AdminEmailPreviewCard({
  name,
  title,
  when,
  status,
  built,
}: {
  name: string
  title: string
  when: string
  status: EmailStatus
  /** Null when another service writes the email, so there is nothing to show. */
  built: { subject: string; html: string; text: string } | null
}) {
  const [isPending, startTransition] = useTransition()
  const [sent, setSent] = useState<'idle' | 'sent' | 'error'>('idle')
  const [open, setOpen] = useState(false)
  const [big, setBig] = useState(false)

  function handleSend() {
    if (!built) return
    setSent('idle')
    startTransition(async () => {
      const result = await adminSendEmailPreview({ name, ...built }).catch(() => ({ ok: false }))
      setSent(result.ok ? 'sent' : 'error')
    })
  }

  return (
    <article>
      <h3>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          className="flex min-h-14 w-full items-center gap-3 py-2.5 pl-4 pr-4 text-left hover:bg-slate-50 sm:pl-11"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium text-slate-900">{title}</span>
            <span className="block text-[13px] text-slate-500">{when}</span>
          </span>
          <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS[status].cls}`}>
            {STATUS[status].label}
          </span>
          <ChevronRight className={`h-4 w-4 shrink-0 text-slate-500 transition-transform ${open ? 'rotate-90' : ''}`} />
        </button>
      </h3>
      {open && !built && (
        <p className="px-4 pb-4 text-sm text-slate-500 sm:pl-11">There is no preview of this one here.</p>
      )}
      {open && built && (
        <div className="px-4 pb-4 sm:pl-11">
          <p className="mb-2 text-sm text-slate-700">
            <span className="text-slate-500">Subject:</span> {built.subject}
          </p>
          <iframe
            title={`${title} preview`}
            srcDoc={built.html}
            sandbox=""
            className={`w-full rounded-lg border border-slate-200 ${big ? 'h-[720px]' : 'h-80'}`}
          />
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <button
              onClick={handleSend}
              disabled={isPending}
              className="inline-flex min-h-10 items-center gap-1.5 rounded-lg bg-slate-100 px-3 font-medium text-slate-700 transition-colors hover:bg-slate-200 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {isPending ? 'Sending…' : sent === 'sent' ? 'Sent' : 'Send to my inbox'}
            </button>
            <button
              onClick={() => setBig(!big)}
              className="min-h-10 rounded-lg px-3 font-medium text-sky-700 hover:bg-sky-50"
            >
              {big ? 'Make smaller' : 'Make bigger'}
            </button>
            {sent === 'error' && <p className="text-red-600">Couldn&apos;t send. Try again.</p>}
          </div>
        </div>
      )}
    </article>
  )
}

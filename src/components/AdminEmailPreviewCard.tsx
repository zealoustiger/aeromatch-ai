'use client'

import { useTransition, useState } from 'react'
import { Send } from 'lucide-react'
import { adminSendEmailPreview } from '@/app/admin/emails/actions'

export type EmailStatus = 'on' | 'paused' | 'setup'

const STATUS: Record<EmailStatus, { label: string; cls: string }> = {
  on: { label: 'On', cls: 'bg-emerald-50 text-emerald-700' },
  paused: { label: 'Paused', cls: 'bg-amber-50 text-amber-800' },
  setup: { label: 'Needs a database change', cls: 'bg-slate-100 text-slate-600' },
}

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
    <article className={`flex flex-col rounded-xl border border-slate-200 bg-white p-4 shadow-sm ${big ? 'lg:col-span-2' : ''}`}>
      <div className="flex items-start justify-between gap-3">
        <h4 className="text-sm font-semibold text-slate-900">{title}</h4>
        <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-medium ${STATUS[status].cls}`}>
          {STATUS[status].label}
        </span>
      </div>
      <p className="mt-1 text-sm text-slate-500">{when}</p>
      {built && (
        <>
          <p className="mb-2 mt-3 text-sm text-slate-700">
            <span className="text-slate-500">Subject:</span> {built.subject}
          </p>
          <iframe
            title={`${title} preview`}
            srcDoc={built.html}
            sandbox=""
            loading="lazy"
            className={`mt-auto w-full rounded-lg border border-slate-200 ${big ? 'h-[720px]' : 'h-72'}`}
          />
          <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
            <button
              onClick={handleSend}
              disabled={isPending}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-100 px-3 py-2 font-medium text-slate-700 transition-colors hover:bg-slate-200 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {isPending ? 'Sending…' : sent === 'sent' ? 'Sent' : 'Send to my inbox'}
            </button>
            <button
              onClick={() => setBig(!big)}
              className="rounded-lg px-3 py-2 font-medium text-sky-700 hover:bg-sky-50"
            >
              {big ? 'Make smaller' : 'Make bigger'}
            </button>
            {sent === 'error' && <p className="text-red-600">Couldn&apos;t send. Try again.</p>}
          </div>
        </>
      )}
    </article>
  )
}

'use client'

import { useState, useTransition } from 'react'
import { sendMissedToMe, sendMissedToOwner } from '@/app/admin/messages/actions'

export default function MissedMessageActions({ threadId, to }: { threadId: string; to: string }) {
  const [pending, startTransition] = useTransition()
  const [confirming, setConfirming] = useState(false)
  const [sent, setSent] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  function run(action: typeof sendMissedToOwner, done: string) {
    setNote(null)
    startTransition(async () => {
      try {
        const result = await action(threadId)
        if (result.ok && action === sendMissedToOwner) setSent(true)
        setNote(result.ok ? done : (result.reason ?? 'Not sent.'))
      } catch {
        setNote('Something went wrong. Reload the page to see whether it was sent.')
      }
      setConfirming(false)
    })
  }

  const secondary = 'rounded-lg bg-slate-100 px-3 py-2 text-sm font-medium text-slate-700 hover:bg-slate-200 disabled:opacity-50'
  const primary = 'rounded-lg bg-sky-600 px-3 py-2 text-sm font-semibold text-white hover:bg-sky-700 disabled:opacity-50'
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2">
      {sent ? null : confirming ? (
        <>
          <button type="button" disabled={pending} onClick={() => run(sendMissedToOwner, `Sent to ${to}.`)} className={primary}>
            {pending ? 'Sending…' : `Yes, email ${to}`}
          </button>
          <button type="button" disabled={pending} onClick={() => setConfirming(false)} className={secondary}>Cancel</button>
        </>
      ) : (
        <>
          <button type="button" disabled={pending} onClick={() => setConfirming(true)} className={primary}>Send to owner</button>
          <button type="button" disabled={pending} onClick={() => run(sendMissedToMe, 'Preview sent to your inbox.')} className={secondary}>
            {pending ? 'Sending…' : 'Send a preview to me'}
          </button>
        </>
      )}
      {note && <p role="status" className="text-sm text-slate-600">{note}</p>}
    </div>
  )
}

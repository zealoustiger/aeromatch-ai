import Link from 'next/link'
import { MailWarning } from 'lucide-react'
import { getAdminEmail, isListedAdmin } from '@/lib/admin-auth'
import { listMissedMessages, type MissedMessage } from '@/lib/missedMessages'
import MissedMessageActions from '@/components/MissedMessageActions'

export const metadata = { title: 'Missed Messages', robots: { index: false } }
export const dynamic = 'force-dynamic'

export default async function MissedMessagesPage() {
  // This page shows private messages, so it checks for itself, not only in the layout.
  if (!isListedAdmin(await getAdminEmail())) return null

  let rows: MissedMessage[] | null = null
  try {
    rows = await listMissedMessages()
  } catch {
    // Shown below. Never logged with details: this page handles private messages.
  }

  return (
    <section>
      <h2 className="flex items-center gap-2 text-lg font-semibold text-slate-900">
        <MailWarning className="h-5 w-5 text-sky-500" /> Missed messages
      </h2>
      <p className="mb-4 mt-1 text-sm text-slate-500">
        Messages to listing owners who were never emailed about them and have not replied. Below is exactly what each
        owner would get. Nothing is sent until you press Send, and each owner can only be emailed once from here. You get a blind copy.
      </p>
      {rows === null ? (
        <p className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-800">Messages can&apos;t be read right now.</p>
      ) : rows.length === 0 ? (
        <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-500">
          No missed messages. Every owner has been emailed or has replied.
        </p>
      ) : (
        <div className="space-y-6">
          {rows.map((m) => (
            <article key={m.threadId} className="rounded-xl border border-slate-200 bg-white p-5">
              <Link href={m.listingUrl} className="font-semibold text-slate-900 hover:text-sky-700 hover:underline">
                {m.listingTitle}
              </Link>
              <dl className="mt-3 grid grid-cols-[5rem_1fr] gap-y-1 text-sm">
                <dt className="text-slate-400">To</dt>
                <dd className="break-all text-slate-700">{m.to}</dd>
                <dt className="text-slate-400">Reply goes to</dt>
                <dd className="break-all text-slate-700">{m.replyTo ? `${m.replyTo} (the pilot)` : 'No one'}</dd>
                <dt className="text-slate-400">Subject</dt>
                <dd className="text-slate-700">{m.subject}</dd>
              </dl>
              <iframe title={`Email about ${m.listingTitle}`} srcDoc={m.html} sandbox="" className="mt-3 h-[520px] w-full rounded-lg border border-slate-200" />
              <MissedMessageActions threadId={m.threadId} to={m.to} />
            </article>
          ))}
        </div>
      )}
    </section>
  )
}

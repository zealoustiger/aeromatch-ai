import { notFound, redirect } from 'next/navigation'
import Link from 'next/link'
import { ChevronLeft, MapPin } from 'lucide-react'
import { createServerSupabaseClient } from '@/lib/supabase-server'
import { aircraftLabel } from '@/lib/utils'
import { markThreadRead } from '@/app/actions'
import MessageThread from '@/components/MessageThread'
import type { Message } from '@/lib/types'

export default async function ThreadPage({
  params,
}: {
  params: Promise<{ threadId: string }>
}) {
  const { threadId } = await params
  const supabase = await createServerSupabaseClient()
  const { data: { user } } = await supabase.auth.getUser()

  if (!user) redirect(`/auth?next=/messages/${threadId}`)

  const { data: thread } = await supabase
    .from('threads')
    .select(`
      id, inquirer_id, owner_id,
      partnership:partnerships(id, title, make, model, year, home_airport, city, state),
      seeker:partnership_seekers(id, title),
      aircraft:aircraft_for_sale(id, title, year, make, model, registration)
    `)
    .eq('id', threadId)
    .maybeSingle()

  if (!thread) notFound()

  // Mark the thread as read for this participant on every view.
  await markThreadRead(threadId)

  const { data: initialMessages } = await supabase
    .from('messages')
    .select('*')
    .eq('thread_id', threadId)
    .order('created_at', { ascending: true })

  const p = thread.partnership as unknown as {
    id: string; title: string; make: string; model: string
    year: number | null; home_airport: string; city: string | null; state: string | null
  } | null
  const sk = thread.seeker as unknown as { id: string; title: string } | null
  const ac = thread.aircraft as unknown as {
    id: string; title: string; year: number | null; make: string | null; model: string | null; registration: string | null
  } | null

  // Offered only to the person who opened an empty conversation.
  const suggestedOpener =
    thread.inquirer_id !== user.id
      ? undefined
      : p
        ? `Hi, is the share in the ${aircraftLabel(p.make, p.model, p.year)}${p.home_airport ? ` at ${p.home_airport}` : ''} still available? I'd like to learn more about the group, scheduling and costs.`
        : sk
          ? 'Hi, I have an aircraft that might fit what you are looking for. Are you still searching?'
          : ac
            ? `Hi, is the ${ac.title} still available?`
            : undefined

  return (
    <div className="mx-auto flex h-[calc(100vh-4rem)] max-w-2xl flex-col px-0 sm:px-4 sm:py-6">
      <div className="flex flex-col rounded-none sm:rounded-xl border-0 sm:border border-slate-200 bg-white shadow-none sm:shadow-sm overflow-hidden flex-1">
        {/* Header */}
        <div className="flex items-center gap-3 border-b border-slate-200 px-4 py-3">
          <Link
            href="/messages"
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
          >
            <ChevronLeft className="h-5 w-5" />
          </Link>
          {p ? (
            <Link href={`/partnerships/${p.id}`} className="min-w-0 flex-1 hover:opacity-80">
              <p className="truncate font-semibold text-slate-900">{p.title}</p>
              <p className="flex items-center gap-1 truncate text-xs text-slate-500">
                <MapPin className="h-3 w-3 shrink-0" />
                {aircraftLabel(p.make, p.model, p.year)}
                {p.home_airport && ` · ${p.home_airport}`}
                {p.city && `, ${p.city} ${p.state}`}
              </p>
            </Link>
          ) : sk ? (
            <Link href={`/partnerships/seeking/${sk.id}`} className="min-w-0 flex-1 hover:opacity-80">
              <p className="truncate font-semibold text-slate-900">{sk.title}</p>
              <p className="truncate text-xs text-slate-500">Pilot seeking partnership</p>
            </Link>
          ) : ac ? (
            <Link href={`/aircraft/listing/${ac.id}`} className="min-w-0 flex-1 hover:opacity-80">
              <p className="truncate font-semibold text-slate-900">{ac.title}</p>
              <p className="flex items-center gap-1 truncate text-xs text-slate-500">
                <MapPin className="h-3 w-3 shrink-0" />
                {aircraftLabel(ac.make ?? '', ac.model ?? '', ac.year)}
                {ac.registration && ` · ${ac.registration}`}
              </p>
            </Link>
          ) : (
            <p className="text-sm font-medium text-slate-500">Deleted listing</p>
          )}
        </div>

        {/* Messages + compose */}
        <MessageThread
          threadId={threadId}
          currentUserId={user.id}
          initialMessages={(initialMessages ?? []) as Message[]}
          suggestedOpener={suggestedOpener}
        />
      </div>
    </div>
  )
}

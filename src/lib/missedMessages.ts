// Messages to listing owners who were never emailed about them. Until Dec 29 2026
// the alert pause held those notifications, and the 48-hour reminder skips anything
// older than 30 days, so nothing automatic will ever tell these owners.
// Server-only (service-role client).

import { createAdminClient } from '@/lib/supabase-admin'
import { buildMissedMessageEmail, sendEmail } from '@/lib/email'
import { SITE_URL } from '@/lib/seo'
import { loadSubject, type ThreadRow } from '@/lib/messageNotify'
import { isOperatorEmail, missedRun, pickReplyTo, type ThreadMessage } from '@/lib/messageNotifyRules'

export interface MissedMessage {
  threadId: string
  listingTitle: string
  listingUrl: string
  to: string
  replyTo: string | null
  subject: string
  html: string
  text: string
}

type Admin = ReturnType<typeof createAdminClient>
type Row = ThreadRow & { reminded_at: string | null }

const COLS = 'id, owner_id, inquirer_id, partnership_id, seeker_id, aircraft_for_sale_id, last_notified_at, reminded_at'

/** The email for one thread, or null when its owner needs no late notice. */
async function buildFor(admin: Admin, t: Row, messages: ThreadMessage[]): Promise<MissedMessage | null> {
  const run = missedRun(messages, t, Date.now())
  if (!run) return null
  const [{ data: owner }, { data: pilot }, subject] = await Promise.all([
    admin.auth.admin.getUserById(t.owner_id),
    admin.auth.admin.getUserById(t.inquirer_id),
    loadSubject(admin, t),
  ])
  const to = owner?.user?.email
  const from = pilot?.user?.email ?? null
  // Demo listings belong to the operator, and our own test messages are not inquiries.
  if (!to || subject.seed || isOperatorEmail(to) || (from && isOperatorEmail(from))) return null

  const replyTo = pickReplyTo({ senderIsInquirer: true, senderEmail: from, listingContactMethod: null, listingContactEmail: null })
  const built = buildMissedMessageEmail({
    threadUrl: `${SITE_URL}/messages/${t.id}`,
    listingsUrl: `${SITE_URL}/listings`,
    listingTitle: subject.title,
    ownerName: subject.contactName,
    sentOn: new Date(run.firstSentAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', timeZone: 'America/Los_Angeles' }),
    messages: run.bodies,
    senderEmail: replyTo,
  })
  return { threadId: t.id, listingTitle: subject.title, listingUrl: subject.url, to, replyTo, ...built }
}

/** Every waiting message whose owner was never emailed, oldest first. Throws on a read error. */
export async function listMissedMessages(): Promise<MissedMessage[]> {
  const admin = createAdminClient()
  const { data: threads, error } = await admin
    .from('threads')
    .select(COLS)
    .is('last_notified_at', null)
    .is('reminded_at', null)
    .order('created_at')
    .limit(200)
  if (error) throw new Error(error.message)
  const rows = (threads ?? []) as Row[]
  const found = await Promise.all(
    rows.map(async (t) => {
      const { data, error: readError } = await admin.from('messages').select('sender_id, body, created_at').eq('thread_id', t.id).order('created_at')
      if (readError) throw new Error(readError.message)
      return buildFor(admin, t, (data ?? []) as ThreadMessage[])
    })
  )
  return found.filter((m): m is MissedMessage => m !== null)
}

/**
 * Send one owner their late notice. The thread is claimed first by stamping
 * last_notified_at, so a double click or a second tab cannot email them twice.
 */
export async function sendMissedMessage(threadId: string): Promise<{ ok: boolean; reason?: string }> {
  const admin = createAdminClient()
  const { data: thread } = await admin.from('threads').select(COLS).eq('id', threadId).maybeSingle<Row>()
  if (!thread) return { ok: false, reason: 'Conversation not found.' }
  const { data: messages } = await admin.from('messages').select('sender_id, body, created_at').eq('thread_id', threadId).order('created_at')
  const email = await buildFor(admin, thread, (messages ?? []) as ThreadMessage[])
  if (!email) return { ok: false, reason: 'Already sent or answered.' }

  const { data: claimed, error } = await admin
    .from('threads')
    .update({ last_notified_at: new Date().toISOString() })
    .eq('id', threadId)
    .is('last_notified_at', null)
    .select('id')
  if (error) return { ok: false, reason: 'Could not record the send, so nothing was sent.' }
  if (!claimed?.length) return { ok: false, reason: 'Already sent.' }

  const res = await sendEmail({
    to: email.to,
    subject: email.subject,
    html: email.html,
    text: email.text,
    replyTo: email.replyTo ?? undefined,
    emailType: 'new-message',
  })
  if (res.sent) return { ok: true }
  await admin.from('threads').update({ last_notified_at: null }).eq('id', threadId)
  return { ok: false, reason: 'The email could not be sent. Nothing went out.' }
}

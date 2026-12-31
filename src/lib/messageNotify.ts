// Email the other participant when a message lands in a thread, and remind them
// when it sits unanswered. Server-only (service-role client).
//
// History worth knowing: until Dec 2026 these emails were a bare "you have a new
// message" link, fired without being awaited (so Vercel could freeze the function
// before the send) and held by the alert pause for everyone but the operator. No
// owner ever heard about an inquiry. The email now carries the message itself and
// a Reply-To, so an owner can answer from their inbox without signing in.

import { createAdminClient } from '@/lib/supabase-admin'
import { buildNewMessageEmail, buildSeedInquiryEmail, sendEmail } from '@/lib/email'
import { isSeedProfile } from '@/lib/seedProfiles'
import { SITE_URL } from '@/lib/seo'

import {
  NOTIFY_THROTTLE_MS,
  isOperatorEmail,
  pickReplyTo,
  unansweredRun,
  type ThreadMessage,
} from './messageNotifyRules'

export * from './messageNotifyRules'

export interface ThreadRow {
  id: string
  owner_id: string
  inquirer_id: string
  partnership_id: string | null
  seeker_id: string | null
  aircraft_for_sale_id: string | null
  last_notified_at: string | null
}

interface Subject {
  title: string
  url: string
  contactName: string | null
  contactEmail: string | null
  contactMethod: string | null
  seed: boolean
}

type Admin = ReturnType<typeof createAdminClient>

export async function loadSubject(admin: Admin, t: ThreadRow): Promise<Subject> {
  if (t.partnership_id) {
    const { data: p } = await admin
      .from('partnerships')
      .select('title, year, make, model, contact_name, contact_email, contact_method, source_url')
      .eq('id', t.partnership_id)
      .maybeSingle()
    return {
      title: p?.title || [p?.year, p?.make, p?.model].filter(Boolean).join(' ') || 'your partnership listing',
      url: `${SITE_URL}/partnerships/${t.partnership_id}`,
      contactName: p?.contact_name ?? null,
      contactEmail: p?.contact_email ?? null,
      contactMethod: p?.contact_method ?? null,
      seed: !!p && isSeedProfile(p),
    }
  }
  if (t.seeker_id) {
    const { data: s } = await admin
      .from('partnership_seekers')
      .select('title, contact_name, contact_email, contact_method')
      .eq('id', t.seeker_id)
      .maybeSingle()
    return {
      title: s?.title || 'your pilot-seeking post',
      url: `${SITE_URL}/partnerships/seeking/${t.seeker_id}`,
      contactName: s?.contact_name ?? null,
      contactEmail: s?.contact_email ?? null,
      contactMethod: s?.contact_method ?? null,
      seed: false,
    }
  }
  const { data: a } = t.aircraft_for_sale_id
    ? await admin.from('aircraft_for_sale').select('title, year, make, model').eq('id', t.aircraft_for_sale_id).maybeSingle()
    : { data: null }
  return {
    title: a?.title || [a?.year, a?.make, a?.model].filter(Boolean).join(' ') || 'your listing',
    url: t.aircraft_for_sale_id ? `${SITE_URL}/aircraft/listing/${t.aircraft_for_sale_id}` : SITE_URL,
    contactName: null,
    contactEmail: null,
    contactMethod: null,
    seed: false,
  }
}

export interface NotifyResult {
  sent: boolean
  reason?: string
  to?: string
  from?: string | null
  title?: string
  url?: string
}

/**
 * Email the participant who did NOT send the latest message. Resolves, never
 * throws. `reminder` skips the burst throttle and uses the follow-up wording.
 */
export async function notifyThreadRecipient(
  threadId: string,
  senderId: string,
  opts: { reminder?: boolean } = {}
): Promise<NotifyResult> {
  try {
    const admin = createAdminClient()
    const { data: thread } = await admin
      .from('threads')
      .select('id, owner_id, inquirer_id, partnership_id, seeker_id, aircraft_for_sale_id, last_notified_at')
      .eq('id', threadId)
      .maybeSingle<ThreadRow>()
    if (!thread) return { sent: false, reason: 'no-thread' }

    const recipientId = thread.inquirer_id === senderId ? thread.owner_id : thread.inquirer_id
    if (!recipientId || recipientId === senderId) return { sent: false, reason: 'no-recipient' }

    const now = Date.now()
    if (!opts.reminder && thread.last_notified_at && now - Date.parse(thread.last_notified_at) < NOTIFY_THROTTLE_MS) {
      return { sent: false, reason: 'throttled' }
    }

    const [{ data: recipientRes }, { data: senderRes }, { data: msgs }, { data: profile }, subject] = await Promise.all([
      admin.auth.admin.getUserById(recipientId),
      admin.auth.admin.getUserById(senderId),
      admin.from('messages').select('sender_id, body, created_at').eq('thread_id', threadId).order('created_at', { ascending: true }),
      admin.from('profiles').select('display_name').eq('user_id', senderId).maybeSingle(),
      loadSubject(admin, thread),
    ])
    const to = recipientRes?.user?.email
    if (!to) return { sent: false, reason: 'no-email' }
    // Reminders only: the operator still gets the first notice of each message.
    if (opts.reminder && isOperatorEmail(to)) return { sent: false, reason: 'operator' }
    const senderEmail = senderRes?.user?.email ?? null
    const quoted = unansweredRun((msgs ?? []) as ThreadMessage[], senderId)
    if (quoted.length === 0) return { sent: false, reason: 'answered' }

    const senderIsInquirer = thread.inquirer_id === senderId
    const threadUrl = `${SITE_URL}/messages/${threadId}`
    const replyTo = pickReplyTo({
      senderIsInquirer,
      senderEmail,
      listingContactMethod: subject.contactMethod,
      listingContactEmail: subject.contactEmail,
    })

    // An inquiry on a seed persona goes to the operator with the persona named,
    // so they know which hat to answer in.
    const built =
      subject.seed && senderIsInquirer && !opts.reminder
        ? buildSeedInquiryEmail({
            personaName: subject.contactName ?? 'Seed listing',
            listingTitle: subject.title,
            listingUrl: subject.url,
            threadUrl,
            inquirerEmail: senderEmail,
            body: quoted.join('\n\n'),
          })
        : buildNewMessageEmail({
            threadUrl,
            listingTitle: subject.title,
            senderName: profile?.display_name ?? null,
            senderEmail: replyTo,
            messages: quoted,
            reminder: opts.reminder,
          })

    const res = await sendEmail({
      ...built,
      to,
      replyTo: replyTo ?? undefined,
      emailType: opts.reminder ? 'message-reminder' : subject.seed && senderIsInquirer ? 'seed-inquiry' : 'new-message',
    })
    if (res.sent) {
      await admin
        .from('threads')
        .update(opts.reminder ? { reminded_at: new Date().toISOString() } : { last_notified_at: new Date().toISOString() })
        .eq('id', threadId)
    }
    return {
      sent: res.sent,
      reason: res.sent ? undefined : res.reason,
      to,
      from: profile?.display_name ?? senderEmail,
      title: subject.title,
      url: threadUrl,
    }
  } catch (e) {
    console.error('[messageNotify] failed', e)
    return { sent: false, reason: 'error' }
  }
}

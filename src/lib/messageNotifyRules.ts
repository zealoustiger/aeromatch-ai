// Pure rules behind message notifications (no I/O), split out so they can be
// unit-tested directly. The sending lives in messageNotify.ts.

/** Don't email twice for one burst of messages; the email quotes the whole burst. */
export const NOTIFY_THROTTLE_MS = 2 * 60 * 1000
/** A message unanswered this long gets one reminder. */
export const REMINDER_AFTER_MS = 48 * 60 * 60 * 1000
/** …unless it is older than this: a reminder months late helps nobody. */
export const REMINDER_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000
/** Most recent messages quoted in one email. */
export const QUOTED_MESSAGES_MAX = 5

export interface ThreadMessage {
  sender_id: string
  body: string
  created_at: string
}

/**
 * The run of messages at the end of a thread that the other side has not
 * answered: every trailing message from `senderId`, oldest first, capped.
 */
export function unansweredRun(messages: ThreadMessage[], senderId: string, max = QUOTED_MESSAGES_MAX): string[] {
  const sorted = [...messages].sort((a, b) => a.created_at.localeCompare(b.created_at))
  const run: string[] = []
  for (let i = sorted.length - 1; i >= 0; i--) {
    if (sorted[i].sender_id !== senderId) break
    run.unshift(sorted[i].body)
  }
  // Someone hammering Send on the same text (no "sent" state, pre-fix) is one message.
  const deduped = run.filter((body, i) => i === 0 || body.trim() !== run[i - 1].trim())
  return deduped.slice(-max)
}

/**
 * Whose address a mail-client Reply should reach, or null to keep replies on the
 * site. An inquirer wrote first and wants an answer, so their address is shared
 * with the owner. An owner's address is shared only if their listing already
 * publishes email as a contact method.
 */
export function pickReplyTo(opts: {
  senderIsInquirer: boolean
  senderEmail: string | null
  listingContactMethod: string | null
  listingContactEmail: string | null
}): string | null {
  if (opts.senderIsInquirer) return opts.senderEmail || null
  const publishesEmail = opts.listingContactMethod === 'email' || opts.listingContactMethod === 'both'
  return publishesEmail ? opts.listingContactEmail || opts.senderEmail || null : null
}

export interface ReminderCandidate {
  last_message_at: string | null
  reminded_at: string | null
}

/** True when a thread's last message has waited long enough for its one reminder. */
export function dueForReminder(t: ReminderCandidate, nowMs: number): boolean {
  if (!t.last_message_at) return false
  const last = Date.parse(t.last_message_at)
  if (!Number.isFinite(last)) return false
  const age = nowMs - last
  if (age < REMINDER_AFTER_MS || age > REMINDER_MAX_AGE_MS) return false
  // One reminder per unanswered message: a later message re-arms it.
  return !t.reminded_at || Date.parse(t.reminded_at) < last
}

/**
 * True for the operator's own accounts. They own the demo listings, so a
 * reminder about an unanswered message there is noise (Brian, Dec 29 2026).
 * The operator address is always included, so this holds if ADMIN_EMAILS is unset.
 */
export function isOperatorEmail(email: string, adminEmails: string = process.env.ADMIN_EMAILS ?? ''): boolean {
  const operators = ['zealoustiger@gmail.com', ...adminEmails.split(',')].map((e) => e.trim().toLowerCase())
  return operators.filter(Boolean).includes(email.trim().toLowerCase())
}

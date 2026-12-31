'use server'

import { assertAdmin, isListedAdmin } from '@/lib/admin-auth'
import { sendEmail } from '@/lib/email'
import { listMissedMessages, sendMissedMessage } from '@/lib/missedMessages'

async function requireListedAdmin(): Promise<string> {
  const email = await assertAdmin()
  if (!isListedAdmin(email)) throw new Error('Not authorized')
  return email
}

/** Email the owner. The server rebuilds the email, so nothing from the browser is sent. */
export async function sendMissedToOwner(threadId: string): Promise<{ ok: boolean; reason?: string }> {
  await requireListedAdmin()
  return sendMissedMessage(threadId)
}

/** The same email to the signed-in admin only. A Reply comes back to them, not to the pilot. */
export async function sendMissedToMe(threadId: string): Promise<{ ok: boolean; reason?: string }> {
  const me = await requireListedAdmin()
  const email = (await listMissedMessages()).find((m) => m.threadId === threadId)
  if (!email) return { ok: false, reason: 'Already sent or answered.' }
  const res = await sendEmail({
    to: me,
    subject: `[Preview] ${email.subject}`,
    html: email.html,
    text: email.text,
    replyTo: me,
    emailType: 'admin-preview-missed-message',
  })
  return res.sent ? { ok: true } : { ok: false, reason: 'The preview could not be sent.' }
}

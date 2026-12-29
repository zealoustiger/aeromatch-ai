import { test as it, describe } from 'node:test'
import assert from 'node:assert/strict'
import { dueForReminder, isOperatorEmail, pickReplyTo, unansweredRun, REMINDER_AFTER_MS, REMINDER_MAX_AGE_MS } from './messageNotifyRules.ts'
import { buildNewMessageEmail, isEmailAllowed } from './email.ts'

const expect = (actual: unknown) => ({
  toEqual: (v: unknown) => assert.deepEqual(actual, v),
  toBe: (v: unknown) => assert.equal(actual, v),
  toBeNull: () => assert.equal(actual, null),
  toContain: (v: string) => assert.ok(String(actual).includes(v), `expected to contain: ${v}`),
  not: { toContain: (v: string) => assert.ok(!String(actual).includes(v), `expected not to contain: ${v}`) },
})

const at = (min: number) => new Date(Date.UTC(2026, 11, 1, 0, min)).toISOString()

describe('unansweredRun', () => {
  it('returns the trailing messages from the sender, oldest first', () => {
    const msgs = [
      { sender_id: 'a', body: 'first', created_at: at(1) },
      { sender_id: 'b', body: 'reply', created_at: at(2) },
      { sender_id: 'a', body: 'second', created_at: at(3) },
      { sender_id: 'a', body: 'third', created_at: at(4) },
    ]
    expect(unansweredRun(msgs, 'a')).toEqual(['second', 'third'])
  })

  it('is empty once the other side has answered', () => {
    const msgs = [
      { sender_id: 'a', body: 'hello', created_at: at(1) },
      { sender_id: 'b', body: 'hi back', created_at: at(2) },
    ]
    expect(unansweredRun(msgs, 'a')).toEqual([])
  })

  it('collapses the same text sent repeatedly', () => {
    const msgs = [1, 2, 3].map((m) => ({ sender_id: 'a', body: 'Did you find a partnership?', created_at: at(m) }))
    expect(unansweredRun(msgs, 'a')).toEqual(['Did you find a partnership?'])
  })

  it('keeps only the most recent few', () => {
    const msgs = Array.from({ length: 9 }, (_, i) => ({ sender_id: 'a', body: `m${i}`, created_at: at(i) }))
    expect(unansweredRun(msgs, 'a', 3)).toEqual(['m6', 'm7', 'm8'])
  })
})

describe('pickReplyTo', () => {
  it('shares an inquirer address with the owner', () => {
    expect(
      pickReplyTo({ senderIsInquirer: true, senderEmail: 'buyer@x.com', listingContactMethod: 'platform', listingContactEmail: 'o@x.com' })
    ).toBe('buyer@x.com')
  })

  it('keeps an owner address private when the listing is message-only', () => {
    expect(
      pickReplyTo({ senderIsInquirer: false, senderEmail: 'owner@x.com', listingContactMethod: 'platform', listingContactEmail: 'owner@x.com' })
    ).toBeNull()
  })

  it('uses the published contact email when the listing shows one', () => {
    expect(
      pickReplyTo({ senderIsInquirer: false, senderEmail: 'login@x.com', listingContactMethod: 'both', listingContactEmail: 'public@x.com' })
    ).toBe('public@x.com')
  })
})

describe('dueForReminder', () => {
  const now = Date.UTC(2026, 11, 10)
  const ago = (ms: number) => new Date(now - ms).toISOString()

  it('waits 48 hours', () => {
    expect(dueForReminder({ last_message_at: ago(REMINDER_AFTER_MS - 60_000), reminded_at: null }, now)).toBe(false)
    expect(dueForReminder({ last_message_at: ago(REMINDER_AFTER_MS + 60_000), reminded_at: null }, now)).toBe(true)
  })

  it('reminds once per unanswered message', () => {
    const last = ago(REMINDER_AFTER_MS * 2)
    expect(dueForReminder({ last_message_at: last, reminded_at: ago(REMINDER_AFTER_MS) }, now)).toBe(false)
    // A newer message than the last reminder re-arms it.
    expect(dueForReminder({ last_message_at: last, reminded_at: ago(REMINDER_AFTER_MS * 3) }, now)).toBe(true)
  })

  it('leaves stale and empty threads alone', () => {
    expect(dueForReminder({ last_message_at: ago(REMINDER_MAX_AGE_MS + 60_000), reminded_at: null }, now)).toBe(false)
    expect(dueForReminder({ last_message_at: null, reminded_at: null }, now)).toBe(false)
  })
})

describe('message notification email', () => {
  it('carries the message, the listing and a way to reply', () => {
    const e = buildNewMessageEmail({
      threadUrl: 'https://clubhanger.com/messages/t1',
      listingTitle: '2011 Pipistrel Virus SW100',
      senderName: 'Pat',
      senderEmail: 'pat@example.com',
      messages: ['Is the share <still> available?'],
    })
    expect(e.subject).toBe('New message about 2011 Pipistrel Virus SW100')
    expect(e.html).toContain('Is the share &lt;still&gt; available?')
    expect(e.html).toContain('Reply to this email to answer Pat directly at pat@example.com')
    expect(e.text).toContain('> Is the share <still> available?')
    expect(e.text).toContain('https://clubhanger.com/messages/t1')
  })

  it('does not offer an email reply when no address is shared', () => {
    const e = buildNewMessageEmail({ threadUrl: 'https://clubhanger.com/messages/t1', messages: ['hi'] })
    expect(e.html).not.toContain('Reply to this email')
    expect(e.html).toContain('Reply on ClubHanger to answer.')
  })

  it('words a reminder as a follow-up', () => {
    const e = buildNewMessageEmail({ threadUrl: 'u', listingTitle: 'Bonanza share', messages: ['hi'], reminder: true })
    expect(e.subject).toBe('Still waiting on a reply: Bonanza share')
    expect(e.text).toContain('Already answered by email or phone?')
  })

  it('still works as the bare notice', () => {
    const e = buildNewMessageEmail({ threadUrl: 'https://clubhanger.com/messages/t1' })
    expect(e.subject).toBe('New message on ClubHanger')
    expect(e.html).toContain('Read message')
  })
})

describe('alert pause', () => {
  it('never holds person-to-person mail', () => {
    for (const type of ['new-message', 'seed-inquiry', 'message-reminder']) {
      expect(isEmailAllowed('stranger@example.com', type)).toBe(true)
    }
  })
})

describe('isOperatorEmail', () => {
  it('matches the operator even when no admin list is configured', () => {
    expect(isOperatorEmail(' ZealousTiger@gmail.com', '')).toBe(true)
  })
  it('matches configured admins and nobody else', () => {
    expect(isOperatorEmail('admin@example.com', 'x@example.com, Admin@example.com')).toBe(true)
    expect(isOperatorEmail('owner@example.com', 'admin@example.com')).toBe(false)
    expect(isOperatorEmail('', '')).toBe(false)
  })
})

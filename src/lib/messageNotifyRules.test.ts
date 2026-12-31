import { test as it, describe } from 'node:test'
import assert from 'node:assert/strict'
import { dueForReminder, isOperatorEmail, missedRun, pickReplyTo, unansweredRun, REMINDER_AFTER_MS, REMINDER_MAX_AGE_MS } from './messageNotifyRules.ts'
import { buildMissedMessageEmail, buildNewMessageEmail, buildSeedInquiryEmail, isEmailAllowed, messageBcc, sendEmail } from './email.ts'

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

describe('missedRun', () => {
  const t = { owner_id: 'o', inquirer_id: 'p', last_notified_at: null, reminded_at: null }
  const now = Date.parse(at(0)) + 40 * 86_400_000
  const msgs = [
    { sender_id: 'p', body: 'second', created_at: at(5) },
    { sender_id: 'p', body: 'first', created_at: at(1) },
  ]
  it('returns every message the owner never heard about, dated by the first', () => {
    expect(missedRun(msgs, t, now)).toEqual({ firstSentAt: at(1), bodies: ['first', 'second'] })
  })
  it('is null once the owner was emailed, reminded, or replied', () => {
    expect(missedRun(msgs, { ...t, last_notified_at: at(6) }, now)).toBeNull()
    expect(missedRun(msgs, { ...t, reminded_at: at(6) }, now)).toBeNull()
    expect(missedRun([...msgs, { sender_id: 'o', body: 'yes', created_at: at(3) }], t, now)).toBeNull()
  })
  it('is null for an empty conversation or a message sent minutes ago', () => {
    expect(missedRun([], t, now)).toBeNull()
    expect(missedRun(msgs, t, Date.parse(at(10)))).toBeNull()
  })
})

describe('buildMissedMessageEmail', () => {
  const base = { threadUrl: 'https://clubhanger.com/messages/t1', listingsUrl: 'https://clubhanger.com/listings', listingTitle: 'Bonanza <share>', sentOn: 'November 22', messages: ['Is it <b>available</b>?'] }
  it('explains the bug, quotes the message, and signs as the team', () => {
    const e = buildMissedMessageEmail({ ...base, ownerName: 'Sam Lee', senderEmail: 'pilot@example.com' })
    expect(e.text).toContain('Hi Sam,')
    expect(e.text).toContain('A bug on our site kept the email notification from reaching you.')
    expect(e.text).toContain('directly at pilot@example.com')
    expect(e.text).toContain('The ClubHanger team')
    expect(e.html).toContain('Is it &lt;b&gt;available&lt;/b&gt;?')
    expect(e.html).not.toContain('Bonanza <share>')
  })
  it('never invites an email reply that would reach nobody', () => {
    expect(buildMissedMessageEmail(base).text).not.toContain('reply to this email')
  })
})

describe('messageBcc', () => {
  it('copies the operator on messaging email only', () => {
    for (const type of ['new-message', 'seed-inquiry', 'message-reminder']) {
      expect(messageBcc('owner@example.com', type, 'op@example.com')).toEqual(['op@example.com'])
    }
    for (const type of ['alert-digest', 'match-alert', 'alert-confirm', undefined]) {
      expect(messageBcc('owner@example.com', type, 'op@example.com')).toEqual([])
    }
  })
  it('never copies the recipient, and an empty setting turns it off', () => {
    expect(messageBcc('Op@example.com', 'new-message', 'op@example.com')).toEqual([])
    expect(messageBcc('owner@example.com', 'new-message', '')).toEqual([])
  })
  it('reaches the mail provider as a bcc, never in the visible recipients', async () => {
    const realFetch = globalThis.fetch
    const bodies: Record<string, unknown>[] = []
    process.env.RESEND_API_KEY = 'test'
    globalThis.fetch = (async (_url: unknown, init: RequestInit) => {
      bodies.push(JSON.parse(String(init.body)))
      return new Response(JSON.stringify({ id: 'x' }), { status: 200 })
    }) as typeof fetch
    try {
      await sendEmail({ to: 'owner@example.com', subject: 's', html: 'h', emailType: 'new-message' })
      await sendEmail({ to: 'owner@example.com', subject: 's', html: 'h', emailType: 'alert-confirm' })
    } finally {
      globalThis.fetch = realFetch
      delete process.env.RESEND_API_KEY
    }
    expect(bodies[0].to).toBe('owner@example.com')
    expect((bodies[0].bcc as string[]).length).toBe(1)
    expect(bodies[1].bcc).toBe(undefined)
  })
})

describe('quoted messages in dark mode', () => {
  it('recolours the text along with the box', () => {
    const quote = 'Is the share available?'
    const emails = [
      buildNewMessageEmail({ threadUrl: 'u', messages: [quote] }),
      buildNewMessageEmail({ threadUrl: 'u', messages: [quote], reminder: true }),
      buildMissedMessageEmail({ threadUrl: 'u', listingsUrl: 'l', listingTitle: 't', sentOn: 'November 22', messages: [quote] }),
      buildSeedInquiryEmail({ personaName: 'p', listingTitle: 't', listingUrl: 'u', threadUrl: 'u', inquirerEmail: null, body: quote }),
    ]
    for (const e of emails) {
      assert.match(e.html, new RegExp(`class="ch-card ch-heading"[^>]*>${quote.replace('?', '\\?')}`))
    }
  })
})

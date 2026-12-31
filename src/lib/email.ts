// Transactional email — Resend, with a safe no-op fallback.
//
// Sends via the Resend HTTP API when `RESEND_API_KEY` is present; when it is NOT
// (e.g. this environment, or before the human verifies a sender domain), every
// call is a logged no-op that returns `{ sent:false, reason:'no-key' }`. This
// lets the whole double-opt-in flow ship and be exercised end-to-end safely —
// nothing actually leaves the building until the key is dropped in, at which
// point it "just works" with no further code change.
//
// Server-only — never import into a client component (it reads server env + the
// API key).

import type { CompResult } from '@/lib/aircraftComps'
import type { AlertFunnelWeeklySnapshot } from '@/lib/alertFunnelWeekly'
import type { AlertFrequency } from '@/lib/alertFrequency'

const RESEND_ENDPOINT = 'https://api.resend.com/emails'

/** Sender identity. Override with ALERTS_FROM_EMAIL once a domain is verified. */
const FROM = process.env.ALERTS_FROM_EMAIL || 'ClubHanger <alerts@clubhanger.com>'

/** Domain portion of the real sender identity (e.g. "clubhanger.com" out of
 *  "ClubHanger <alerts@clubhanger.com>"), for the deliverability DNS self-check —
 *  derived from the same `FROM` every real send uses, never a separate guess. */
export function getAlertsSendDomain(): string {
  const match = FROM.match(/@([^>\s]+)/)
  return match ? match[1] : 'clubhanger.com'
}

/**
 * Optional monitored reply-to address for alert emails. Unset by default (every
 * send stays exactly as today); once a human sets `ALERTS_REPLY_TO`, `sendEmail`
 * passes it to Resend on every send and the digest builders below add a quiet
 * "just reply" footer line — never invite a reply nobody will read.
 */

export type SendEmailInput = {
  to: string
  subject: string
  html: string
  /** Plain-text fallback; recommended for deliverability. */
  text?: string
  /**
   * Where a plain "Reply" in the recipient's mail client should go. Used by
   * message notifications so an owner can answer the sender straight from their
   * inbox. Falls back to ALERTS_REPLY_TO when omitted.
   */
  replyTo?: string
  /**
   * The recipient's own token-scoped unsubscribe URL, when this email is part of
   * the alerts system. When present, `sendEmail` adds RFC 8058 one-click
   * `List-Unsubscribe` headers so Gmail/Yahoo's native "Unsubscribe" affordance
   * works and bulk-sender deliverability rules are met.
   */
  unsubscribeUrl?: string
  /**
   * A short, stable label for which template this is (e.g. "alert-digest",
   * "price-drop"). Sent to Resend as a `type` tag, which Resend echoes back on
   * `email.opened`/`email.clicked` webhook events — the only way to roll up
   * engagement stats per email type (see `resendWebhook.ts`/`emailEngagement.ts`).
   */
  emailType?: string
}

export type SendEmailResult =
  | { sent: true; id: string | null }
  | { sent: false; reason: 'no-key' | 'error' | 'suppressed'; detail?: string }

// ── WHO GETS ALERT EMAIL ─────────────────────────────────────────────────────
// Alerts were paused for everyone but the operator from Aug 27 2026. Brian asked
// on Dec 30 2026 to turn every email on. They open to everyone once
// EMAIL_POSTAL_ADDRESS is set, because US law (CAN-SPAM) wants a mailing address
// in them. Without it, only the operator gets them.
//
// This gate sits in `sendEmail`, the single chokepoint every app send goes through.
// TO PAUSE AGAIN: set EMAIL_ALLOWLIST to the addresses that may still get alerts.
// An empty EMAIL_ALLOWLIST opens alerts to everyone whatever else is set.
const POSTAL_ADDRESS = (process.env.EMAIL_POSTAL_ADDRESS ?? '').trim()
const OPERATOR_EMAIL = 'zealoustiger@gmail.com'
const EMAIL_ALLOWLIST = (process.env.EMAIL_ALLOWLIST ?? (POSTAL_ADDRESS ? '' : OPERATOR_EMAIL))
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean)

// Double-opt-in confirmations still go out to everyone: a signup that shows
// "check your email" and then delivers nothing is a dead end, and these carry no
// alert content. Subscribers keep accumulating as confirmed; they simply receive
// no alert mail until the pause lifts.
//
// Person-to-person mail is exempt too. The pause is about alert content; a member's
// message to a listing owner is not an alert, and holding its notification means
// the owner never learns anyone wrote (which is what happened Aug 27 – Dec 5 2026).
const ALLOWLIST_EXEMPT_TYPES = new Set([
  'alert-confirm',
  'email-change-confirm',
  // Someone asked for this link to change or stop their own alerts.
  'manage-link',
  'new-message',
  'seed-inquiry',
  'message-reminder',
  // Opens one kind of alert to everyone without lifting the pause on the rest,
  // e.g. EMAIL_OPEN_TYPES=match-alert.
  ...(process.env.EMAIL_OPEN_TYPES ?? '').split(',').map((t) => t.trim()).filter(Boolean),
])

// Held for everyone, whatever the settings above say. Brian asked on Dec 30 2026 to
// pause "widen your search" while there are too few partnerships to widen to.
// TO TURN IT BACK ON: set EMAIL_HELD_TYPES to an empty string. It is a one-time
// email and held sends stay eligible, so nobody misses it.
const HELD_TYPES = new Set(
  (process.env.EMAIL_HELD_TYPES ?? 'widen-suggestion').split(',').map((t) => t.trim()).filter(Boolean)
)

/**
 * True when a send outcome is final — it either went out, or was deliberately
 * not sent (no provider configured, or held by the alert pause above). Callers
 * advance their last-sent watermark on this, never on a real error.
 *
 * Suppressed MUST count: if a paused send left the watermark untouched, every
 * held day would still be "new" when the pause lifts and each subscriber would
 * get one enormous back-catalog blast — the exact thing the baseline-first rule
 * exists to prevent.
 */
export function isTerminalSendOutcome(r: SendEmailResult): boolean {
  return r.sent || r.reason === 'no-key' || r.reason === 'suppressed'
}

// ── TEMPORARY COPY OF MESSAGING EMAIL ────────────────────────────────────────
// Brian asked (Dec 30 2026) for a blind copy of every member-to-member messaging
// email "for now". Alert and match emails are not copied.
// TO STOP: set MESSAGE_BCC to an empty string. Set it to another address (or a
// comma-separated list) to copy someone else.
const MESSAGE_BCC_TYPES = new Set(['new-message', 'seed-inquiry', 'message-reminder'])

/** Who is blind-copied on this send. Never the person it is already going to. */
export function messageBcc(
  to: string,
  emailType?: string,
  setting: string = process.env.MESSAGE_BCC ?? OPERATOR_EMAIL
): string[] {
  if (!emailType || !MESSAGE_BCC_TYPES.has(emailType)) return []
  const recipient = to.trim().toLowerCase()
  return setting
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter((e) => e && e !== recipient)
}

/** Whether this send is permitted under the temporary alert pause. */
export function isEmailAllowed(to: string, emailType?: string): boolean {
  if (emailType && HELD_TYPES.has(emailType)) return false
  if (EMAIL_ALLOWLIST.length === 0) return true // gate lifted
  if (emailType && ALLOWLIST_EXEMPT_TYPES.has(emailType)) return true
  // An admin's own test copy, which only ever goes to that admin.
  if (emailType?.startsWith('admin-preview-') || emailType === 'admin-alert-digest-replay') return true
  return EMAIL_ALLOWLIST.includes(to.trim().toLowerCase())
}

/**
 * Adds the mailing address under an email's footer. For alert mail only, which is
 * the mail that carries an unsubscribe link; member messages don't need it.
 */
export function withPostalAddress<T extends { html: string; text?: string }>(email: T, address: string = POSTAL_ADDRESS): T {
  if (!address) return email
  const line = `<p class="ch-muted" style="max-width:480px;margin:0 auto;padding:0 24px 28px;font-size:12px;line-height:1.6;color:#a89f8e;">ClubHanger &middot; ${escapeHtml(address)}</p>`
  return {
    ...email,
    html: email.html.replace(/<\/body>/i, () => `${line}\n  </body>`),
    ...(email.text ? { text: `${email.text}\n\nClubHanger, ${address}` } : {}),
  }
}

/**
 * RFC 8058 one-click unsubscribe headers, keyed off a per-recipient unsubscribe
 * URL. Returns `undefined` when there is no such URL (e.g. non-alert emails),
 * so callers can spread the result without an empty `headers: {}`.
 */
export function buildListUnsubscribeHeaders(
  unsubscribeUrl?: string
): Record<string, string> | undefined {
  if (!unsubscribeUrl) return undefined
  return {
    'List-Unsubscribe': `<${unsubscribeUrl}>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  }
}

// --- Send retry policy -------------------------------------------------------
//
// Retry only a *transient* Resend failure — HTTP 429 (rate limit, default ~2 req/s)
// or a 5xx — with backoff, so one mid-loop rate-limit doesn't silently lose a
// subscriber's email for the whole period. A 4xx (bad address, auth) hard-fails
// on the first try and a thrown network error returns immediately, both exactly
// as before. Kept in this file (not a separate module) because `email.ts` is
// deliberately import-free so its unit test can load it under `node --test`.

/** Initial attempt + up to this-many-minus-one retries. */
export const MAX_SEND_ATTEMPTS = 3
/** Base backoff for the first retry when there's no `Retry-After` to honor. */
export const RETRY_BASE_MS = 400
/** Hard ceiling on any single backoff wait, so one bad `Retry-After` can't hang a loop. */
export const RETRY_MAX_MS = 8_000

/** A 429 (rate limit) or any 5xx is worth retrying; a 4xx (bad address, auth) is not. */
export function isRetriableStatus(status: number): boolean {
  return status === 429 || (status >= 500 && status <= 599)
}

/**
 * Parse an HTTP `Retry-After` header into milliseconds. Supports both forms:
 * delta-seconds (`"120"`) and an HTTP-date. Returns `null` when absent or
 * unparseable so the caller falls back to computed backoff. Never negative.
 */
export function parseRetryAfterMs(
  header: string | null | undefined,
  nowMs: number = Date.now()
): number | null {
  if (header == null) return null
  const trimmed = header.trim()
  if (trimmed === '') return null
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000 // delta-seconds
  const dateMs = Date.parse(trimmed) // HTTP-date
  if (!Number.isNaN(dateMs)) return Math.max(0, dateMs - nowMs)
  return null
}

/**
 * Decide whether a failed attempt should retry and, if so, after how long.
 * `attempt` is the 1-based number of the attempt that just failed. `rand` and
 * `nowMs` are injectable so tests are deterministic.
 */
export function planEmailRetry(opts: {
  status: number
  attempt: number
  retryAfter?: string | null
  maxAttempts?: number
  nowMs?: number
  rand?: number
}): { retry: boolean; delayMs: number } {
  const maxAttempts = opts.maxAttempts ?? MAX_SEND_ATTEMPTS
  if (!isRetriableStatus(opts.status)) return { retry: false, delayMs: 0 }
  if (opts.attempt >= maxAttempts) return { retry: false, delayMs: 0 }

  const retryAfterMs = parseRetryAfterMs(opts.retryAfter, opts.nowMs ?? Date.now())
  if (retryAfterMs != null) {
    return { retry: true, delayMs: Math.min(RETRY_MAX_MS, Math.max(0, retryAfterMs)) }
  }

  const rand = opts.rand ?? Math.random()
  const base = RETRY_BASE_MS * Math.pow(2, opts.attempt - 1)
  const jitter = base * 0.5 * rand // 0 .. +50%
  return { retry: true, delayMs: Math.min(RETRY_MAX_MS, Math.round(base + jitter)) }
}

/** Default awaitable delay; injectable so tests run instantly. */
function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * The outcome of one send attempt, as reported to `withEmailRetry`:
 * - `{ value }` — terminal (a success, or a non-retriable hard failure); return it.
 * - `{ retriable: true, status, retryAfter, value }` — a transient failure (429/5xx);
 *   retry per `planEmailRetry`, and if attempts are exhausted return `value`.
 */
export type EmailAttemptOutcome<T> =
  | { retriable?: false; value: T }
  | { retriable: true; status: number; retryAfter: string | null; value: T }

/**
 * Run `attemptFn` (1-based attempt number) up to `MAX_SEND_ATTEMPTS` times,
 * sleeping the backoff `planEmailRetry` computes between transient failures.
 * Generic and side-effect-free apart from the injected `sleep`, so the whole
 * retry loop is unit-testable — `sendEmail` is a thin adapter over it.
 */
export async function withEmailRetry<T>(
  attemptFn: (attempt: number) => Promise<EmailAttemptOutcome<T>>,
  deps?: {
    sleep?: (ms: number) => Promise<void>
    maxAttempts?: number
    rand?: () => number
  }
): Promise<T> {
  const maxAttempts = deps?.maxAttempts ?? MAX_SEND_ATTEMPTS
  const sleep = deps?.sleep ?? defaultSleep
  for (let attempt = 1; ; attempt++) {
    const outcome = await attemptFn(attempt)
    if (!outcome.retriable) return outcome.value
    const plan = planEmailRetry({
      status: outcome.status,
      attempt,
      retryAfter: outcome.retryAfter,
      maxAttempts,
      rand: deps?.rand?.(),
    })
    if (!plan.retry) return outcome.value
    await sleep(plan.delayMs)
  }
}

/**
 * Send one transactional email. Resolves (never throws) so a caller in a
 * server action / route handler can fire-and-forget without risking a 500.
 */
export async function sendEmail(input: SendEmailInput): Promise<SendEmailResult> {
  // Alert pause — checked BEFORE the key so it holds in every environment.
  if (!isEmailAllowed(input.to, input.emailType)) {
    console.log(
      `[email:suppressed] alert pause — held "${input.subject}" (${input.emailType ?? 'untagged'}) to ${input.to}`
    )
    return { sent: false, reason: 'suppressed' }
  }

  const key = process.env.RESEND_API_KEY
  if (!key) {
    // No provider configured yet — log and no-op so callers stay simple/safe.
    console.log(
      `[email:noop] would send "${input.subject}" to ${input.to} (no RESEND_API_KEY)`
    )
    return { sent: false, reason: 'no-key' }
  }

  const listUnsubscribeHeaders = buildListUnsubscribeHeaders(input.unsubscribeUrl)
  const replyTo = input.replyTo || process.env.ALERTS_REPLY_TO || undefined
  const bcc = messageBcc(input.to, input.emailType)
  const { html, text } = input.unsubscribeUrl ? withPostalAddress(input) : input
  const body = JSON.stringify({
    from: FROM,
    to: input.to,
    ...(bcc.length ? { bcc } : {}),
    subject: input.subject,
    html,
    ...(text ? { text } : {}),
    ...(replyTo ? { reply_to: replyTo } : {}),
    ...(listUnsubscribeHeaders ? { headers: listUnsubscribeHeaders } : {}),
    ...(input.emailType ? { tags: [{ name: 'type', value: input.emailType }] } : {}),
  })

  // Retry only transient failures (429 rate-limit / 5xx) with backoff, so one
  // mid-loop rate-limit doesn't silently lose a subscriber's email for the whole
  // period. A 4xx (bad address) hard-fails on the first try, and a thrown network
  // error returns immediately — both exactly as before.
  return withEmailRetry<SendEmailResult>(async (attempt) => {
    try {
      const res = await fetch(RESEND_ENDPOINT, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${key}`,
          'content-type': 'application/json',
        },
        body,
      })
      if (!res.ok) {
        const detail = await res.text().catch(() => '')
        const value: SendEmailResult = { sent: false, reason: 'error', detail: `${res.status}` }
        if (isRetriableStatus(res.status)) {
          console.warn(`[email] Resend ${res.status} on attempt ${attempt}; will retry if attempts remain`)
          return { retriable: true, status: res.status, retryAfter: res.headers.get('retry-after'), value }
        }
        console.error(`[email] Resend ${res.status}: ${detail.slice(0, 300)}`)
        return { value }
      }
      const json = (await res.json().catch(() => null)) as { id?: string } | null
      return { value: { sent: true, id: json?.id ?? null } }
    } catch (err) {
      console.error('[email] Resend request failed:', err)
      return { value: { sent: false, reason: 'error', detail: String(err) } }
    }
  })
}

/**
 * Build the double-opt-in confirmation email for a new-listing alert signup.
 * `context` is the human-readable thing being alerted on (e.g. "Cessna 172"),
 * may be empty. Returns subject + html + text ready for `sendEmail`.
 *
 * `preview` — up to 3 real, currently-matching listings ("here's what you'd
 * be watching"), from the same `getAlertDigestPreview` fetcher the "send a
 * sample digest" action already uses. Pass `null`/omit for a source_path
 * shape that can't be matched (e.g. a "watch this listing" alert, or a query
 * error) — the email then renders exactly as before, no preview section.
 * Pass `{ count: 0, samples: [] }` for a real, confirmed zero-match alert —
 * this renders the honest "None match right now" line rather than silently
 * omitting the section, so a genuinely empty search doesn't look untested.
 */
export function buildAlertConfirmEmail(opts: {
  context: string | null
  confirmUrl: string
  manageUrl: string
  unsubscribeUrl: string
  preview?: { count: number; samples: AlertDigestSample[] } | null
}): { subject: string; html: string; text: string } {
  const thing = alertTopic(opts.context)
  const forThingText = !thing
    ? ''
    : /^(aircraft )?partnerships\b/i.test(thing)
      ? ` for new ${thing}`
      : topicHasClause(thing)
        ? ` for new listings matching ${thing}`
        : ` for new ${thing} listings`
  const forThing = escapeHtml(forThingText)
  const subject = thing
    ? `Confirm your ClubHanger alerts for ${thing}`
    : 'Confirm your ClubHanger listing alerts'

  const manageUrl = withUtm(opts.manageUrl, 'confirm')
  const samples = (opts.preview?.samples ?? []).map((s) => ({ ...s, url: withUtm(s.url, 'confirm') }))
  const previewHtml = !opts.preview
    ? ''
    : samples.length > 0
      ? `<p style="font-size:13px;font-weight:700;color:#0f172a;margin:0 0 10px;">Here&rsquo;s what you&rsquo;d be watching:</p>
        <div style="margin:0 0 22px;">${samples.map((s) => sampleCardHtml(s)).join('')}</div>`
      : `<p style="font-size:13px;line-height:1.6;color:#64748b;background:#f8f7f4;border:1px solid #ece6dc;border-radius:10px;padding:10px 12px;margin:0 0 22px;">None match right now &mdash; you&rsquo;ll be first to know when one does.</p>`

  const previewCount = opts.preview?.count ?? null
  const preheaderText =
    previewCount != null
      ? previewCount > 0
        ? `${previewCount === 1 ? '1 listing matches' : `${previewCount} listings match`} right now — confirm to start getting alerts${forThingText}.`
        : `Confirm to start getting alerts${forThingText} — you'll be first to know when one matches.`
      : `One click to start getting alerts${forThingText}.`

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    ${preheaderHtml(preheaderText)}
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:28px 24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:20px;font-weight:700;margin:0 0 12px;">Almost there — confirm your alerts</h1>
        <p class="ch-text" style="font-size:15px;line-height:1.6;color:#334155;margin:0 0 22px;">
          Thanks for signing up${forThing} on ClubHanger. One click and you&rsquo;re set — we&rsquo;ll
          only email you when a genuinely new matching listing shows up, never anything else.
        </p>
        ${previewHtml}
        <p style="margin:0 0 4px;">
          <a href="${escapeAttr(opts.confirmUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:10px;">
            Confirm my alerts
          </a>
        </p>
        <p class="ch-muted" style="font-size:13px;line-height:1.6;color:#94a3b8;margin:16px 0 0;">
          Can&rsquo;t find our emails later? Drag this one to your Primary tab or add us to your
          contacts so your alerts always arrive.
        </p>
        <p class="ch-muted" style="font-size:13px;line-height:1.6;color:#94a3b8;margin:8px 0 0;">
          Didn&rsquo;t request this? No action needed — you won&rsquo;t hear from us again.
        </p>
      </div>
      <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#a89f8e;margin:20px 4px 0;">
        <a href="${escapeAttr(manageUrl)}" style="color:#a89f8e;">Manage alerts</a> &middot;
        <a href="${escapeAttr(opts.unsubscribeUrl)}" style="color:#a89f8e;">Unsubscribe</a>.
      </p>
    </div>
  </body>
</html>`

  const previewLines = !opts.preview
    ? ''
    : samples.length > 0
      ? `Here's what you'd be watching:\n${samples
          .map((s) => {
            const price = s.price != null ? formatUsd(s.price) : ''
            return `- ${s.title}${price ? ` — ${price}` : ''}\n  ${s.url}`
          })
          .join('\n')}\n\n`
      : `None match right now — you'll be first to know when one does.\n\n`

  const text = `ClubHanger

Almost there — confirm your alerts${forThingText}.

${previewLines}Confirm your email: ${opts.confirmUrl}

Can't find our emails later? Drag this one to your Primary tab or add us to your contacts
so your alerts always arrive.

Didn't request this? No action needed — you won't hear from us again.
Manage alerts: ${manageUrl}
Unsubscribe: ${opts.unsubscribeUrl}`

  return { subject, html, text }
}

/**
 * Build the "here's your alerts manage link" email — sent on request from the
 * signed-out `/alerts/manage` page for a subscriber who lost their original
 * digest/confirm email and has no account to sign back in with. Deliberately
 * carries no context/subject-line personalization (the request is looked up
 * only by email, so we don't know which alert prompted it) and never implies
 * whether alerts exist — the caller only sends this when a real alert row was
 * found, so receiving the email itself is the (neutral, expected) signal.
 */
export function buildManageLinkEmail(opts: {
  manageUrl: string
}): { subject: string; html: string; text: string } {
  const subject = 'Your ClubHanger alerts manage link'

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:28px 24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:20px;font-weight:700;margin:0 0 12px;">Your alerts, one click away</h1>
        <p class="ch-text" style="font-size:15px;line-height:1.6;color:#334155;margin:0 0 22px;">
          You asked for a link to manage your ClubHanger alerts. Use it to view, pause, edit, or
          delete every alert tied to this email address — no account or password needed.
        </p>
        <p style="margin:0 0 4px;">
          <a href="${escapeAttr(opts.manageUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:10px;">
            Manage my alerts
          </a>
        </p>
        <p class="ch-muted" style="font-size:13px;line-height:1.6;color:#94a3b8;margin:20px 0 0;">
          Didn&rsquo;t request this? No action needed — this link only works for viewing alerts, it
          doesn&rsquo;t change anything on its own.
        </p>
      </div>
    </div>
  </body>
</html>`

  const text = `ClubHanger

Your alerts, one click away.

You asked for a link to manage your ClubHanger alerts. Use it to view, pause, edit, or
delete every alert tied to this email address — no account or password needed.

Manage my alerts: ${opts.manageUrl}

Didn't request this? No action needed — this link only works for viewing alerts, it doesn't
change anything on its own.`

  return { subject, html, text }
}

/**
 * Build the "confirm your new alerts email" email — sent to the NEW address when a
 * subscriber asks to move their alerts (double-opt-in, mirrors the original signup
 * confirm: nothing changes until this link is clicked, so a mistyped/malicious target
 * address can't silently steal someone's alerts). `manageUrl` is optional — omitted
 * when the request couldn't resolve any row's `unsubscribe_token` to link to.
 */
export function buildAlertEmailChangeConfirmEmail(opts: {
  oldEmail: string
  confirmUrl: string
  manageUrl?: string
}): { subject: string; html: string; text: string } {
  const subject = 'Confirm your new ClubHanger alerts email'

  const manageHtml = opts.manageUrl
    ? `<p style="font-size:12px;line-height:1.6;color:#a89f8e;margin:20px 4px 0;">
        <a href="${escapeAttr(opts.manageUrl)}" style="color:#a89f8e;">Manage alerts</a>
      </p>`
    : ''

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:28px 24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:20px;font-weight:700;margin:0 0 12px;">Confirm your new alerts email</h1>
        <p class="ch-text" style="font-size:15px;line-height:1.6;color:#334155;margin:0 0 22px;">
          Someone asked to move ClubHanger alerts from <strong>${escapeHtml(opts.oldEmail)}</strong> to this
          address. Click below to confirm — until you do, alerts keep going to the old address, and
          nothing changes here.
        </p>
        <p style="margin:0 0 4px;">
          <a href="${escapeAttr(opts.confirmUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:10px;">
            Confirm this email
          </a>
        </p>
        <p class="ch-muted" style="font-size:13px;line-height:1.6;color:#94a3b8;margin:20px 0 0;">
          Didn&rsquo;t request this? No action needed — ignore this email and nothing will change.
        </p>
      </div>
      ${manageHtml}
    </div>
  </body>
</html>`

  const text = `ClubHanger

Confirm your new alerts email.

Someone asked to move ClubHanger alerts from ${opts.oldEmail} to this address. Click below to
confirm — until you do, alerts keep going to the old address, and nothing changes here.

Confirm this email: ${opts.confirmUrl}

Didn't request this? No action needed — ignore this email and nothing will change.
${opts.manageUrl ? `\nManage alerts: ${opts.manageUrl}` : ''}`

  return { subject, html, text }
}

/**
 * Build the "you have a new message" notification email for on-site messaging.
 * `threadUrl` is the full absolute URL to the thread (e.g. https://clubhanger.com/messages/{id}).
 * Returns subject + html + text ready for `sendEmail`.
 */
export function buildNewMessageEmail(opts: {
  threadUrl: string
  /** What the conversation is about, e.g. "2011 Pipistrel Virus SW100". */
  listingTitle?: string | null
  /** The sender's display name, when they have one. */
  senderName?: string | null
  /** Set only when a mail-client Reply will reach the sender (see `replyTo`). */
  senderEmail?: string | null
  /** The unread messages, oldest first. Omit for the bare "you have a message". */
  messages?: string[]
  /** A follow-up for a message that has sat unanswered, not a first notice. */
  reminder?: boolean
}): { subject: string; html: string; text: string } {
  const who = opts.senderName?.trim() || 'A ClubHanger member'
  const about = opts.listingTitle?.trim() || ''
  const msgs = (opts.messages ?? []).map((m) => m.trim()).filter(Boolean)
  const subject = opts.reminder
    ? about ? `Still waiting on a reply: ${about}` : 'A message is still waiting for your reply'
    : about ? `New message about ${about}` : 'New message on ClubHanger'
  const heading = opts.reminder ? 'This message is still waiting for a reply' : 'You have a new message'
  const lead = about
    ? `${who} wrote to you about ${about}.`
    : `${who} sent you a message on ClubHanger.`
  const replyHint = opts.senderEmail
    ? `Reply to this email to answer ${who === 'A ClubHanger member' ? 'them' : who} directly at ${opts.senderEmail}, or reply on ClubHanger.`
    : 'Reply on ClubHanger to answer.'
  const already = opts.reminder ? ' Already answered by email or phone? Then there is nothing to do.' : ''

  const bubbles = msgs
    .map(
      (m) =>
        `<div class="ch-card ch-heading" style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px 16px;font-size:15px;line-height:1.6;color:#0f172a;white-space:pre-wrap;margin:0 0 10px;">${escapeHtml(m)}</div>`
    )
    .join('')

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <h1 class="ch-heading" style="font-size:20px;font-weight:700;margin:0 0 12px;">${escapeHtml(heading)}</h1>
      <p class="ch-text" style="font-size:15px;line-height:1.6;color:#334155;margin:0 0 16px;">
        ${escapeHtml(lead)}
      </p>
      ${bubbles}
      <p style="margin:14px 0 20px;">
        <a href="${escapeAttr(opts.threadUrl)}"
           style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:10px;">
          ${msgs.length ? 'Reply on ClubHanger' : 'Read message'}
        </a>
      </p>
      <p class="ch-muted" style="font-size:13px;line-height:1.6;color:#64748b;margin:0;">
        ${escapeHtml(replyHint + already)}
      </p>
    </div>
  </body>
</html>`

  const text = `${heading}

${lead}
${msgs.length ? '\n' + msgs.map((m) => `> ${m.replace(/\n/g, '\n> ')}`).join('\n\n') + '\n' : ''}
Reply on ClubHanger: ${opts.threadUrl}

${replyHint}${already}`

  return { subject, html, text }
}

/**
 * A late first notice for a message whose email the alert pause held back
 * (Aug 27 to Dec 29 2026). Sent by hand from /admin/messages, once per thread.
 */
export function buildMissedMessageEmail(opts: {
  threadUrl: string
  listingsUrl: string
  listingTitle: string
  ownerName?: string | null
  /** When the message was written, already formatted: "November 22". */
  sentOn: string
  /** The unanswered messages, oldest first. */
  messages: string[]
  /** Set only when a mail-client Reply will reach the pilot (see `replyTo`). */
  senderEmail?: string | null
}): { subject: string; html: string; text: string } {
  const first = opts.ownerName?.trim().split(/\s+/)[0]
  const hello = first ? `Hi ${first},` : 'Hi,'
  const msgs = opts.messages.map((m) => m.trim()).filter(Boolean)
  const subject = `A pilot wrote to you about ${opts.listingTitle}`
  const lead = `On ${opts.sentOn}, a pilot wrote to you on ClubHanger about your listing "${opts.listingTitle}". A bug on our site kept the email notification from reaching you. We're sorry about that, and it's now fixed.`
  const intro = msgs.length === 1 ? 'Their message:' : 'Their messages:'
  const replyHint = opts.senderEmail
    ? `You can reply to this email to answer them directly at ${opts.senderEmail}, or reply on ClubHanger.`
    : 'You can reply to them on ClubHanger.'
  const closeHint = 'No longer available? You can close the listing under My Listings:'
  const p = 'font-size:15px;line-height:1.6;color:#334155;margin:0 0 16px;'

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-text" style="${p}">${escapeHtml(hello)}</p>
      <p class="ch-text" style="${p}">${escapeHtml(lead)}</p>
      <p class="ch-text" style="${p}">${intro}</p>
      ${msgs
        .map(
          (m) =>
            `<div class="ch-card ch-heading" style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:14px 16px;font-size:15px;line-height:1.6;color:#0f172a;white-space:pre-wrap;margin:0 0 10px;">${escapeHtml(m)}</div>`
        )
        .join('')}
      <p class="ch-text" style="${p}margin-top:16px;">${escapeHtml(replyHint)}</p>
      <p style="margin:0 0 20px;">
        <a href="${escapeAttr(opts.threadUrl)}"
           style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:10px;">
          Reply on ClubHanger
        </a>
      </p>
      <p class="ch-text" style="${p}">${closeHint} <a class="ch-brand" href="${escapeAttr(opts.listingsUrl)}" style="color:#0284c7;">${escapeHtml(opts.listingsUrl)}</a></p>
      <p class="ch-text" style="${p}margin-bottom:0;">The ClubHanger team</p>
    </div>
  </body>
</html>`

  const text = `${hello}

${lead}

${intro}

${msgs.map((m) => `> ${m.replace(/\n/g, '\n> ')}`).join('\n\n')}

${replyHint}
${opts.threadUrl}

${closeHint} ${opts.listingsUrl}

The ClubHanger team`

  return { subject, html, text }
}

/**
 * Build the operator alert for a new inquiry on a seed/concierge listing. Unlike
 * the generic new-message email, this carries full context (persona, listing,
 * inquirer email, message body) so the operator can act straight from their inbox
 * without logging in as the concierge — though `threadUrl` lets them reply in-thread.
 */
export function buildSeedInquiryEmail(opts: {
  personaName: string
  listingTitle: string
  listingUrl: string
  threadUrl: string
  inquirerEmail: string | null
  body: string
}): { subject: string; html: string; text: string } {
  const persona = opts.personaName || 'a seed listing'
  const subject = `New inquiry on "${opts.listingTitle}" (${persona})`
  const from = opts.inquirerEmail || 'a signed-in member'

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:560px;margin:0 auto;padding:32px 20px;">
      <h1 class="ch-heading" style="font-size:20px;font-weight:700;margin:0 0 4px;">New listing inquiry</h1>
      <p class="ch-muted" style="font-size:14px;color:#64748b;margin:0 0 20px;">Sent to the <strong>${escapeHtml(persona)}</strong> persona &middot; routed to you as concierge.</p>
      <table style="width:100%;font-size:14px;color:#334155;border-collapse:collapse;margin:0 0 20px;">
        <tr><td style="padding:6px 0;color:#94a3b8;width:96px;">Listing</td><td style="padding:6px 0;"><a href="${escapeAttr(opts.listingUrl)}" style="color:#0284c7;">${escapeHtml(opts.listingTitle)}</a></td></tr>
        <tr><td style="padding:6px 0;color:#94a3b8;">From</td><td class="ch-text" style="padding:6px 0;">${escapeHtml(from)}</td></tr>
      </table>
      <div class="ch-card ch-heading" style="background:#fff;border:1px solid #e2e8f0;border-radius:12px;padding:16px 18px;font-size:15px;line-height:1.6;color:#0f172a;white-space:pre-wrap;margin:0 0 22px;">${escapeHtml(opts.body)}</div>
      <p style="margin:0 0 8px;">
        <a href="${escapeAttr(opts.threadUrl)}"
           style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:11px 20px;border-radius:10px;">
          Reply in-thread
        </a>
      </p>
      <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#94a3b8;margin:14px 0 0;">
        Log in as the concierge account to reply here, or just email ${escapeHtml(from)} directly.
      </p>
    </div>
  </body>
</html>`

  const text = `New inquiry on "${opts.listingTitle}" (persona: ${persona})

From: ${from}
Listing: ${opts.listingUrl}

${opts.body}

Reply in-thread: ${opts.threadUrl}`

  return { subject, html, text }
}

/**
 * Build the price-drop notification email for one specific matching listing —
 * distinct from `buildAlertDigestEmail`'s aggregate weekly count, this fires
 * with enough detail (photo, old-vs-new price) to be useful standalone,
 * matching GOAL.md's "best listing alert email in aviation" bar. `photoUrl`
 * is optional — the layout degrades gracefully (no broken `<img>`) when a
 * listing has no usable photo. `periodLabel` (default "this week") names how
 * recently the drop happened — the send path is a daily/weekly cron, never
 * real-time, so the copy must never claim "just dropped" (GOAL.md honesty
 * rule); pass "yesterday" for a daily-frequency alert.
 */
export function buildPriceDropEmail(opts: {
  title: string
  photoUrl: string | null
  previousPrice: number
  askingPrice: number
  listingUrl: string
  manageUrl: string
  unsubscribeUrl: string
  /** Token-scoped "get fewer emails" link — present for daily- or weekly-
   *  frequency alerts (a monthly alert has no lower cadence to offer).
   *  Renders as a third footer link alongside Manage/Unsubscribe. */
  frequencyUrl?: string
  /** Which cadence `frequencyUrl` switches TO — default `'weekly'` (the
   *  daily→weekly link, byte-exact with every send before this option
   *  existed). Pass `'monthly'` for the weekly→monthly link so the text-part
   *  label names the real target instead of always saying "weekly". */
  frequencyTarget?: 'daily' | 'weekly' | 'monthly'
  /** Token-scoped "snooze 30 days" link (see `/api/alerts/snooze`) — ladder
   *  parity with `frequencyUrl`, offering a real pause with an end date
   *  instead of only a lighter cadence. Renders as a fourth quiet footer
   *  link alongside Manage/Unsubscribe/Get-fewer-emails. Same convention as
   *  `buildAlertDigestEmail`'s `snoozeUrl`. Omitted under the same no-token
   *  graceful-degrade. */
  snoozeUrl?: string
  periodLabel?: string
  /** Names what kind of drop this is — default "price drop" (aircraft); pass
   *  "buy-in drop" for a partnership whose "price" is a buy-in share, not an
   *  asking price. Same convention as `buildAlertDigestEmail`'s `dropNoun`. */
  dropNoun?: string
  /** Formatted share label (e.g. "1/4 Share") — partnership drops only, shown
   *  under the title same as `AlertDigestSample.shareType` on digest cards. */
  shareType?: string | null
  /** Honest one-line market-context sentence for the alert's family — "14
   *  Cessna 172s listed right now, median asking $89k" (see
   *  `getMarketPulseLine`/`getPartnershipMarketPulseLine`). Same convention as
   *  `buildAlertDigestEmail`'s `marketPulse`: omitted whenever the caller
   *  couldn't compute a trustworthy one — never a fabricated number. */
  marketPulse?: string
}): { subject: string; html: string; text: string } {
  const pct = Math.round(((opts.previousPrice - opts.askingPrice) / opts.previousPrice) * 100)
  const oldPrice = formatUsd(opts.previousPrice)
  const newPrice = formatUsd(opts.askingPrice)
  const dropNoun = opts.dropNoun ?? 'price drop'
  const subject = `${pct}% ${dropNoun} — ${opts.title} now ${newPrice}`
  const listingUrl = withUtm(opts.listingUrl, 'price_drop')
  const manageUrl = withUtm(opts.manageUrl, 'price_drop')

  const photo = opts.photoUrl
    ? `<img src="${escapeAttr(opts.photoUrl)}" alt="${escapeAttr(opts.title)}" width="472" style="display:block;width:100%;max-width:472px;height:auto;border-radius:12px;margin:0 0 18px;" />`
    : ''
  const marketPulseHtml = opts.marketPulse
    ? `<p style="margin:0 0 16px;font-size:12px;color:#0369a1;background:#f0f9ff;border:1px solid #bae6fd;border-radius:8px;padding:8px 12px;">${escapeHtml(opts.marketPulse)}</p>`
    : ''
  const preheaderText = `${pct}% ${dropNoun} — ${opts.title} now ${newPrice} (was ${oldPrice}).`

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    ${preheaderHtml(preheaderText)}
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        ${photo}
        <h1 class="ch-heading" style="font-size:19px;font-weight:700;margin:0 0 10px;">${escapeHtml(opts.title)}</h1>
        ${opts.shareType ? `<p class="ch-muted" style="margin:0 0 8px;font-size:13px;color:#64748b;">${escapeHtml(opts.shareType)}</p>` : ''}
        <p style="margin:0 0 14px;">
          <span style="display:inline-block;background:#ecfdf5;color:#047857;border:1px solid #a7f3d0;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:700;">
            ${pct}% ${dropNoun}
          </span>
        </p>
        <p style="margin:0 0 22px;">
          <span style="color:#94a3b8;text-decoration:line-through;font-size:15px;margin-right:8px;">${oldPrice}</span>
          <span style="color:#0f172a;font-weight:700;font-size:22px;">${newPrice}</span>
        </p>
        ${marketPulseHtml}
        <p style="margin:0;">
          <a href="${escapeAttr(listingUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:10px;">
            View listing
          </a>
        </p>
      </div>
      <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#a89f8e;margin:20px 4px 0;">
        You&rsquo;re receiving this because you have an alert set up on ClubHanger.
        <a href="${escapeAttr(manageUrl)}" style="color:#a89f8e;">Manage alerts</a>
        &middot;
        <a href="${escapeAttr(opts.unsubscribeUrl)}" style="color:#a89f8e;">Unsubscribe</a>${opts.frequencyUrl ? ` &middot; <a href="${escapeAttr(opts.frequencyUrl)}" style="color:#a89f8e;">Get fewer emails</a>` : ''}${opts.snoozeUrl ? ` &middot; <a href="${escapeAttr(opts.snoozeUrl)}" style="color:#a89f8e;">Snooze 30 days</a>` : ''}.
      </p>
    </div>
  </body>
</html>`

  const periodLabel = opts.periodLabel ?? 'this week'
  const titleLine = opts.shareType ? `${opts.title} (${opts.shareType})` : opts.title
  const marketPulseText = opts.marketPulse ? `\n${opts.marketPulse}\n` : ''
  const text = `${titleLine} dropped ${pct}% ${periodLabel} — now ${newPrice} (was ${oldPrice})
${marketPulseText}
View listing: ${listingUrl}

Manage alerts: ${manageUrl}
Unsubscribe: ${opts.unsubscribeUrl}${opts.frequencyUrl ? `\nGet fewer emails (switch to ${opts.frequencyTarget ?? 'weekly'}): ${opts.frequencyUrl}` : ''}${opts.snoozeUrl ? `\nSnooze 30 days: ${opts.snoozeUrl}` : ''}`

  return { subject, html, text }
}

/**
 * "The listing you were watching for a price drop is no longer available."
 * Sent exactly once by the alert-digest cron when a `listingId`-scoped watch
 * alert's target row goes missing or leaves `status: 'active'` (sold,
 * removed, etc.) — GOAL.md's honesty gate: say so once rather than the alert
 * silently never firing again with no explanation. The cron pauses the alert
 * right after this sends, so it's genuinely a one-time notice.
 */
export function buildListingUnavailableEmail(opts: {
  title: string
  browseUrl: string
  manageUrl: string
  unsubscribeUrl: string
  /** Defaults to 'aircraft' so the original aircraft watch-alert copy (`sold
   *  or taken off the market` / `Browse similar aircraft`) is byte-for-byte
   *  unchanged. Partnerships use `'closed'` status, not `'sold'`, and their
   *  "price" is a buy-in share — `'partnership'` swaps in copy that matches. */
  noun?: 'aircraft' | 'partnership'
  /** Optional one-click "email me when similar ones list" upgrade — the dead
   *  watch converts into a genuine family alert on the same double-opted-in
   *  address (see `getDigestCrossSell`/`getWatchCrossSell`, honesty-gated on
   *  a real live match count). Same shape + rendering as `buildAlertDigestEmail`'s
   *  `crossSell` opt. Omitted whenever no honest suggestion applies. */
  crossSell?: { label: string; acceptUrl: string }
}): { subject: string; html: string; text: string } {
  const subject = `${opts.title} is no longer available`
  const isPartnership = opts.noun === 'partnership'
  const statusLine = isPartnership
    ? "It&rsquo;s been filled or taken down, so we&rsquo;ve stopped watching it for a buy-in drop &mdash; this is the last email you&rsquo;ll get about this listing."
    : "It&rsquo;s been sold or taken off the market, so we&rsquo;ve stopped watching it for a price drop &mdash; this is the last email you&rsquo;ll get about this listing."
  const statusLineText = isPartnership
    ? "It's been filled or taken down, so we've stopped watching it for a buy-in drop — this is the last email you'll get about this listing."
    : "It's been sold or taken off the market, so we've stopped watching it for a price drop — this is the last email you'll get about this listing."
  const browseLabel = isPartnership ? 'Browse similar partnerships' : 'Browse similar aircraft'
  const crossSellHtml = opts.crossSell
    ? `<div style="margin:16px 0 0;background:#f0f9ff;border:1px solid #bae6fd;border-radius:12px;padding:16px 18px;">
        <p style="margin:0 0 12px;font-size:13px;font-weight:600;color:#0f172a;">${escapeHtml(opts.crossSell.label)}</p>
        <a href="${escapeAttr(opts.crossSell.acceptUrl)}"
           style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:13px;padding:9px 16px;border-radius:8px;">
          Yes, alert me too &rarr;
        </a>
      </div>`
    : ''
  const crossSellText = opts.crossSell ? `\n${opts.crossSell.label}\n${opts.crossSell.acceptUrl}\n` : ''

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:19px;font-weight:700;margin:0 0 10px;">${escapeHtml(opts.title)} is no longer available</h1>
        <p class="ch-text" style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#475569;">
          ${statusLine}
        </p>
        <p style="margin:0;">
          <a href="${escapeAttr(opts.browseUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:10px;">
            ${browseLabel}
          </a>
        </p>
        ${crossSellHtml}
      </div>
      <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#a89f8e;margin:20px 4px 0;">
        You&rsquo;re receiving this because you had a watch alert set up on ClubHanger.
        <a href="${escapeAttr(opts.manageUrl)}" style="color:#a89f8e;">Manage alerts</a>
        &middot;
        <a href="${escapeAttr(opts.unsubscribeUrl)}" style="color:#a89f8e;">Unsubscribe</a>.
      </p>
    </div>
  </body>
</html>`

  const text = `${opts.title} is no longer available

${statusLineText}

${browseLabel}: ${opts.browseUrl}
${crossSellText}
Manage alerts: ${opts.manageUrl}
Unsubscribe: ${opts.unsubscribeUrl}`

  return { subject, html, text }
}

/**
 * "Good news — the listing you were watching is back on the market." Sent
 * exactly once by the alert-digest cron when a `listingId`-scoped watch alert
 * it previously auto-paused (via `buildListingUnavailableEmail` above) is
 * found `status: 'active'` again — a sale falling through, or the owner
 * relisting. The cron resumes the watch right after this sends, so the
 * subscriber who proved they wanted exactly this listing keeps hearing about
 * it, instead of a one-time "sorry, gone" notice being the permanent end of
 * that relationship.
 */
export function buildListingBackOnMarketEmail(opts: {
  title: string
  listingUrl: string
  manageUrl: string
  unsubscribeUrl: string
  /** Same aircraft/partnership copy split as `buildListingUnavailableEmail`. */
  noun?: 'aircraft' | 'partnership'
}): { subject: string; html: string; text: string } {
  const subject = `${opts.title} is back on the market`
  const isPartnership = opts.noun === 'partnership'
  const statusLine = isPartnership
    ? "It&rsquo;s available again &mdash; we&rsquo;ve resumed watching it for you, so you&rsquo;ll hear about any buy-in drop."
    : "It&rsquo;s available again &mdash; we&rsquo;ve resumed watching it for you, so you&rsquo;ll hear about any price drop."
  const statusLineText = isPartnership
    ? "It's available again — we've resumed watching it for you, so you'll hear about any buy-in drop."
    : "It's available again — we've resumed watching it for you, so you'll hear about any price drop."

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <p style="margin:0 0 14px;">
          <span style="display:inline-block;background:#ecfdf5;color:#047857;border:1px solid #a7f3d0;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:700;">
            Back on the market
          </span>
        </p>
        <h1 class="ch-heading" style="font-size:19px;font-weight:700;margin:0 0 10px;">${escapeHtml(opts.title)}</h1>
        <p class="ch-text" style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#475569;">
          ${statusLine}
        </p>
        <p style="margin:0;">
          <a href="${escapeAttr(opts.listingUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:10px;">
            View listing
          </a>
        </p>
      </div>
      <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#a89f8e;margin:20px 4px 0;">
        You&rsquo;re receiving this because you had a watch alert set up on ClubHanger.
        <a href="${escapeAttr(opts.manageUrl)}" style="color:#a89f8e;">Manage alerts</a>
        &middot;
        <a href="${escapeAttr(opts.unsubscribeUrl)}" style="color:#a89f8e;">Unsubscribe</a>.
      </p>
    </div>
  </body>
</html>`

  const text = `${opts.title} is back on the market

${statusLineText}

View listing: ${opts.listingUrl}

Manage alerts: ${opts.manageUrl}
Unsubscribe: ${opts.unsubscribeUrl}`

  return { subject, html, text }
}

/**
 * One-time "hasn't matched anything yet, widen it?" email for a confirmed
 * alert that's never matched a single listing since it was created. Caller
 * (the alert-digest cron) has already re-verified BOTH the current 0-match
 * state and the widened candidate's real >0 match count — this builder never
 * re-derives or guesses either number, it only renders what it's given.
 */
export function buildWidenSuggestionEmail(opts: {
  context: string | null
  /** e.g. "Show all Cessna listings" / "Search every state" — from `computeWidenCandidate`. */
  widenDescription: string
  widenCount: number
  widenNoun: 'listing' | 'pilot'
  manageUrl: string
  unsubscribeUrl: string
  /** Up to a few real matches from the widened search — same
   *  `getAlertDigestPreview(widenedPath)` query the caller already ran to
   *  verify `widenCount`, so a card here can never be padding beyond what
   *  that count already claims. Omit/empty renders the count-only copy. */
  samples?: AlertDigestSample[]
}): { subject: string; html: string; text: string } {
  const label = `Your ${alertNoun(opts.context)}`
  const subject = `${label} hasn't matched anything yet — widen it?`
  const manageUrl = withUtm(opts.manageUrl, 'widen')
  const countLabel = `${opts.widenCount} ${opts.widenNoun}${opts.widenCount === 1 ? '' : 's'}`
  const samples = (opts.samples ?? []).map((s) => ({ ...s, url: withUtm(s.url, 'widen') }))

  const samplesHtml =
    samples.length > 0
      ? `<div style="margin:0 0 22px;">${samples.map((s) => sampleCardHtml(s)).join('')}</div>`
      : ''

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    ${preheaderHtml(`${label} hasn't matched anything yet. ${opts.widenDescription} — ${countLabel} match right now.`)}
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:19px;font-weight:700;margin:0 0 10px;">${escapeHtml(label)} hasn&rsquo;t matched anything yet</h1>
        <p class="ch-text" style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#475569;">
          It&rsquo;s been a few weeks with nothing to show &mdash; want to widen it? <strong>${escapeHtml(opts.widenDescription)}</strong> would match <strong>${countLabel}</strong> right now.
        </p>
        ${samplesHtml}
        <p style="margin:0;">
          <a href="${escapeAttr(manageUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:10px;">
            Widen this alert
          </a>
        </p>
      </div>
      <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#a89f8e;margin:20px 4px 0;">
        You&rsquo;re receiving this because you have an alert on ClubHanger that hasn&rsquo;t sent anything yet.
        <a href="${escapeAttr(opts.unsubscribeUrl)}" style="color:#a89f8e;">Unsubscribe</a>.
      </p>
    </div>
  </body>
</html>`

  const samplesText =
    samples.length > 0
      ? `${samples
          .map((s) => {
            const price = s.price != null ? formatUsd(s.price) : ''
            return `- ${s.title}${price ? ` — ${price}` : ''}\n  ${s.url}`
          })
          .join('\n')}\n\n`
      : ''

  const text = `${label} hasn't matched anything yet

It's been a few weeks with nothing to show — want to widen it? ${opts.widenDescription} would match ${countLabel} right now.

${samplesText}Widen this alert: ${manageUrl}

Unsubscribe: ${opts.unsubscribeUrl}`

  return { subject, html, text }
}

/**
 * One-time "still want these?" re-permission email — sent (at most once per
 * alert, gated by `repermission_sent_at`) to a long-confirmed, well-sent
 * address that has never opened or clicked a single ClubHanger email (see
 * `getDormantSubscribers`). Deliberately does NOT invent a new no-op "keep"
 * endpoint — the existing `/alerts/manage` page already offers the cadence
 * ladder, snooze, and unsubscribe, so the one CTA here just points there;
 * clicking anything in this email (kept or not) is itself the engagement
 * signal that naturally resets future dormancy checks once Resend
 * click-tracking is live.
 */
export function buildRepermissionEmail(opts: {
  context: string | null
  manageUrl: string
  unsubscribeUrl: string
}): { subject: string; html: string; text: string } {
  const label = alertTopic(opts.context)
  const question = label ? `Still want alerts for ${label}?` : 'Still want your ClubHanger alerts?'
  const subject = question
  const manageUrl = withUtm(opts.manageUrl, 'repermission')

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    ${preheaderHtml(`It's been a while since we've heard from you${label ? ` on ${label}` : ''} — still want these emails?`)}
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:19px;font-weight:700;margin:0 0 10px;">${escapeHtml(question)}</h1>
        <p class="ch-text" style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#475569;">
          You've been getting these for a while and we haven't seen you open one. Totally fine either way &mdash; just want to make sure your inbox is working for you, not against you.
        </p>
        <p style="margin:0 0 14px;">
          <a href="${escapeAttr(manageUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:10px;">
            Yes, keep sending &rarr;
          </a>
        </p>
        <p class="ch-text" style="margin:0;font-size:13px;line-height:1.6;color:#64748b;">
          Or <a href="${escapeAttr(manageUrl)}" style="color:#0284c7;">get fewer</a> (switch to weekly/monthly) instead of none.
        </p>
      </div>
      <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#a89f8e;margin:20px 4px 0;">
        You&rsquo;re receiving this one-time check-in because you have a long-standing alert on ClubHanger.
        <a href="${escapeAttr(opts.unsubscribeUrl)}" style="color:#a89f8e;">Unsubscribe</a>.
      </p>
    </div>
  </body>
</html>`

  const text = `${question}

You've been getting these for a while and we haven't seen you open one. Totally fine either way — just want to make sure your inbox is working for you, not against you.

Keep sending / manage cadence: ${manageUrl}

Unsubscribe: ${opts.unsubscribeUrl}`

  return { subject, html, text }
}

/**
 * One-time "you're confirmed, nothing matches yet" welcome email — sent
 * instead of silence when a subscriber double-opt-in confirms an alert that
 * currently has zero live matches (the confirm route used to just return
 * without sending anything in that case, the one lifecycle path that ended
 * in dead air). Never fabricates a match; `widen` — when passed — is a
 * single honest one-step-looser candidate the caller has already
 * re-verified against a real live count (see `getEmptyStateWidenSuggestion`),
 * same rule `buildWidenSuggestionEmail`'s later "hasn't matched in weeks"
 * nudge uses. Omitted entirely when there's no honest widen candidate.
 */
export function buildAlertZeroMatchWelcomeEmail(opts: {
  context: string | null
  frequency: AlertFrequency
  manageUrl: string
  unsubscribeUrl: string
  widen?: { description: string; count: number; noun: 'listing' | 'pilot'; url: string } | null
}): { subject: string; html: string; text: string } {
  const noun = `your ${alertNoun(opts.context)}`
  const subject = `Your ${alertNoun(opts.context)} is confirmed — we're watching`
  const manageUrl = withUtm(opts.manageUrl, 'confirm')

  const widenHtml = opts.widen
    ? `<div style="background:#f8f7f4;border:1px solid #ece6dc;border-radius:10px;padding:14px 16px;margin:0 0 22px;">
          <p style="margin:0;font-size:13px;line-height:1.6;color:#475569;">
            In the meantime: <strong>${escapeHtml(opts.widen.description)}</strong> would show <strong>${opts.widen.count} ${opts.widen.noun}${opts.widen.count === 1 ? '' : 's'}</strong> right now.
            <a href="${escapeAttr(withUtm(opts.widen.url, 'widen'))}" style="color:#0284c7;">Widen this alert &rarr;</a>
          </p>
        </div>`
    : ''
  const widenText = opts.widen
    ? `\nIn the meantime: ${opts.widen.description} would show ${opts.widen.count} ${opts.widen.noun}${opts.widen.count === 1 ? '' : 's'} right now — ${withUtm(opts.widen.url, 'widen')}\n`
    : ''

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    ${preheaderHtml(`You're confirmed. Nothing matches ${noun} right now — we're watching and will email you when something does.`)}
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:19px;font-weight:700;margin:0 0 10px;">You&rsquo;re confirmed &mdash; we&rsquo;re watching</h1>
        <p class="ch-text" style="margin:0 0 22px;font-size:14px;line-height:1.6;color:#475569;">
          Nothing matches <strong>${escapeHtml(noun)}</strong> right now, so there&rsquo;s no digest to send just yet. We&rsquo;ll email you when something does &mdash; checks run ${opts.frequency === 'instant' ? 'daily' : opts.frequency}.
        </p>
        ${widenHtml}
        <p style="margin:0;">
          <a href="${escapeAttr(manageUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:10px;">
            Manage your alerts
          </a>
        </p>
      </div>
      <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#a89f8e;margin:20px 4px 0;">
        You&rsquo;re receiving this because you just confirmed an alert on ClubHanger.
        <a href="${escapeAttr(opts.unsubscribeUrl)}" style="color:#a89f8e;">Unsubscribe</a>.
      </p>
    </div>
  </body>
</html>`

  const text = `You're confirmed — we're watching

Nothing matches ${noun} right now, so there's no digest to send just yet. We'll email you when something does — checks run ${opts.frequency === 'instant' ? 'daily' : opts.frequency}.
${widenText}
Manage your alerts: ${manageUrl}

Unsubscribe: ${opts.unsubscribeUrl}`

  return { subject, html, text }
}

function formatUsd(n: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(n)
}

/** Compact price label: "$118k" or "$1.3M" — a standalone copy of
 *  `formatPriceK` (src/lib/utils.ts) kept local so this file stays
 *  import-free (a deliberate existing convention — see the top of the
 *  file — so its plain-text-email builders stay trivially unit-testable
 *  without pulling in React/Tailwind-adjacent deps transitively). */
function formatPriceK(dollars: number): string {
  if (dollars >= 1_000_000) {
    const m = Math.round(dollars / 100_000) / 10
    return `$${m}M`
  }
  const k = Math.round(dollars / 1_000)
  return `$${k}k`
}

/**
 * Plain-text rendering of a `CompResult` (the on-site "vs market" comp,
 * `src/lib/aircraftComps.ts`) for the digest email — same honesty floors and
 * copy as the on-site `CompPill` ("~N% below avg · $Xk median · N comps"),
 * just without the badge markup. Pure; caller is responsible for the same
 * `compVsMarket` null check the on-site pill already requires (no comp →
 * no line, never a fabricated claim).
 */
export function compLabel(comp: CompResult): string {
  const medianK = formatPriceK(comp.median)
  const suffix = ` · ${medianK} median · ${comp.count} comps`
  if (comp.kind === 'near') return `Near avg${suffix}`
  return `~${comp.pct}% ${comp.kind} avg${suffix}`
}

/**
 * The saved search in words that read as a noun. Partnership searches with no
 * make were stored as a bare location ("in South Carolina") or in the singular
 * ("partnership near CO"), which produced subjects like "in South Carolina is
 * confirmed". Existing rows keep those strings, so they're repaired here.
 */
export function alertTopic(context: string | null | undefined): string {
  const t = (context || '').trim()
  if (/^(in|near)\s/i.test(t)) return `partnerships ${t}`
  return t.replace(/^(aircraft )?partnership(?=\s+(in|near)\s|$)/i, (_m, a) => `${a ?? ''}partnerships`)
}

/** True when a topic carries its own clause ("Cessna 182 in Texas"), so it
 *  can't sit in front of a noun ("your Cessna 182 in Texas alert"). */
function topicHasClause(topic: string): boolean {
  return /partnerships\b|\s(in|near|under|over|from|up to|matching|grade|with|good deals only)\s?|\u2013/i.test(topic)
}

/** "Cessna 172 alert" / "alert for Cessna 182 in Texas" / "alert". */
export function alertNoun(context: string | null | undefined): string {
  const topic = alertTopic(context)
  if (!topic) return 'alert'
  return topicHasClause(topic) ? `alert for ${topic}` : `${topic} alert`
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;')
}

/**
 * Hidden inbox-preview ("preheader") line — Gmail/Apple Mail/etc. show the
 * first visible-ish text after `<body>` as the list-view preview snippet;
 * without one they fall back to our boilerplate "ClubHanger" header. Renders
 * as a zero-height, `display:none` div right after `<body>` so it never shows
 * in the rendered email itself, padded with `&nbsp;&zwnj;` so inbox clients
 * (which often show 90-100+ chars) don't pull in the visible header text
 * after it. HTML-only — plain-text emails have no "preview line" concept, so
 * callers must NOT include this in their `text` return value.
 */
function preheaderHtml(text: string): string {
  const padding = '&nbsp;&zwnj;'.repeat(40)
  return `<div style="display:none;font-size:1px;line-height:1px;max-height:0;max-width:0;opacity:0;overflow:hidden;mso-hide:all;">${escapeHtml(text)}${padding}</div>`
}

/**
 * Shared dark-mode-safe email `<head>` — opts every builder into explicit
 * light+dark `color-scheme` support so Gmail/Apple Mail/Outlook.com dark-mode
 * inboxes render deliberately-chosen dark colors instead of auto-inverting
 * (and mangling) the light cream/white inline styles. Insert once inside
 * `<head>`; pair with the `ch-body`/`ch-card`/`ch-heading`/`ch-text`/
 * `ch-muted`/`ch-brand` classes on whichever elements a builder wants
 * remapped. `ch-card` changes only the box: a card with its own text (a quoted
 * message) also needs `ch-heading`, or it is dark text on a dark box. Anything left unclassed (CTA buttons, status badges) keeps its
 * explicit light-mode colors in both schemes because those already carry
 * their own fixed-contrast background + text pair that reads fine regardless
 * of the surrounding page (deliberate, not an oversight).
 */
function emailColorSchemeHead(): string {
  return `<meta name="color-scheme" content="light dark">
    <meta name="supported-color-schemes" content="light dark">
    <style>
      @media (prefers-color-scheme: dark) {
        .ch-body { background:#17140f !important; }
        .ch-card { background:#221d15 !important; border-color:#3a3327 !important; box-shadow:none !important; }
        .ch-heading { color:#f3ecdd !important; }
        .ch-text { color:#cbc3b3 !important; }
        .ch-muted, .ch-muted a { color:#8f8879 !important; }
        .ch-brand { color:#38bdf8 !important; }
      }
    </style>`
}

/**
 * Tag a site-page link with UTM params so a visit driven by an alert email is
 * attributable in analytics (PostHog auto-captures UTM params client-side, no
 * receiving-side change needed). Preserves any existing query params. Never
 * apply this to the `/api/alerts/*` confirm/unsubscribe/frequency redirect
 * links — those tokens must stay byte-exact for the route to resolve them.
 * Falls back to the raw URL if it isn't parseable as an absolute URL.
 */
function withUtm(url: string, campaign: 'confirm' | 'digest' | 'price_drop' | 'combined' | 'widen' | 'repermission' | 'match'): string {
  try {
    const u = new URL(url)
    u.searchParams.set('utm_source', 'alert_email')
    u.searchParams.set('utm_medium', 'email')
    u.searchParams.set('utm_campaign', campaign)
    return u.toString()
  } catch {
    return url
  }
}

/** One real matching listing shown as a preview card in the digest email.
 *  `previousPrice` set only for a price-drop sample (renders struck-through
 *  next to the current price); omitted/undefined for a new-listing sample. */
export type AlertDigestSample = {
  title: string
  photoUrl: string | null
  /** True when `photoUrl` is a per-make placeholder, not a real harvested
   *  photo — renders an honest "Not actual plane photo" caption, same
   *  convention as every listing card site-wide. */
  isPlaceholder: boolean
  /** Manufacturer as listed (e.g. "Cirrus") — lets `emailPhotoCache` pick the
   *  right per-make placeholder if it has to fall back after a failed rehost.
   *  Presentation never reads it; the title already carries the make. */
  make?: string | null
  year: number | null
  ttaf: number | null
  /** Engine time since major overhaul, hours — aircraft samples only.
   *  Self-suppressing like every other spec: null renders nothing. */
  smoh?: number | null
  /** Engine make + designation as listed, e.g. "Lycoming IO-360". */
  engineType?: string | null
  /** Only an explicit `false` renders "No damage reported" — a missing flag is
   *  never spun into a clean record (same honesty floor as the on-site cards
   *  and `src/lib/damageHistory.ts`). */
  damageHistory?: boolean | null
  /** Tail number, e.g. "N1234A". */
  registration?: string | null
  /** Honest stand-in shown only when there is no numeric `price` — the
   *  listing's own free-text price, or "Contact for price" / "Contact for
   *  buy-in". Left unset by samples with no price concept at all (seekers),
   *  which then render no price line, as before. */
  priceText?: string | null
  /** Formatted share label (e.g. "1/4 Share") — partnership samples only.
   *  Rendered in place of `ttaf` (aircraft-only) in the specs line. */
  shareType?: string | null
  /** Posted here by a real member, not a demo or an imported listing. Shows
   *  the "Posted by a member" tag. */
  memberPost?: boolean
  /** "Looking for" summary (e.g. "Cessna, Cirrus · 172, SR22") — seeker
   *  samples only. Takes priority over `shareType`/`ttaf` in the specs line;
   *  seekers have neither a share type nor a TTAF. */
  lookingFor?: string | null
  location: string | null
  price: number | null
  previousPrice?: number | null
  /** Honest market-context line ("~12% below avg · $52k median · 8 comps"),
   *  from `compLabel(compVsMarket(...))` — aircraft new-listing samples only.
   *  Omitted whenever the family has too few comps to publish a trustworthy
   *  claim (same honesty floor as the on-site "vs market" pill) — never a
   *  fabricated/guessed comparison. */
  compLabel?: string | null
  /** True only when the comp behind `compLabel` is `kind === 'below'` — the
   *  "good deal for a buyer" case the on-site `CompPill` highlights in
   *  emerald. Used purely to pick the pill color; never set without
   *  `compLabel` also set. */
  compBelowAvg?: boolean
  url: string
  /** Set only by the combined-digest cross-section dedupe pass
   *  (`dedupeDigestSectionSamples`) — this same listing also matched another
   *  of the subscriber's alerts in this send, so its card was shown once
   *  here rather than duplicated under that section too. Honesty note, not a
   *  new match signal. */
  alsoMatchesLabel?: string
  /** This sample's underlying row id (`aircraft_for_sale` / `partnerships` /
   *  `partnership_seekers`) — used only to build the per-sample "Not
   *  relevant?" feedback link (see `digestFeedbackBaseUrl`). Omitted
   *  entirely (e.g. the pre-confirmation preview in `buildAlertConfirmEmail`)
   *  just means that link never renders for this card. */
  id?: string
  /** Which table `id` refers to — lets the digest-feedback route rebuild the
   *  listing's real detail path without trusting a client-supplied URL. */
  type?: 'aircraft' | 'partnership' | 'seeker'
  /** One-tap "Watch this listing" link (see `/api/alerts/digest-cross-sell`'s
   *  `digest_sample_watch` source) — built by the cron route, which already
   *  excludes any listing the subscriber has a confirmed watch alert for.
   *  Aircraft-for-sale new-listing/price-drop samples only; omitted entirely
   *  means no link renders for this card (no `unsubscribe_token` yet, or the
   *  subscriber already watches it). */
  watchUrl?: string
  /** Straight-line distance, in nautical miles, from the alert's own
   *  searched airport (`fromIcao`) to this listing's `home_airport` — set
   *  only when the subscriber's alert targets exactly one unambiguous
   *  airport and both endpoints resolve real coordinates (never estimated;
   *  a multi-airport or radius-across-several-fields search omits this
   *  entirely, same honesty floor as `compLabel`). Renders "~N nm from
   *  {fromIcao}" in the specs line. Partnership/seeker samples only —
   *  aircraft alerts have no ICAO airport filter to measure from. */
  distanceNm?: number | null
  /** The alert's own searched airport code, paired with `distanceNm` — the
   *  specs line always names it ("from KHWD") so the distance reads as
   *  relative to what the subscriber actually searched, not some unstated
   *  reference point. */
  fromIcao?: string | null
  /** Match emails only: why this fits, and what the reader should check. */
  why?: string[]
  check?: string[]
}

/**
 * Pick the single best price-drop sample from a set — the one with the
 * largest genuine `%` decrease, not just the most recent — for surfacing via
 * the rich single-listing `buildPriceDropEmail` template. Samples with no
 * usable before/after price (missing `previousPrice`/`price`, or no real
 * decrease) are ignored. Returns null when nothing qualifies.
 */
export function pickBestPriceDropSample(samples: AlertDigestSample[]): AlertDigestSample | null {
  let best: AlertDigestSample | null = null
  let bestPct = 0
  for (const s of samples) {
    if (s.previousPrice == null || s.price == null || s.previousPrice <= s.price) continue
    const pct = (s.previousPrice - s.price) / s.previousPrice
    if (!best || pct > bestPct) {
      best = s
      bestPct = pct
    }
  }
  return best
}

/** "~35 nm from KHWD" — `null` whenever `distanceNm`/`fromIcao` aren't both
 *  set (honesty gate lives upstream in the cron's sample fetchers; this just
 *  formats what it's given). */
function distanceSegment(s: AlertDigestSample): string | null {
  if (s.distanceNm == null || !s.fromIcao) return null
  return `~${Math.round(s.distanceNm)} nm from ${s.fromIcao}`
}

/**
 * The spec segments for one sample, in render order. Shared by the HTML card
 * ({@link specsLine}) and both text parts so the two can never drift — they
 * had already drifted once, the text part never having gained the aircraft
 * specs the card shows. Every segment is self-suppressing: a sparse listing
 * yields a sparse line, never a card claiming specs we don't hold.
 */
function sampleSpecsParts(s: AlertDigestSample): string[] {
  const parts: string[] = []
  // The title nearly always leads with the year already.
  if (s.year && !s.title.startsWith(String(s.year))) parts.push(String(s.year))
  if (s.lookingFor) parts.push(s.lookingFor)
  else if (s.shareType) parts.push(s.shareType)
  else if (s.ttaf) parts.push(`${s.ttaf.toLocaleString()} TTAF`)
  if (s.smoh != null) parts.push(`${s.smoh.toLocaleString()} SMOH`)
  if (s.engineType) parts.push(s.engineType)
  // Only an explicit `false` is a claim we can make; null stays silent.
  if (s.damageHistory === false) parts.push('No damage reported')
  else if (s.damageHistory === true) parts.push('Damage reported')
  if (s.registration) parts.push(s.registration)
  if (s.location) parts.push(s.location)
  const distance = distanceSegment(s)
  if (distance) parts.push(distance)
  return parts
}

/** Plain-text price for a sample, same fallback ladder as the card's
 *  `priceHtml`: a genuine drop reads "now (was then)", otherwise the single
 *  price we hold, otherwise the caller's own `priceText` stand-in. Empty when
 *  the sample has no price concept at all (seekers), which the callers then
 *  omit from the line entirely. */
function samplePriceText(s: AlertDigestSample): string {
  if (s.previousPrice != null && s.price != null && s.previousPrice !== s.price) {
    return `${formatUsd(s.price)} (was ${formatUsd(s.previousPrice)})`
  }
  if (s.price != null) return formatUsd(s.price)
  return s.priceText ?? ''
}

function specsLine(s: AlertDigestSample): string {
  return sampleSpecsParts(s).map(escapeHtml).join(' &middot; ')
}

/** Builds the one-click "Not relevant?" link for a single digest sample —
 *  see the digest-feedback route's `listing` param. `undefined` whenever the
 *  caller has no `digestFeedbackBaseUrl` (no token yet, e.g. the
 *  pre-confirmation preview) or the sample carries no `id` — never a broken
 *  link. `s.type` is forwarded so the route can rebuild the listing's real
 *  detail path server-side instead of trusting a client-supplied URL. */
function notRelevantLink(baseUrl: string | undefined, s: AlertDigestSample): string | undefined {
  if (!baseUrl || !s.id) return undefined
  const typeParam = s.type ? `&type=${s.type}` : ''
  return `${baseUrl}&listing=${encodeURIComponent(s.id)}${typeParam}&title=${encodeURIComponent(s.title)}`
}

function sampleCardHtml(s: AlertDigestSample, notRelevantUrl?: string): string {
  // The photo is its own anchor to the same listing (see the table note on the
  // return below) — 120x90 rather than the old 88x66, which was too small to
  // judge an airframe from an inbox.
  const photoCell = s.photoUrl
    ? `<td width="120" valign="top" style="width:120px;padding-right:14px;">
          <a href="${escapeAttr(s.url)}" style="text-decoration:none;"><img src="${escapeAttr(s.photoUrl)}" alt="${escapeAttr(s.title)}" width="120" height="90" style="width:120px;height:90px;object-fit:cover;border-radius:10px;display:block;border:0;background:#f1f5f9;" /></a>
          ${s.isPlaceholder ? `<p class="ch-muted" style="margin:4px 0 0;font-size:10px;line-height:1.3;color:#a89f8e;">Not actual plane photo</p>` : ''}
        </td>`
    : ''
  const specs = specsLine(s)
  const priceHtml =
    s.previousPrice != null && s.price != null && s.previousPrice !== s.price
      ? `<span style="color:#94a3b8;text-decoration:line-through;font-size:12px;margin-right:6px;">${formatUsd(s.previousPrice)}</span><span class="ch-heading" style="color:#0f172a;font-weight:700;font-size:15px;">${formatUsd(s.price)}</span>`
      : s.price != null
        ? `<span class="ch-heading" style="color:#0f172a;font-weight:700;font-size:15px;">${formatUsd(s.price)}</span>`
        : // A listing with no numeric price used to render no price line at all,
          // which read as a rendering bug. `priceText` is the caller's own honest
          // stand-in ("Contact for price", "Contact for buy-in"); samples that
          // genuinely have no price concept — seekers, who are pilots looking for
          // a partnership, not something for sale — leave it unset and still
          // render nothing.
          s.priceText
          ? `<span class="ch-muted" style="color:#475569;font-weight:600;font-size:14px;">${escapeHtml(s.priceText)}</span>`
          : ''
  const alsoMatchesNote = s.alsoMatchesLabel
    ? `<p style="margin:2px 0 0;font-size:10px;color:#0369a1;">${escapeHtml(s.alsoMatchesLabel)}</p>`
    : ''
  // Fixed-contrast background+text pair (not a plain text color) so it reads
  // correctly in both light and dark inboxes without an emailColorSchemeHead
  // class — same convention this file documents for status badges/CTAs.
  const compLabelHtml = s.compLabel
    ? `<p style="margin:3px 0 0;"><span style="display:inline-block;background:${s.compBelowAvg ? '#ecfdf5' : '#f1f5f9'};color:${s.compBelowAvg ? '#047857' : '#475569'};padding:1px 7px;border-radius:9999px;font-size:11px;font-weight:600;">${escapeHtml(s.compLabel)}</span></p>`
    : ''
  const memberHtml = s.memberPost
    ? `<p style="margin:0 0 3px;"><span style="display:inline-block;background:#e0f2fe;color:#075985;padding:1px 7px;border-radius:9999px;font-size:11px;font-weight:600;">Posted by a member</span></p>`
    : ''
  // Rendered as a sibling AFTER the card's own <a>, never nested inside it
  // (nested anchors are invalid HTML and unreliable across email clients).
  // Right-aligned + tiny so it reads as a quiet footer affordance, never
  // competing with the listing CTA above it.
  const notRelevantHtml = notRelevantUrl
    ? `<p style="margin:2px 0 0;text-align:right;"><a href="${escapeAttr(notRelevantUrl)}" style="font-size:10px;color:#c2b8a3;text-decoration:none;">Not relevant?</a></p>`
    : ''
  // Also a sibling after the card's own <a> (same nested-anchor constraint).
  // Left-aligned + a touch bolder than "Not relevant?" — this is the
  // highest-intent moment in the funnel (GOAL.md: "prove it converts"), so
  // it reads as a real affordance, not a buried footnote.
  const watchHtml = s.watchUrl
    ? `<p style="margin:4px 0 0;"><a href="${escapeAttr(s.watchUrl)}" style="font-size:11px;font-weight:600;color:#0284c7;text-decoration:none;">Watch this listing &rarr;</a></p>`
    : ''

  const fitHtml = [
    s.why?.length ? `<p class="ch-text" style="margin:6px 0 0;font-size:12px;line-height:1.5;color:#334155;"><strong>Why it fits:</strong> ${escapeHtml(s.why.join('. '))}.</p>` : '',
    s.check?.length ? `<p class="ch-muted" style="margin:3px 0 0;font-size:12px;line-height:1.5;color:#64748b;"><strong>Check:</strong> ${escapeHtml(s.check.join('. '))}.</p>` : '',
  ].join('')

  // Table-based, not flexbox: Outlook on Windows renders through Word, which
  // ignores `display:flex` entirely — the old flex card collapsed there,
  // stacking a full-width photo above the copy. A `role="presentation"` table
  // is the one layout every client agrees on. Consequence: the card can no
  // longer be one big <a>, since a table inside an anchor is unreliable too, so
  // the photo and the title each link to the listing separately.
  return `<div style="padding:12px 0;border-bottom:1px solid #ece6dc;">
        <table role="presentation" cellpadding="0" cellspacing="0" border="0" width="100%" style="width:100%;border-collapse:collapse;">
          <tr>
            ${photoCell}
            <td valign="top" style="vertical-align:top;">
              ${memberHtml}
              <p class="ch-heading" style="margin:0 0 3px;font-weight:700;font-size:14px;color:#0f172a;"><a class="ch-heading" href="${escapeAttr(s.url)}" style="color:#0f172a;text-decoration:none;">${escapeHtml(s.title)}</a></p>
              ${specs ? `<p class="ch-muted" style="margin:0 0 4px;font-size:12px;line-height:1.5;color:#64748b;">${specs}</p>` : ''}
              ${priceHtml ? `<p style="margin:0;">${priceHtml}</p>` : ''}
              ${compLabelHtml}
              ${alsoMatchesNote}
              ${fitHtml}
            </td>
          </tr>
        </table>
        ${watchHtml}
        ${notRelevantHtml}
      </div>`
}

/**
 * Build the weekly digest email for a confirmed alert subscriber.
 * Sent when there's a new matching listing and/or a genuine price drop on a
 * matching listing since their last digest. `newCount`/`dropCount` are named
 * distinctly in the copy rather than summed — GOAL.md requires alert content
 * be honest, and a price drop on an existing listing is not "a new listing."
 * `samples` (optional, up to 3 real matching listings — aircraft and
 * partnership new-listing alerts; seeker alerts and partnership price-drop
 * alerts still get the CTA-only fallback) render as preview cards above the
 * "view all" CTA; when omitted or empty the email still renders cleanly with
 * the CTA alone. `dropNoun`
 * (default "price drop") names what kind of drop `dropCount` counts — e.g.
 * partnership alerts pass "buy-in drop" since their "price" is a buy-in
 * share, not an asking price.
 */
function buildAlertDigestEmailCore(opts: {
  context: string | null
  newCount: number
  dropCount: number
  dropNoun?: string
  listingsUrl: string
  manageUrl: string
  unsubscribeUrl: string
  /** Token-scoped "get fewer emails" link — present for daily- or weekly-
   *  frequency alerts (a monthly alert has no lower cadence to offer).
   *  Renders as a third footer link alongside Manage/Unsubscribe. */
  frequencyUrl?: string
  /** Which cadence `frequencyUrl` switches TO — default `'weekly'` (the
   *  daily→weekly link, byte-exact with every send before this option
   *  existed). Pass `'monthly'` for the weekly→monthly link so the text-part
   *  label names the real target instead of always saying "weekly". */
  frequencyTarget?: 'daily' | 'weekly' | 'monthly'
  /** Token-scoped "snooze 30 days" link (see `/api/alerts/snooze`) — ladder
   *  parity with `frequencyUrl`, offering a real pause with an end date
   *  instead of only a lighter cadence. Renders as a fourth quiet footer
   *  link alongside Manage/Unsubscribe/Get-fewer-emails. Omitted under the
   *  same no-token graceful-degrade as `frequencyUrl`. */
  snoozeUrl?: string
  /** Honest cadence framing for the aggregate body/preheader sentence — e.g.
   *  "yesterday" for a daily alert, "this month" for monthly. Default
   *  `'this week'` (byte-exact with every call before this option existed).
   *  Same convention as `buildPriceDropEmail`'s `periodLabel`. Only affects
   *  the real-send framing (`isSample`/`isFirstSend` copy already avoids
   *  claiming a time window). */
  periodLabel?: string
  /** Token-scoped "switch to daily" upgrade link — present only when the
   *  caller has already confirmed (via `shouldOfferDailyUpgrade`) this is a
   *  weekly-cadence alert whose send genuinely cleared the volume bar.
   *  Renders as one honest line above the footer; never an upsell on a
   *  quiet search. */
  upgradeUrl?: string
  samples?: AlertDigestSample[]
  /** When set, renders this send as an honest preview rather than a real
   *  digest firing: subject gets a `Sample: ` prefix, and an on-brand banner
   *  with this cadence line (e.g. "your real weekly digest arrives
   *  automatically when there's a genuine match.") renders at the top of both
   *  bodies. Also switches the count/body copy from "new this week" framing
   *  to honest "current matches" framing, since a sample's matches aren't
   *  necessarily new. Used by the owner-scoped "Send me a sample digest"
   *  action so a preview can never be mistaken for a real alert firing. */
  sampleNote?: string
  /** Set for the one-time "instant first digest" sent right when a subscriber
   *  confirms an alert that already has live matches (see the alert confirm
   *  route) — a real send, not a sample, but at t=0 there's no "since last
   *  digest" window to call these "new this week." Switches to the same
   *  honest "current match" count framing as `sampleNote`, minus the sample
   *  banner/subject-prefix, plus copy noting this was sent at confirm time. */
  firstSend?: boolean
  /** Optional one-click "also want alerts for X?" suggestion rendered above
   *  the footer (see `getCrossSellSuggestion` / GOAL.md's digest -> grow
   *  loop) — no second opt-in needed, `acceptUrl` is a plain GET link (see
   *  `/api/alerts/digest-cross-sell`) so it works straight from the email
   *  client. Omitted whenever no honest suggestion applies. */
  crossSell?: { label: string; acceptUrl: string }
  /** Token-scoped one-click "was this useful" links (see the digest-feedback
   *  route) — rendered as a small 👍/👎 footer row above Manage/Unsubscribe,
   *  only when BOTH are present (they're always built as a pair). Omitted
   *  whenever the alert has no `unsubscribe_token` yet (pre-migration row),
   *  same precedent as `frequencyUrl`. */
  digestFeedbackUpUrl?: string
  digestFeedbackDownUrl?: string
  /** Base URL (token embedded, no `vote`/`listing`/`type`/`title` yet — see
   *  `notRelevantLink`) for each sample's own "Not relevant?" link. Same
   *  no-token graceful-degrade as `digestFeedbackUpUrl` — a sample with no
   *  `id` also never gets the link even when this is set. */
  digestFeedbackBaseUrl?: string
  /** Plain (non-tokenized) link to the alert's own source_path with the
   *  existing `share=alert` marker (see `withShareParam`) — lets a
   *  subscriber forward this exact search to a co-buyer without exposing
   *  manage/unsubscribe control. Renders as one quiet line above the
   *  footer. Omitted when the alert has no source_path to share. */
  shareUrl?: string
  /** Token-scoped link to `/alerts/digest/view` — renders the alert's
   *  CURRENT live matches server-side (never the archived HTML of this
   *  exact send, since none is stored), the standard "View in browser"
   *  affordance for image-blocking clients. Renders as one quiet link near
   *  the top of the email. Omitted whenever the alert has no
   *  `unsubscribe_token` yet, same graceful-degrade as `manageUrl`. */
  viewUrl?: string
}): { subject: string; html: string; text: string } {
  const thing = alertTopic(opts.context)
  const noun = alertNoun(opts.context)
  // Only a plain topic ("Cessna 172") can sit in front of "listings"/"matches".
  const ctaThing = thing && !topicHasClause(thing) ? ` ${escapeHtml(thing)}` : ''
  const samples = (opts.samples ?? []).map((s) => ({ ...s, url: withUtm(s.url, 'digest') }))
  const listingsUrl = withUtm(opts.listingsUrl, 'digest')
  const manageUrl = withUtm(opts.manageUrl, 'digest')
  const viewUrl = opts.viewUrl ? withUtm(opts.viewUrl, 'digest') : undefined
  const dropNoun = opts.dropNoun ?? 'price drop'
  const isSample = !!opts.sampleNote
  const isFirstSend = !isSample && !!opts.firstSend
  const total = opts.newCount + opts.dropCount
  const periodLabel = opts.periodLabel ?? 'this week'

  let countLabel: string
  if (isSample) {
    countLabel = total === 1 ? '1 current match' : `${total} current matches`
  } else if (isFirstSend) {
    countLabel = total === 1 ? '1 match right now' : `${total} matches right now`
  } else {
    const parts: string[] = []
    if (opts.newCount > 0) parts.push(opts.newCount === 1 ? '1 new listing' : `${opts.newCount} new listings`)
    if (opts.dropCount > 0) parts.push(opts.dropCount === 1 ? `1 ${dropNoun}` : `${opts.dropCount} ${dropNoun}s`)
    countLabel = parts.join(' + ')
  }
  const countLabelText = countLabel
  const subjectBase = thing ? `${countLabel} — ${thing} on ClubHanger` : `${countLabel} on ClubHanger`
  // Name the standout listing in the subject when there's at least one
  // genuine new match (no price drops, no sample/first-send framing) and a
  // usable sample — never fabricate a title/price that isn't in the data, so
  // every other case falls back to the generic count-only subject above.
  // When more than one listing is new, prefer a member's own post, then a
  // below-market deal sample
  // (else the first) and name the honest remainder via `+ N more`, computed
  // from the real `newCount` — not `samples.length`, which is capped below
  // the true count.
  const standout =
    !isSample && !isFirstSend && opts.newCount >= 1 && opts.dropCount === 0 && samples.length >= 1
      ? (samples.find((s) => s.memberPost && s.price != null) ?? samples.find((s) => s.compBelowAvg) ?? samples[0])
      : null
  const standoutMore = standout ? opts.newCount - 1 : 0
  const subject =
    standout && standout.title && standout.price != null
      ? `New: ${standout.title} at ${formatUsd(standout.price)}${standoutMore > 0 ? ` + ${standoutMore} more` : ''}${thing ? ` — your ${noun}` : ' — new match on ClubHanger'}`
      : isSample
        ? `Sample: ${subjectBase}`
        : subjectBase

  const samplesHtml = samples.length
    ? `<div style="margin:0 0 20px;">${samples.map((s) => sampleCardHtml(s, notRelevantLink(opts.digestFeedbackBaseUrl, s))).join('')}</div>`
    : ''
  const remaining = total - samples.length
  const ctaLabel = samples.length > 0 && remaining > 0 ? `See all${ctaThing} matches` : `View${ctaThing} listings`
  const bodyCopy = isSample
    ? `${countLabel} for your ${escapeHtml(noun)} right now.`
    : isFirstSend
      ? `${countLabel} for your ${escapeHtml(noun)} — here's what's live the moment you confirmed. We'll email again automatically when something new matches.`
      : `There ${total === 1 ? 'is' : 'are'} ${countLabel} matching your ${escapeHtml(noun)} on ClubHanger ${periodLabel}.`
  const sampleBannerHtml = isSample
    ? `<p style="margin:0 0 14px;font-size:11px;font-weight:700;letter-spacing:0.04em;text-transform:uppercase;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 12px;">Sample email &mdash; ${escapeHtml(opts.sampleNote!)}</p>`
    : ''
  const crossSellHtml = opts.crossSell
    ? `<div style="margin:16px 0 0;background:#f0f9ff;border:1px solid #bae6fd;border-radius:12px;padding:16px 18px;">
        <p style="margin:0 0 12px;font-size:13px;font-weight:600;color:#0f172a;">${escapeHtml(opts.crossSell.label)}</p>
        <a href="${escapeAttr(opts.crossSell.acceptUrl)}"
           style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:13px;padding:9px 16px;border-radius:8px;">
          Yes, alert me too &rarr;
        </a>
      </div>`
    : ''
  const upgradeNudgeHtml = opts.upgradeUrl
    ? `<p style="margin:16px 4px 0;font-size:12px;line-height:1.6;color:#b45309;background:#fffbeb;border:1px solid #fde68a;border-radius:8px;padding:8px 12px;">Busy week for this search — <a href="${escapeAttr(opts.upgradeUrl)}" style="color:#b45309;font-weight:600;">switch to daily digests</a>.</p>`
    : ''
  const digestFeedbackHtml =
    opts.digestFeedbackUpUrl && opts.digestFeedbackDownUrl
      ? `<p style="font-size:12px;line-height:1.6;color:#a89f8e;margin:16px 4px 0;">Was this digest useful? <a href="${escapeAttr(opts.digestFeedbackUpUrl)}" style="color:#a89f8e;">&#128077; Yes</a> &middot; <a href="${escapeAttr(opts.digestFeedbackDownUrl)}" style="color:#a89f8e;">&#128078; No</a></p>`
      : ''
  const digestFeedbackText =
    opts.digestFeedbackUpUrl && opts.digestFeedbackDownUrl
      ? `\nWas this digest useful? Yes: ${opts.digestFeedbackUpUrl}  No: ${opts.digestFeedbackDownUrl}\n`
      : ''
  const shareHtml = opts.shareUrl
    ? `<p style="font-size:12px;line-height:1.6;color:#a89f8e;margin:16px 4px 0;">Buying with a partner? <a href="${escapeAttr(opts.shareUrl)}" style="color:#a89f8e;text-decoration:underline;">Share this alert</a></p>`
    : ''
  const shareText = opts.shareUrl ? `\nBuying with a partner? Share this alert: ${opts.shareUrl}\n` : ''
  const replyToConfigured = !!process.env.ALERTS_REPLY_TO
  const replyToFooterHtml = replyToConfigured
    ? `<p style="font-size:12px;line-height:1.6;color:#a89f8e;margin:16px 4px 0;">Question about a listing? Just reply to this email.</p>`
    : ''
  const replyToFooterText = replyToConfigured ? '\nQuestion about a listing? Just reply to this email.\n' : ''
  const viewUrlHtml = viewUrl
    ? `<p style="margin:0 0 14px;text-align:right;"><a href="${escapeAttr(viewUrl)}" style="font-size:11px;color:#a89f8e;text-decoration:underline;">View in browser</a></p>`
    : ''
  const viewUrlText = viewUrl ? `View in browser: ${viewUrl}\n\n` : ''
  // Unescaped mirror of `bodyCopy` (same wording, but built from the raw —
  // not HTML-entity-escaped — `countLabelText`/`forThingText`) so
  // `preheaderHtml`'s own `escapeHtml()` call doesn't double-escape entities
  // already escaped into `bodyCopy`/`forThing`.
  const preheaderText = isSample
    ? `${countLabelText} for your ${noun} right now.`
    : isFirstSend
      ? `${countLabelText} for your ${noun} — here's what's live the moment you confirmed. We'll email again automatically when something new matches.`
      : `There ${total === 1 ? 'is' : 'are'} ${countLabelText} matching your ${noun} on ClubHanger ${periodLabel}.`

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    ${preheaderHtml(preheaderText)}
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      ${viewUrlHtml}
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      ${sampleBannerHtml}
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:20px;font-weight:700;margin:0 0 10px;">${escapeHtml(countLabel)}</h1>
        <p class="ch-muted" style="font-size:14px;line-height:1.6;color:#64748b;margin:0 0 20px;">
          ${bodyCopy}
        </p>
        ${samplesHtml}
        <p style="margin:0;">
          <a href="${escapeAttr(listingsUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:10px;">
            ${ctaLabel}
          </a>
        </p>
      </div>
      ${crossSellHtml}
      ${upgradeNudgeHtml}
      ${digestFeedbackHtml}
      ${shareHtml}
      ${replyToFooterHtml}
      <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#a89f8e;margin:20px 4px 0;">
        You&rsquo;re receiving this because you set up ${thing ? `an alert for ${escapeHtml(thing)}` : 'alerts'} on ClubHanger.
        <a href="${escapeAttr(manageUrl)}" style="color:#a89f8e;">Manage alerts</a>
        &middot;
        <a href="${escapeAttr(opts.unsubscribeUrl)}" style="color:#a89f8e;">Unsubscribe</a>${opts.frequencyUrl ? ` &middot; <a href="${escapeAttr(opts.frequencyUrl)}" style="color:#a89f8e;">Get fewer emails</a>` : ''}${opts.snoozeUrl ? ` &middot; <a href="${escapeAttr(opts.snoozeUrl)}" style="color:#a89f8e;">Snooze 30 days</a>` : ''}.
      </p>
    </div>
  </body>
</html>`

  const sampleLines = samples
    .map((s) => {
      const price = samplePriceText(s)
      const specs = sampleSpecsParts(s).join(' · ')
      const notRelevantUrl = notRelevantLink(opts.digestFeedbackBaseUrl, s)
      return `- ${s.title}${specs ? ` (${specs})` : ''}${price ? ` — ${price}` : ''}${s.compLabel ? ` [${s.compLabel}]` : ''}\n  ${s.url}${s.watchUrl ? `\n  Watch this listing: ${s.watchUrl}` : ''}${notRelevantUrl ? `\n  Not relevant? ${notRelevantUrl}` : ''}`
    })
    .join('\n')

  const bodyCopyText = isSample
    ? `${countLabelText} for your ${noun} right now.`
    : isFirstSend
      ? `${countLabelText} for your ${noun} — here's what's live the moment you confirmed. We'll email again automatically when something new matches.`
      : `${countLabelText} matching your ${noun} on ClubHanger.`
  const sampleBannerText = isSample ? `SAMPLE EMAIL — ${opts.sampleNote}\n\n` : ''

  const crossSellText = opts.crossSell ? `\n${opts.crossSell.label}\n${opts.crossSell.acceptUrl}\n` : ''
  const upgradeNudgeText = opts.upgradeUrl
    ? `\nBusy week for this search — switch to daily digests: ${opts.upgradeUrl}\n`
    : ''

  const text = `${viewUrlText}${sampleBannerText}${bodyCopyText}
${sampleLines ? `\n${sampleLines}\n` : ''}
${ctaLabel}: ${listingsUrl}
${crossSellText}${upgradeNudgeText}${digestFeedbackText}${shareText}${replyToFooterText}
Manage alerts: ${manageUrl}
Unsubscribe: ${opts.unsubscribeUrl}${opts.frequencyUrl ? `\nGet fewer emails (switch to ${opts.frequencyTarget ?? 'weekly'}): ${opts.frequencyUrl}` : ''}${opts.snoozeUrl ? `\nSnooze 30 days: ${opts.snoozeUrl}` : ''}`

  return { subject, html, text }
}

/**
 * Gmail clips a message body over ~102KB — and the clipped part is exactly
 * where the unsubscribe/manage footer lives, a deliverability + compliance
 * risk. 100KB leaves a safety margin under that clip point for whatever
 * email-client chrome (quoted-printable overhead, wrapping) inflates the
 * transmitted size beyond this raw UTF-8 byte count.
 */
const DIGEST_HTML_BYTE_BUDGET = 100 * 1024

/**
 * Wraps {@link buildAlertDigestEmailCore}: while the rendered HTML is over
 * `DIGEST_HTML_BYTE_BUDGET`, drops the last sample card and rebuilds — the
 * honest "See all N matches" CTA already covers whatever gets trimmed, so
 * cutting cards (not counts/copy) keeps the email truthful. A digest that
 * never crosses the budget renders byte-identical output to the un-trimmed
 * core (the loop is a no-op). `trimmedSamples` (count of cards removed) is
 * set on the result only when trimming actually fired, so callers (the
 * digest cron) can log it.
 */
export function buildAlertDigestEmail(
  opts: Parameters<typeof buildAlertDigestEmailCore>[0]
): { subject: string; html: string; text: string; trimmedSamples?: number } {
  let samples = opts.samples ?? []
  let trimmedSamples = 0
  for (;;) {
    const result = buildAlertDigestEmailCore({ ...opts, samples })
    if (Buffer.byteLength(result.html, 'utf8') <= DIGEST_HTML_BYTE_BUDGET || samples.length === 0) {
      return trimmedSamples > 0 ? { ...result, trimmedSamples } : result
    }
    samples = samples.slice(0, -1)
    trimmedSamples++
  }
}

/** One alert's contribution to a combined digest email — the same
 *  context/counts/dropNoun/samples/listingsUrl fields `buildAlertDigestEmail`
 *  takes for a single alert, minus the manage/unsubscribe/frequency links
 *  (the combined email carries those once, at the footer, instead). */
export type AlertDigestSection = {
  context: string | null
  newCount: number
  dropCount: number
  dropNoun?: string
  /** This alert's own search — the target of its entry in the single muted
   *  "see all" line that renders only when the cards don't cover every
   *  match. Per-section edit/stop/share/view-in-browser links were retired
   *  (2026-09-13): they made a five-link row under every section, the
   *  busiest thing in the email, and all of it lives one click away on
   *  `/alerts/manage` via the shared footer. */
  listingsUrl: string
  samples?: AlertDigestSample[]
}

/**
 * Build ONE email covering 2+ due alerts for the same subscriber — used when
 * a cron pass finds more than one alert due at once, so a subscriber with
 * e.g. 3 due alerts gets a single inbox item instead of 3 separate ones
 * (GOAL.md: "never spam"). Renders ONE flat list of sample cards across
 * every included alert (deduped by listing) under a single honest overall
 * total — no per-alert headings, count lines or link rows (they made the
 * email the busiest thing in the inbox and none of it was why anyone opened
 * it; one per-alert "see all" line survives, only when the cards don't
 * cover every match). Each section's `newCount`/`dropCount` still flows in
 * untouched — it feeds the truthful overall total and the trim wrapper. The
 * overall subject states a real total across every included alert. The
 * manage/unsubscribe links are shared once at the footer; the caller is
 * responsible for scoping `unsubscribeUrl` to cover every alert included in
 * `sections` (see the alert-digest cron's multi-token unsubscribe). For
 * exactly one due alert, callers should use `buildAlertDigestEmail` directly
 * instead — this function is for 2+.
 */
function buildCombinedAlertDigestEmailCore(opts: {
  sections: AlertDigestSection[]
  manageUrl: string
  unsubscribeUrl: string
  /** Tokenized "Get fewer emails" footer link — ladder parity with the
   *  single-alert digest's `frequencyUrl`, except this steps EVERY covered
   *  alert down one rung from its OWN current cadence (see
   *  `/api/alerts/frequency`'s `dir=step`) rather than one literal target,
   *  since a combined send can cover alerts at different cadences. The
   *  caller is responsible for omitting this when every covered alert is
   *  already at the lightest (monthly) cadence — same "no lighter rung
   *  left" gate the single-alert `frequencyUrl` already applies. */
  frequencyUrl?: string
  /** Tokenized "Snooze 30 days" footer link — same `/api/alerts/snooze`
   *  target as the single-alert digest's `snoozeUrl`, covering every alert
   *  in the comma-joined token list at once (snoozing has no per-alert
   *  cadence to conflict over, unlike `frequencyUrl`'s step logic). */
  snoozeUrl?: string
  /** Same one-click cross-sell as `buildAlertDigestEmail`'s option — exactly
   *  one suggestion for the whole combined email, never one per section
   *  (GOAL.md: "never spam"). */
  crossSell?: { label: string; acceptUrl: string }
  /** Same one-click 👍/👎 "was this useful" links as `buildAlertDigestEmail`
   *  — see its doc. One vote covers the whole combined send, not per-section
   *  (same "never spam" precedent as `crossSell`). */
  digestFeedbackUpUrl?: string
  digestFeedbackDownUrl?: string
  /** Same per-sample "Not relevant?" base URL as `buildAlertDigestEmail`'s
   *  option — applied to every section's sample cards (each still uses its
   *  own sample's `id`/`type`/`title`, just sharing this one token-scoped
   *  base). */
  digestFeedbackBaseUrl?: string
}): { subject: string; html: string; text: string } {
  const sections = opts.sections
  const totalNew = sections.reduce((n, s) => n + s.newCount, 0)
  const totalDrop = sections.reduce((n, s) => n + s.dropCount, 0)
  const manageUrl = withUtm(opts.manageUrl, 'combined')
  const digestFeedbackHtml =
    opts.digestFeedbackUpUrl && opts.digestFeedbackDownUrl
      ? `<p style="font-size:12px;line-height:1.6;color:#a89f8e;margin:16px 4px 0;">Was this digest useful? <a href="${escapeAttr(opts.digestFeedbackUpUrl)}" style="color:#a89f8e;">&#128077; Yes</a> &middot; <a href="${escapeAttr(opts.digestFeedbackDownUrl)}" style="color:#a89f8e;">&#128078; No</a></p>`
      : ''
  const digestFeedbackText =
    opts.digestFeedbackUpUrl && opts.digestFeedbackDownUrl
      ? `\nWas this digest useful? Yes: ${opts.digestFeedbackUpUrl}  No: ${opts.digestFeedbackDownUrl}\n`
      : ''
  const replyToConfigured = !!process.env.ALERTS_REPLY_TO
  const replyToFooterHtml = replyToConfigured
    ? `<p style="font-size:12px;line-height:1.6;color:#a89f8e;margin:16px 4px 0;">Question about a listing? Just reply to this email.</p>`
    : ''
  const replyToFooterText = replyToConfigured ? '\nQuestion about a listing? Just reply to this email.\n' : ''

  // Name the drop noun precisely when every dropping alert agrees on it (a
  // partnerships-only send says "buy-in drop"); a mix of aircraft and
  // partnership drops falls back to the generic noun rather than mislabel
  // either — the per-section labels this used to hedge with are gone.
  const dropNouns = new Set(sections.filter((s) => s.dropCount > 0).map((s) => s.dropNoun ?? 'price drop'))
  const overallDropNoun = dropNouns.size === 1 ? [...dropNouns][0] : 'price drop'
  const overallParts: string[] = []
  if (totalNew > 0) overallParts.push(totalNew === 1 ? '1 new listing' : `${totalNew} new listings`)
  if (totalDrop > 0) overallParts.push(totalDrop === 1 ? `1 ${overallDropNoun}` : `${totalDrop} ${overallDropNoun}s`)
  const overallLabel = overallParts.join(' + ')
  const subject = `${overallLabel} across your ${sections.length} alerts on ClubHanger`

  // One flat list of cards across every alert — the digest is "what's new
  // for you", not a per-alert report card (a subscriber with two overlapping
  // alerts otherwise reads the same headings, count lines and link rows
  // twice). A listing matching two alerts renders once (`url` dedupe — the
  // cron's `dedupeDigestSectionSamples` already does this; repeated here so
  // a hand-built preview can't regress it), and the cross-section "also
  // matches" note is dropped since there are no headings left to point at.
  const seenUrls = new Set<string>()
  const cards: AlertDigestSample[] = []
  for (const s of sections) {
    for (const sm of s.samples ?? []) {
      if (seenUrls.has(sm.url)) continue
      seenUrls.add(sm.url)
      cards.push({ ...sm, url: withUtm(sm.url, 'combined'), alsoMatchesLabel: undefined })
    }
  }
  const totalMatches = totalNew + totalDrop
  const remaining = Math.max(0, totalMatches - cards.length)
  const cardsHtml = cards.length
    ? `<div style="margin:0 0 14px;">${cards.map((sm) => sampleCardHtml(sm, notRelevantLink(opts.digestFeedbackBaseUrl, sm))).join('')}</div>`
    : ''
  // The only per-alert affordance that survives: one muted "see all" line
  // naming each alert, shown only when there's something the cards don't
  // cover. Everything else a subscriber might do (edit, stop one, share,
  // view in browser) is one click away on /alerts/manage via the footer —
  // the old five-link row under every section was the busiest thing in the
  // email and none of it was the reason anyone opened it.
  const alertName = (s: AlertDigestSection) => {
    const topic = alertTopic(s.context)
    return topic ? topic[0].toUpperCase() + topic.slice(1) : 'Your alert'
  }
  const seeAllLead = cards.length
    ? `+${remaining} more ${remaining === 1 ? 'match' : 'matches'} not shown — see all:`
    : `See all ${totalMatches} ${totalMatches === 1 ? 'match' : 'matches'}:`
  const seeAllHtml =
    remaining > 0
      ? `<p class="ch-muted" style="margin:0;font-size:12px;line-height:1.6;color:#a89f8e;">${escapeHtml(seeAllLead)} ${sections
          .map(
            (s) =>
              `<a href="${escapeAttr(withUtm(s.listingsUrl, 'combined'))}" style="color:#a89f8e;text-decoration:underline;">${escapeHtml(alertName(s))}</a>`
          )
          .join(' &middot; ')}</p>`
      : ''

  const cardLines = cards
    .map((sm) => {
      const price = samplePriceText(sm)
      const notRelevantUrl = notRelevantLink(opts.digestFeedbackBaseUrl, sm)
      return `- ${sm.title}${price ? ` — ${price}` : ''}${sm.compLabel ? ` [${sm.compLabel}]` : ''}\n  ${sm.url}${sm.watchUrl ? `\n  Watch this listing: ${sm.watchUrl}` : ''}${notRelevantUrl ? `\n  Not relevant? ${notRelevantUrl}` : ''}`
    })
    .join('\n')
  const seeAllText =
    remaining > 0
      ? `${seeAllLead}\n${sections.map((s) => `  ${alertName(s)}: ${withUtm(s.listingsUrl, 'combined')}`).join('\n')}`
      : ''

  const preheaderText = `${overallLabel} across your ${sections.length} alerts on ClubHanger.`

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    ${preheaderHtml(preheaderText)}
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:20px;font-weight:700;margin:0 0 16px;">${escapeHtml(overallLabel)} across your ${sections.length} alerts</h1>
        ${cardsHtml}${seeAllHtml}
      </div>
      ${
        opts.crossSell
          ? `<div style="margin:16px 0 0;background:#f0f9ff;border:1px solid #bae6fd;border-radius:12px;padding:16px 18px;">
        <p style="margin:0 0 12px;font-size:13px;font-weight:600;color:#0f172a;">${escapeHtml(opts.crossSell.label)}</p>
        <a href="${escapeAttr(opts.crossSell.acceptUrl)}"
           style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:13px;padding:9px 16px;border-radius:8px;">
          Yes, alert me too &rarr;
        </a>
      </div>`
          : ''
      }
      ${digestFeedbackHtml}
      ${replyToFooterHtml}
      <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#a89f8e;margin:20px 4px 0;">
        You&rsquo;re receiving this because you set up these alerts on ClubHanger &mdash; combined into one email since more than one had new matches.
        <a href="${escapeAttr(manageUrl)}" style="color:#a89f8e;">Manage alerts</a>
        &middot;
        <a href="${escapeAttr(opts.unsubscribeUrl)}" style="color:#a89f8e;">Unsubscribe from these</a>${opts.frequencyUrl ? ` &middot; <a href="${escapeAttr(opts.frequencyUrl)}" style="color:#a89f8e;">Get fewer emails</a>` : ''}${opts.snoozeUrl ? ` &middot; <a href="${escapeAttr(opts.snoozeUrl)}" style="color:#a89f8e;">Snooze 30 days</a>` : ''}.
      </p>
    </div>
  </body>
</html>`

  const crossSellText = opts.crossSell ? `\n${opts.crossSell.label}\n${opts.crossSell.acceptUrl}\n` : ''

  const text = `${overallLabel} across your ${sections.length} alerts on ClubHanger.

${cardLines ? `${cardLines}\n` : ''}${seeAllText}
${crossSellText}${digestFeedbackText}${replyToFooterText}
Manage alerts: ${manageUrl}
Unsubscribe from these: ${opts.unsubscribeUrl}${opts.frequencyUrl ? `\nGet fewer emails: ${opts.frequencyUrl}` : ''}${opts.snoozeUrl ? `\nSnooze 30 days: ${opts.snoozeUrl}` : ''}`

  return { subject, html, text }
}

/**
 * Wraps {@link buildCombinedAlertDigestEmailCore} with the same
 * `DIGEST_HTML_BYTE_BUDGET` guard as {@link buildAlertDigestEmail}. Trims
 * from whichever section currently has the most sample cards (rebuilding and
 * re-checking each time), so a heavy section doesn't get gutted first while a
 * lighter one keeps all its cards — the cut is spread fairly across the
 * subscriber's due alerts. Stops once every section is out of samples to
 * trim, even if still over budget (an all-text combined digest is already as
 * small as this function can make it). `trimmedSamples` (total cards
 * removed, across every section) is set only when trimming actually fired.
 */
export function buildCombinedAlertDigestEmail(
  opts: Parameters<typeof buildCombinedAlertDigestEmailCore>[0]
): { subject: string; html: string; text: string; trimmedSamples?: number } {
  let sections = opts.sections
  let trimmedSamples = 0
  for (;;) {
    const result = buildCombinedAlertDigestEmailCore({ ...opts, sections })
    if (Buffer.byteLength(result.html, 'utf8') <= DIGEST_HTML_BYTE_BUDGET) {
      return trimmedSamples > 0 ? { ...result, trimmedSamples } : result
    }
    let heaviestIdx = -1
    let heaviestLen = 0
    sections.forEach((s, i) => {
      const len = s.samples?.length ?? 0
      if (len > heaviestLen) {
        heaviestLen = len
        heaviestIdx = i
      }
    })
    if (heaviestIdx === -1) {
      return trimmedSamples > 0 ? { ...result, trimmedSamples } : result
    }
    sections = sections.map((s, i) => (i === heaviestIdx ? { ...s, samples: (s.samples ?? []).slice(0, -1) } : s))
    trimmedSamples++
  }
}

/** Some pilots write their whole story in the title. */
function clip(title: string, max = 90): string {
  if (title.length <= max) return title
  return `${title.slice(0, max).replace(/\s+\S*$/, '').replace(/[\s,.(]+$/, '')}…`
}

/**
 * Match email for one person's own post: a pilot looking for a share gets
 * partnerships that may fit, an owner gets pilots that may fit. They didn't ask
 * for it, so it says why it came and has a one-click opt-out.
 */
export function buildMatchAlertEmail(opts: {
  side: 'pilot' | 'owner'
  /** The recipient's own post, as titled on the site. */
  postTitle: string
  postUrl: string
  /** Best matches first; `total` may be higher. */
  matches: AlertDigestSample[]
  total: number
  browseUrl: string
  unsubscribeUrl: string
}): { subject: string; html: string; text: string } {
  const { side, total } = opts
  const matches = opts.matches.map((m) => ({ ...m, title: clip(m.title), url: withUtm(m.url, 'match') }))
  const postTitle = clip(opts.postTitle)
  const first = matches[0]
  const thing = side === 'pilot' ? (total === 1 ? 'partnership' : 'partnerships') : total === 1 ? 'pilot' : 'pilots'
  const heading = `${total} ${thing} ${side === 'pilot' ? 'that' : 'who'} may fit`
  const subject =
    side === 'pilot'
      ? `${total === 1 ? 'A partnership' : `${total} partnerships`} that may fit: ${first.title}${total > 1 ? ' and more' : ''}`
      : `${total === 1 ? 'A pilot who' : `${total} pilots who`} may fit your partnership`
  const intro =
    side === 'pilot'
      ? `We compared your post, “${postTitle}”, with the partnerships on ClubHanger.`
      : `We compared your listing, “${postTitle}”, with pilots looking for a share on ClubHanger.`
  const outro =
    side === 'pilot'
      ? `Open ${total === 1 ? 'it' : 'any of them'} to see the details and how to get in touch.`
      : `Open ${total === 1 ? 'the pilot’s post' : 'a pilot’s post'} to read more and send a message.`
  const more = total - matches.length
  const browseUrl = withUtm(opts.browseUrl, 'match')
  const cta =
    total === 1
      ? { url: first.url, label: side === 'pilot' ? 'View this partnership' : 'View this pilot' }
      : { url: browseUrl, label: side === 'pilot' ? 'Browse partnerships' : 'Browse pilots' }
  const reason = `You’re receiving this because you posted on ClubHanger. We email you once about each match.`

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    ${preheaderHtml(first.why?.length ? `${first.title}: ${first.why.join('. ')}.` : intro)}
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:20px;font-weight:700;margin:0 0 10px;">${escapeHtml(heading)}</h1>
        <p class="ch-muted" style="font-size:14px;line-height:1.6;color:#64748b;margin:0 0 12px;">${escapeHtml(intro)}</p>
        <div style="margin:0 0 16px;">${matches.map((m) => sampleCardHtml(m)).join('')}</div>
        ${more > 0 ? `<p class="ch-muted" style="font-size:13px;color:#64748b;margin:0 0 12px;">Plus ${more} more on ClubHanger.</p>` : ''}
        <p class="ch-text" style="font-size:14px;line-height:1.6;color:#334155;margin:0 0 16px;">${outro}</p>
        <p style="margin:0;">
          <a href="${escapeAttr(cta.url)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 22px;border-radius:10px;">
            ${cta.label}
          </a>
        </p>
      </div>
      <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#a89f8e;margin:20px 4px 0;">
        ${reason}
        <a href="${escapeAttr(opts.postUrl)}" style="color:#a89f8e;">See your post</a>
        &middot;
        <a href="${escapeAttr(opts.unsubscribeUrl)}" style="color:#a89f8e;">Stop match emails</a>.
      </p>
    </div>
  </body>
</html>`

  const lines = matches.map((m) => {
    const facts = [...sampleSpecsParts(m), samplePriceText(m)].filter(Boolean).join(' · ')
    return [
      `${m.title}${m.memberPost ? ' (posted by a member)' : ''}`,
      facts,
      m.why?.length ? `Why it fits: ${m.why.join('. ')}.` : '',
      m.check?.length ? `Check: ${m.check.join('. ')}.` : '',
      m.url,
    ]
      .filter(Boolean)
      .join('\n')
  })
  const text = `${heading}

${intro}

${lines.join('\n\n')}
${more > 0 ? `\nPlus ${more} more: ${browseUrl}\n` : ''}
${outro}

${reason}
Your post: ${opts.postUrl}
Stop match emails: ${opts.unsubscribeUrl}`

  return { subject, html, text }
}

function formatWeekDelta(thisWeek: number, lastWeek: number): string {
  const delta = thisWeek - lastWeek
  if (delta === 0) return 'flat vs last week'
  return `${delta > 0 ? '+' : ''}${delta} vs last week`
}

function formatWeekRange(startIso: string, endIso: string): string {
  const fmt = (iso: string) =>
    new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return `${fmt(startIso)} – ${fmt(endIso)}`
}

/**
 * Immediate admin heads-up when the daily capture-funnel self-check
 * (`alertCaptureSelfCheck.ts`) fails — the explicit follow-up to
 * `alert-capture-selfcheck`: before this, a failure was only a passive line in
 * Monday's funnel email, so a mid-week break could sit red for up to 6 days.
 * Internal-only, no unsubscribe link (not a subscriber-facing email). Sent at
 * most on the transition into failure, then every 3rd consecutive red day (see
 * `shouldSendCaptureSelfCheckAlert`) — never once per run of a persistent outage.
 */
export function buildAdminCaptureSelfCheckFailureEmail(opts: {
  step: string
  detail?: string
  dashboardUrl: string
}): { subject: string; html: string; text: string } {
  const subject = `⚠️ Alert capture self-check FAILED at "${opts.step}"`
  const detailHtml = opts.detail
    ? `<p class="ch-muted" style="font-size:13px;line-height:1.6;color:#94a3b8;margin:0 0 22px;font-family:monospace;">${escapeHtml(opts.detail)}</p>`
    : ''
  const detailText = opts.detail ? `\n${opts.detail}\n` : ''

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:28px 24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:20px;font-weight:700;margin:0 0 12px;">Alert capture self-check failed</h1>
        <p class="ch-text" style="font-size:15px;line-height:1.6;color:#334155;margin:0 0 12px;">
          Today's synthetic subscribe → confirm → delete probe of the alert capture chokepoint
          failed at the <strong>${escapeHtml(opts.step)}</strong> step. This is the same path every
          real alert signup and confirmation depends on.
        </p>
        ${detailHtml}
        <p style="margin:0 0 4px;">
          <a href="${escapeAttr(opts.dashboardUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:10px;">
            Open /admin/alerts
          </a>
        </p>
        <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#94a3b8;margin:20px 0 0;">
          You'll get this again after 3 consecutive failed days if it isn't fixed — not on
          every run.
        </p>
      </div>
    </div>
  </body>
</html>`

  const text = `ClubHanger — Alert capture self-check failed

Today's synthetic subscribe → confirm → delete probe of the alert capture chokepoint
failed at the "${opts.step}" step. This is the same path every real alert signup and
confirmation depends on.
${detailText}
Open ${opts.dashboardUrl}

You'll get this again after 3 consecutive failed days if it isn't fixed — not on every run.`

  return { subject, html, text }
}

/**
 * Admin heads-up when the deliverability DNS self-check (`deliverabilityDnsCheck.ts`)
 * finds a genuine failed record (SPF/DKIM/DMARC) on the send domain — a silently
 * broken or human-edited DNS record would tank inbox placement of every digest
 * while every in-app metric stays green. `failingChecks` names only the checks
 * currently in a real `fail` state (a resolver `lookup-error` never appears here —
 * it is not a failure). Same transition-gated cadence as the capture self-check.
 */
export function buildAdminDeliverabilityDnsFailureEmail(opts: {
  domain: string
  failingChecks: string[]
  dashboardUrl: string
}): { subject: string; html: string; text: string } {
  const checksLabel = opts.failingChecks.join(' / ')
  const subject = `⚠️ Deliverability DNS check FAILED (${checksLabel}) for ${opts.domain}`

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <div style="max-width:520px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:28px 24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:20px;font-weight:700;margin:0 0 12px;">Deliverability DNS check failed</h1>
        <p class="ch-text" style="font-size:15px;line-height:1.6;color:#334155;margin:0 0 12px;">
          Today's DNS check for <strong>${escapeHtml(opts.domain)}</strong> found a real, failing
          record: <strong>${escapeHtml(checksLabel)}</strong>. Every alert digest sends from this
          domain — a broken auth record here degrades inbox placement for every subscriber, even
          though in-app send counts stay green.
        </p>
        <p style="margin:0 0 4px;">
          <a href="${escapeAttr(opts.dashboardUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 24px;border-radius:10px;">
            Open /admin/alerts
          </a>
        </p>
        <p class="ch-muted" style="font-size:12px;line-height:1.6;color:#94a3b8;margin:20px 0 0;">
          You'll get this again after 3 consecutive failed days if it isn't fixed — not on
          every run. A resolver timeout never triggers this — only a genuine missing/invalid
          record does.
        </p>
      </div>
    </div>
  </body>
</html>`

  const text = `ClubHanger — Deliverability DNS check failed

Today's DNS check for ${opts.domain} found a real, failing record: ${checksLabel}.
Every alert digest sends from this domain — a broken auth record here degrades inbox
placement for every subscriber, even though in-app send counts stay green.

Open ${opts.dashboardUrl}

You'll get this again after 3 consecutive failed days if it isn't fixed — not on every run.
A resolver timeout never triggers this — only a genuine missing/invalid record does.`

  return { subject, html, text }
}

/**
 * The Monday admin alert-funnel week-over-week summary (GOAL.md: "judge
 * alerts week-over-week"). DB-derived from `getAlertFunnelWeeklySnapshot`.
 * created/confirmed/unsubscribed/paused/bounced all have real timestamps, so
 * each gets an honest WoW delta once its matching `*AtMigrated` flag is true
 * (see supabase/schema.sql's `alerts_unsubscribed_at` /
 * `alerts_paused_bounced_at` blocks) — rendering in the current-totals table
 * only, exactly as before, until then. Internal-only, no unsubscribe link
 * (not a subscriber-facing email).
 */
export function buildAdminAlertFunnelEmail(
  snapshot: AlertFunnelWeeklySnapshot,
  dashboardUrl: string
): { subject: string; html: string; text: string } {
  const weekRange = formatWeekRange(snapshot.weekStart, snapshot.weekEnd)
  const subject = `Alert funnel — ${weekRange}: ${snapshot.createdThisWeek} new, ${snapshot.confirmedThisWeek} confirmed`

  const sourceRowsHtml = snapshot.topSourcesThisWeek.length
    ? snapshot.topSourcesThisWeek
        .map(
          (row) => `
          <tr>
            <td style="padding:6px 10px;border-bottom:1px solid #ece6dc;font-size:13px;color:#334155;">${escapeHtml(row.source)}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #ece6dc;font-size:13px;color:#0f172a;text-align:right;font-weight:600;">${row.createdThisWeek}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #ece6dc;font-size:13px;color:#94a3b8;text-align:right;">${row.createdLastWeek}</td>
          </tr>`
        )
        .join('')
    : `<tr><td colspan="3" style="padding:6px 10px;font-size:13px;color:#94a3b8;">No new alerts this week.</td></tr>`

  const sourceRowsText = snapshot.topSourcesThisWeek.length
    ? snapshot.topSourcesThisWeek.map((row) => `  - ${row.source}: ${row.createdThisWeek} (last week: ${row.createdLastWeek})`).join('\n')
    : '  (no new alerts this week)'

  const migratedNote = snapshot.sourceColumnMigrated
    ? ''
    : `<p class="ch-muted" style="font-size:11px;line-height:1.5;color:#a89f8e;margin:8px 0 0;">Per-source breakdown unavailable — the \`alerts.source\` column isn&rsquo;t migrated live yet.</p>`

  const hasEverVoted = snapshot.digestVotesUpTotal > 0 || snapshot.digestVotesDownTotal > 0
  const digestFeedbackHtml = hasEverVoted
    ? `<tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Digest feedback (👍/👎)</td>
            <td style="padding:4px 0;text-align:right;font-size:18px;font-weight:700;color:#0f172a;">👍 ${snapshot.digestVotesUpThisWeek} / 👎 ${snapshot.digestVotesDownThisWeek}</td>
          </tr>
          <tr><td colspan="2" style="padding:0 0 10px;font-size:12px;color:#94a3b8;text-align:right;">${escapeHtml(formatWeekDelta(snapshot.digestVotesUpThisWeek, snapshot.digestVotesUpLastWeek))} 👍, ${escapeHtml(formatWeekDelta(snapshot.digestVotesDownThisWeek, snapshot.digestVotesDownLastWeek))} 👎</td></tr>`
    : `<tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Digest feedback (👍/👎)</td>
            <td style="padding:4px 0;text-align:right;font-size:13px;color:#94a3b8;">No votes yet</td>
          </tr>`

  const digestFeedbackText = hasEverVoted
    ? `Digest feedback: 👍 ${snapshot.digestVotesUpThisWeek} (${formatWeekDelta(snapshot.digestVotesUpThisWeek, snapshot.digestVotesUpLastWeek)}), 👎 ${snapshot.digestVotesDownThisWeek} (${formatWeekDelta(snapshot.digestVotesDownThisWeek, snapshot.digestVotesDownLastWeek)})\n`
    : `Digest feedback: No votes yet\n`

  const demandGapRowsHtml = snapshot.demandWithNoSupply
    .map(
      (row) => `
          <tr>
            <td style="padding:6px 10px;border-bottom:1px solid #ece6dc;font-size:13px;color:#334155;">${escapeHtml(row.label)}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #ece6dc;font-size:13px;color:#0f172a;text-align:right;font-weight:600;">${row.subscriberCount} waiting · 0 matches</td>
          </tr>`
    )
    .join('')

  const demandGapEmptyMessage =
    snapshot.liveTotal === 0 ? 'No confirmed alerts yet.' : 'Every top search has live matches right now.'

  const demandGapSectionHtml = snapshot.demandWithNoSupply.length
    ? `<table role="presentation" width="100%" style="border-collapse:collapse;margin-bottom:20px;">
          ${demandGapRowsHtml}
        </table>`
    : `<p class="ch-muted" style="font-size:13px;color:#94a3b8;margin:0 0 20px;">${escapeHtml(demandGapEmptyMessage)}</p>`

  const demandGapSectionText = snapshot.demandWithNoSupply.length
    ? snapshot.demandWithNoSupply.map((row) => `  - ${row.label}: ${row.subscriberCount} waiting, 0 matches`).join('\n')
    : `  (${demandGapEmptyMessage})`

  const hasEverEngaged = snapshot.emailOpenedTotal > 0 || snapshot.emailClickedTotal > 0
  const emailEngagementHtml = hasEverEngaged
    ? `<tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Email engagement (opened/clicked)</td>
            <td style="padding:4px 0;text-align:right;font-size:18px;font-weight:700;color:#0f172a;">👀 ${snapshot.emailOpenedThisWeek} / 🖱️ ${snapshot.emailClickedThisWeek}</td>
          </tr>
          <tr><td colspan="2" style="padding:0 0 10px;font-size:12px;color:#94a3b8;text-align:right;">${escapeHtml(formatWeekDelta(snapshot.emailOpenedThisWeek, snapshot.emailOpenedLastWeek))} opens, ${escapeHtml(formatWeekDelta(snapshot.emailClickedThisWeek, snapshot.emailClickedLastWeek))} clicks</td></tr>`
    : `<tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Email engagement (opened/clicked)</td>
            <td style="padding:4px 0;text-align:right;font-size:13px;color:#94a3b8;">No engagement events yet</td>
          </tr>`

  const emailEngagementText = hasEverEngaged
    ? `Email engagement: 👀 ${snapshot.emailOpenedThisWeek} opened (${formatWeekDelta(snapshot.emailOpenedThisWeek, snapshot.emailOpenedLastWeek)}), 🖱️ ${snapshot.emailClickedThisWeek} clicked (${formatWeekDelta(snapshot.emailClickedThisWeek, snapshot.emailClickedLastWeek)})\n`
    : `Email engagement: No engagement events yet\n`

  // Instant-alerts interest — the demand signal accumulating behind the blocked
  // Vercel-cron-tier call. All-time is the ledger that matters for that decision;
  // this-week shows momentum. Honest empty state, never a fabricated 0.
  const hasInstantInterest = snapshot.instantInterestAllTime > 0
  const instantInterestHtml = hasInstantInterest
    ? `<tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Instant-alerts interest (taps)</td>
            <td style="padding:4px 0;text-align:right;font-size:18px;font-weight:700;color:#0f172a;">⚡ ${snapshot.instantInterestThisWeek} this week</td>
          </tr>
          <tr><td colspan="2" style="padding:0 0 10px;font-size:12px;color:#94a3b8;text-align:right;">${snapshot.instantInterestAllTime} all-time</td></tr>`
    : `<tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Instant-alerts interest (taps)</td>
            <td style="padding:4px 0;text-align:right;font-size:13px;color:#94a3b8;">No interest recorded yet</td>
          </tr>`

  const instantInterestText = hasInstantInterest
    ? `Instant-alerts interest: ⚡ ${snapshot.instantInterestThisWeek} this week, ${snapshot.instantInterestAllTime} all-time\n`
    : `Instant-alerts interest: No interest recorded yet\n`

  // Re-permission ("still want these?") lifecycle — did the dormant-subscriber
  // email work? Status breakdown is current-state-only. The cadence-downshift count
  // reads the separate `frequency_changed_at` column (alertFunnelWeekly.ts) — real
  // attribution (only counts a frequency change that postdates the send), three honest
  // states of its own: column not migrated, migrated but zero, migrated with a real count.
  const repermissionEmptyMessage = !snapshot.repermissionSentAtMigrated
    ? 'Not available yet — the `alerts.repermission_sent_at` column isn’t migrated live.'
    : 'No re-permission emails sent yet.'
  const hasRepermissionSends = snapshot.repermissionSentAtMigrated && snapshot.repermissionSentAllTime > 0
  const downgradedCadenceMessage = !snapshot.frequencyChangedAtMigrated
    ? 'cadence-downshift data not available yet — `alerts.frequency_changed_at` isn’t migrated live'
    : `${snapshot.repermissionDowngradedCadenceCount} downshifted cadence since the re-permission email`
  const repermissionHtml = hasRepermissionSends
    ? `<tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Re-permission emails sent</td>
            <td style="padding:4px 0;text-align:right;font-size:18px;font-weight:700;color:#0f172a;">${snapshot.repermissionSentThisWeek} this week</td>
          </tr>
          <tr><td colspan="2" style="padding:0 0 4px;font-size:12px;color:#94a3b8;text-align:right;">${snapshot.repermissionSentAllTime} all-time</td></tr>
          <tr><td colspan="2" style="padding:0 0 4px;font-size:12px;color:#94a3b8;text-align:right;">of those: ${snapshot.repermissionUnsubscribedCount} unsubscribed, ${snapshot.repermissionPausedCount} paused, ${snapshot.repermissionStillLiveCount} still active</td></tr>
          <tr><td colspan="2" style="padding:0 0 10px;font-size:12px;color:#94a3b8;text-align:right;">${escapeHtml(downgradedCadenceMessage)}</td></tr>`
    : `<tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Re-permission emails sent</td>
            <td style="padding:4px 0;text-align:right;font-size:13px;color:#94a3b8;">${escapeHtml(repermissionEmptyMessage)}</td>
          </tr>`

  const repermissionText = hasRepermissionSends
    ? `Re-permission emails sent: ${snapshot.repermissionSentThisWeek} this week, ${snapshot.repermissionSentAllTime} all-time (of those: ${snapshot.repermissionUnsubscribedCount} unsubscribed, ${snapshot.repermissionPausedCount} paused, ${snapshot.repermissionStillLiveCount} still active; ${downgradedCadenceMessage})\n`
    : `Re-permission emails sent: ${repermissionEmptyMessage}\n`

  // "Least relevant listings this week" — the per-sample "Not relevant?" taps
  // rolled up by listing (top by count, with the subscriber-shown title). An
  // empty week is a clean "nothing flagged", not a fabricated row.
  const notRelevantRowsHtml = snapshot.notRelevantListings
    .map(
      (row) => `
          <tr>
            <td style="padding:6px 10px;border-bottom:1px solid #ece6dc;font-size:13px;color:#334155;">${escapeHtml(row.title)}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #ece6dc;font-size:13px;color:#0f172a;text-align:right;font-weight:600;">${row.count} flagged</td>
          </tr>`
    )
    .join('')

  const notRelevantSectionHtml = snapshot.notRelevantListings.length
    ? `<table role="presentation" width="100%" style="border-collapse:collapse;margin-bottom:20px;">
          ${notRelevantRowsHtml}
        </table>`
    : `<p class="ch-muted" style="font-size:13px;color:#94a3b8;margin:0 0 20px;">No listings flagged as off-target this week.</p>`

  const notRelevantSectionText = snapshot.notRelevantListings.length
    ? snapshot.notRelevantListings.map((row) => `  - ${row.title}: ${row.count} flagged`).join('\n')
    : '  (no listings flagged as off-target this week)'

  // "Why people unsubscribe" — the one-tap reason chips on /alerts/status,
  // finally read back. An unmigrated column and a genuinely-empty column both
  // render an honest empty state, distinguished by wording, never a fabricated row.
  const unsubscribeReasonsRowsHtml = snapshot.unsubscribeReasons
    .map(
      (row) => `
          <tr>
            <td style="padding:6px 10px;border-bottom:1px solid #ece6dc;font-size:13px;color:#334155;">${escapeHtml(row.label)}</td>
            <td style="padding:6px 10px;border-bottom:1px solid #ece6dc;font-size:13px;color:#0f172a;text-align:right;font-weight:600;">${row.countThisWeek} this week</td>
            <td style="padding:6px 10px;border-bottom:1px solid #ece6dc;font-size:13px;color:#94a3b8;text-align:right;">${row.countAllTime} all-time</td>
          </tr>`
    )
    .join('')

  const unsubscribeReasonsEmptyMessage = snapshot.unsubscribeReasonColumnMigrated
    ? 'No reasons recorded yet.'
    : 'Not available yet — the `alerts.unsubscribe_reason` column isn’t migrated live.'

  const unsubscribeReasonsSectionHtml = snapshot.unsubscribeReasons.length
    ? `<table role="presentation" width="100%" style="border-collapse:collapse;margin-bottom:20px;">
          ${unsubscribeReasonsRowsHtml}
        </table>`
    : `<p class="ch-muted" style="font-size:13px;color:#94a3b8;margin:0 0 20px;">${escapeHtml(unsubscribeReasonsEmptyMessage)}</p>`

  const unsubscribeReasonsSectionText = snapshot.unsubscribeReasons.length
    ? snapshot.unsubscribeReasons.map((row) => `  - ${row.label}: ${row.countThisWeek} this week, ${row.countAllTime} all-time`).join('\n')
    : `  (${unsubscribeReasonsEmptyMessage})`

  // Cron reliability — lets the human tell a genuinely quiet week apart from a silently
  // broken digest cron. `cronRunsRecorded` is false when `alert_cron_runs` has no rows in
  // the last 14 days at all (table not migrated live yet, or the cron truly hasn't run).
  const cronDaysShort = snapshot.cronRunDaysThisWeek < 7
  const cronReliabilityHtml = snapshot.cronRunsRecorded
    ? `<table role="presentation" width="100%" style="border-collapse:collapse;margin-bottom:20px;">
          <tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Days the cron ran</td>
            <td style="padding:4px 0;text-align:right;font-size:18px;font-weight:700;color:${cronDaysShort ? '#be123c' : '#0f172a'};">${snapshot.cronRunDaysThisWeek}/7</td>
          </tr>
          ${
            cronDaysShort
              ? `<tr><td colspan="2" style="padding:0 0 6px;font-size:12px;color:#be123c;text-align:right;">⚠️ fewer days than expected — check for silent failures</td></tr>`
              : ''
          }
          <tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Emails sent this week</td>
            <td style="padding:4px 0;text-align:right;font-size:18px;font-weight:700;color:#0f172a;">${snapshot.cronEmailsSentThisWeek}</td>
          </tr>
          <tr><td colspan="2" style="padding:0 0 10px;font-size:12px;color:#94a3b8;text-align:right;">${escapeHtml(formatWeekDelta(snapshot.cronEmailsSentThisWeek, snapshot.cronEmailsSentLastWeek))}</td></tr>
          <tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Avg run duration</td>
            <td style="padding:4px 0;text-align:right;font-size:13px;font-weight:600;color:#0f172a;">${snapshot.cronAvgDurationMsThisWeek !== null ? `${Math.round(snapshot.cronAvgDurationMsThisWeek / 1000)}s` : '—'}</td>
          </tr>
          <tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Send failures</td>
            <td style="padding:4px 0;text-align:right;font-size:18px;font-weight:700;color:${snapshot.cronSendFailuresThisWeek > 0 ? '#be123c' : '#0f172a'};">${snapshot.cronSendFailuresThisWeek}</td>
          </tr>
          ${
            snapshot.cronSendFailuresThisWeek > 0
              ? `<tr><td colspan="2" style="padding:0 0 6px;font-size:12px;color:#be123c;text-align:right;">⚠️ real sendEmail errors this week — check the Resend dashboard</td></tr>`
              : ''
          }
        </table>`
    : `<p class="ch-muted" style="font-size:13px;color:#94a3b8;margin:0 0 20px;">No cron run data yet — either the digest cron hasn&rsquo;t run since this log was added, or the <code>alert_cron_runs</code> table isn&rsquo;t migrated live yet.</p>`

  const cronReliabilityText = snapshot.cronRunsRecorded
    ? `Cron reliability: ran ${snapshot.cronRunDaysThisWeek}/7 days${cronDaysShort ? ' (⚠️ fewer than expected — check for silent failures)' : ''}, ${snapshot.cronEmailsSentThisWeek} emails sent (${formatWeekDelta(snapshot.cronEmailsSentThisWeek, snapshot.cronEmailsSentLastWeek)}), avg duration ${snapshot.cronAvgDurationMsThisWeek !== null ? `${Math.round(snapshot.cronAvgDurationMsThisWeek / 1000)}s` : '—'}, ${snapshot.cronSendFailuresThisWeek} send failures${snapshot.cronSendFailuresThisWeek > 0 ? ' (⚠️ check the Resend dashboard)' : ''}`
    : 'Cron reliability: No cron run data yet (table not migrated or cron hasn’t run)'

  // Capture-funnel self-check — a daily synthetic subscribe→confirm→delete probe
  // (alertCaptureSelfCheck.ts) against the real chokepoint, so a broken deploy or
  // schema drift shows up here the same day rather than as an unexplained quiet week.
  // Three honest states: column not migrated, migrated + PASS, migrated + FAILED at
  // the specific step — never a fabricated pass.
  const selfCheckMessage = !snapshot.captureSelfCheckMigrated
    ? 'Not available yet — the `alert_cron_runs.self_check_ok` column isn’t migrated live.'
    : snapshot.captureSelfCheckLastOk
      ? `PASS (${snapshot.captureSelfCheckFailuresLast7} of last ${snapshot.captureSelfCheckRunsConsidered} runs failed)`
      : `FAILED at ${snapshot.captureSelfCheckLastStep ?? 'unknown step'} (${snapshot.captureSelfCheckFailuresLast7} of last ${snapshot.captureSelfCheckRunsConsidered} runs failed)`
  const selfCheckFailing = snapshot.captureSelfCheckMigrated && snapshot.captureSelfCheckLastOk === false
  const selfCheckHtml = `<p class="ch-text" style="font-size:12px;font-weight:600;color:#64748b;margin:20px 0 6px;text-transform:uppercase;letter-spacing:0.03em;">Capture self-check</p>
        <p style="font-size:13px;margin:0 0 20px;color:${selfCheckFailing ? '#be123c' : '#334155'};">${selfCheckFailing ? '⚠️ ' : ''}${escapeHtml(selfCheckMessage)}</p>`
  const selfCheckText = `Capture self-check: ${selfCheckMessage}`

  const html = `<!doctype html>
<html>
  <head>${emailColorSchemeHead()}</head>
  <body class="ch-body" style="margin:0;background:#faf7f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    ${preheaderHtml(`${snapshot.createdThisWeek} new alert signups, ${snapshot.confirmedThisWeek} confirmed this week.`)}
    <div style="max-width:560px;margin:0 auto;padding:32px 20px;">
      <p class="ch-brand" style="margin:0 0 20px;font-size:15px;font-weight:700;letter-spacing:-0.01em;color:#0284c7;">ClubHanger — admin</p>
      <div class="ch-card" style="background:#ffffff;border:1px solid #ece6dc;border-radius:16px;padding:24px;box-shadow:0 1px 2px rgba(31,24,12,0.04),0 4px 12px rgba(31,24,12,0.06);">
        <h1 class="ch-heading" style="font-size:19px;font-weight:700;margin:0 0 4px;">Alert funnel — ${escapeHtml(weekRange)}</h1>
        <p class="ch-muted" style="font-size:12px;color:#a89f8e;margin:0 0 20px;">Week-over-week, computed from the \`alerts\` table.</p>

        <table role="presentation" width="100%" style="border-collapse:collapse;margin-bottom:18px;">
          <tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">New signups</td>
            <td style="padding:4px 0;text-align:right;font-size:18px;font-weight:700;color:#0f172a;">${snapshot.createdThisWeek}</td>
          </tr>
          <tr><td colspan="2" style="padding:0 0 10px;font-size:12px;color:#94a3b8;text-align:right;">${escapeHtml(formatWeekDelta(snapshot.createdThisWeek, snapshot.createdLastWeek))}</td></tr>
          <tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Confirmed (double opt-in)</td>
            <td style="padding:4px 0;text-align:right;font-size:18px;font-weight:700;color:#0f172a;">${snapshot.confirmedThisWeek}</td>
          </tr>
          <tr><td colspan="2" style="padding:0 0 10px;font-size:12px;color:#94a3b8;text-align:right;">${escapeHtml(formatWeekDelta(snapshot.confirmedThisWeek, snapshot.confirmedLastWeek))}</td></tr>
          ${
            snapshot.unsubscribedAtMigrated
              ? `<tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Unsubscribed</td>
            <td style="padding:4px 0;text-align:right;font-size:18px;font-weight:700;color:#0f172a;">${snapshot.unsubscribedThisWeek}</td>
          </tr>
          <tr><td colspan="2" style="padding:0 0 10px;font-size:12px;color:#94a3b8;text-align:right;">${escapeHtml(formatWeekDelta(snapshot.unsubscribedThisWeek, snapshot.unsubscribedLastWeek))}</td></tr>`
              : ''
          }
          ${
            snapshot.pausedAtMigrated
              ? `<tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Paused</td>
            <td style="padding:4px 0;text-align:right;font-size:18px;font-weight:700;color:#0f172a;">${snapshot.pausedThisWeek}</td>
          </tr>
          <tr><td colspan="2" style="padding:0 0 10px;font-size:12px;color:#94a3b8;text-align:right;">${escapeHtml(formatWeekDelta(snapshot.pausedThisWeek, snapshot.pausedLastWeek))}</td></tr>`
              : ''
          }
          ${
            snapshot.bouncedAtMigrated
              ? `<tr>
            <td style="padding:4px 0;font-size:14px;color:#334155;">Bounced</td>
            <td style="padding:4px 0;text-align:right;font-size:18px;font-weight:700;color:#0f172a;">${snapshot.bouncedThisWeek}</td>
          </tr>
          <tr><td colspan="2" style="padding:0 0 10px;font-size:12px;color:#94a3b8;text-align:right;">${escapeHtml(formatWeekDelta(snapshot.bouncedThisWeek, snapshot.bouncedLastWeek))}</td></tr>`
              : ''
          }
          ${digestFeedbackHtml}
          ${emailEngagementHtml}
          ${instantInterestHtml}
          ${repermissionHtml}
        </table>

        <p class="ch-text" style="font-size:12px;font-weight:600;color:#64748b;margin:0 0 6px;text-transform:uppercase;letter-spacing:0.03em;">Current totals (not weekly)</p>
        <table role="presentation" width="100%" style="border-collapse:collapse;margin-bottom:20px;">
          <tr>
            <td style="padding:3px 0;font-size:13px;color:#334155;">Live (active + confirmed)</td>
            <td style="padding:3px 0;text-align:right;font-size:13px;font-weight:600;color:#0f172a;">${snapshot.liveTotal}</td>
          </tr>
          <tr>
            <td style="padding:3px 0;font-size:13px;color:#334155;">Pending confirmation</td>
            <td style="padding:3px 0;text-align:right;font-size:13px;font-weight:600;color:#0f172a;">${snapshot.pendingTotal}</td>
          </tr>
          <tr>
            <td style="padding:3px 0;font-size:13px;color:#334155;">Paused</td>
            <td style="padding:3px 0;text-align:right;font-size:13px;font-weight:600;color:#0f172a;">${snapshot.pausedTotal}</td>
          </tr>
          <tr>
            <td style="padding:3px 0;font-size:13px;color:#334155;">Unsubscribed</td>
            <td style="padding:3px 0;text-align:right;font-size:13px;font-weight:600;color:#0f172a;">${snapshot.unsubscribedTotal}</td>
          </tr>
          <tr>
            <td style="padding:3px 0;font-size:13px;color:#334155;">Bounced</td>
            <td style="padding:3px 0;text-align:right;font-size:13px;font-weight:600;color:#0f172a;">${snapshot.bouncedTotal}</td>
          </tr>
        </table>

        <p class="ch-text" style="font-size:12px;font-weight:600;color:#64748b;margin:0 0 6px;text-transform:uppercase;letter-spacing:0.03em;">Top sources this week</p>
        <table role="presentation" width="100%" style="border-collapse:collapse;">
          <tr>
            <td style="padding:4px 10px 4px 0;font-size:11px;color:#94a3b8;text-transform:uppercase;letter-spacing:0.03em;">Source</td>
            <td style="padding:4px 10px;font-size:11px;color:#94a3b8;text-align:right;text-transform:uppercase;letter-spacing:0.03em;">This week</td>
            <td style="padding:4px 10px;font-size:11px;color:#94a3b8;text-align:right;text-transform:uppercase;letter-spacing:0.03em;">Last week</td>
          </tr>
          ${sourceRowsHtml}
        </table>
        ${migratedNote}

        <p class="ch-text" style="font-size:12px;font-weight:600;color:#64748b;margin:20px 0 6px;text-transform:uppercase;letter-spacing:0.03em;">Demand with no supply</p>
        ${demandGapSectionHtml}

        <p class="ch-text" style="font-size:12px;font-weight:600;color:#64748b;margin:20px 0 6px;text-transform:uppercase;letter-spacing:0.03em;">Least relevant listings this week</p>
        ${notRelevantSectionHtml}

        <p class="ch-text" style="font-size:12px;font-weight:600;color:#64748b;margin:20px 0 6px;text-transform:uppercase;letter-spacing:0.03em;">Why people unsubscribe</p>
        ${unsubscribeReasonsSectionHtml}

        <p class="ch-text" style="font-size:12px;font-weight:600;color:#64748b;margin:20px 0 6px;text-transform:uppercase;letter-spacing:0.03em;">Cron reliability</p>
        ${cronReliabilityHtml}

        ${selfCheckHtml}

        <p style="margin:20px 0 0;">
          <a href="${escapeAttr(dashboardUrl)}"
             style="display:inline-block;background:#0284c7;color:#ffffff;text-decoration:none;font-weight:600;font-size:14px;padding:10px 20px;border-radius:10px;">
            Open full dashboard
          </a>
        </p>
      </div>
    </div>
  </body>
</html>`

  const text = `Alert funnel — ${weekRange}

New signups: ${snapshot.createdThisWeek} (${formatWeekDelta(snapshot.createdThisWeek, snapshot.createdLastWeek)})
Confirmed: ${snapshot.confirmedThisWeek} (${formatWeekDelta(snapshot.confirmedThisWeek, snapshot.confirmedLastWeek)})
${snapshot.unsubscribedAtMigrated ? `Unsubscribed: ${snapshot.unsubscribedThisWeek} (${formatWeekDelta(snapshot.unsubscribedThisWeek, snapshot.unsubscribedLastWeek)})\n` : ''}${snapshot.pausedAtMigrated ? `Paused: ${snapshot.pausedThisWeek} (${formatWeekDelta(snapshot.pausedThisWeek, snapshot.pausedLastWeek)})\n` : ''}${snapshot.bouncedAtMigrated ? `Bounced: ${snapshot.bouncedThisWeek} (${formatWeekDelta(snapshot.bouncedThisWeek, snapshot.bouncedLastWeek)})\n` : ''}${digestFeedbackText}${emailEngagementText}${instantInterestText}${repermissionText}
Current totals (not weekly):
  Live: ${snapshot.liveTotal}
  Pending confirmation: ${snapshot.pendingTotal}
  Paused: ${snapshot.pausedTotal}
  Unsubscribed: ${snapshot.unsubscribedTotal}
  Bounced: ${snapshot.bouncedTotal}

Top sources this week:
${sourceRowsText}

Demand with no supply:
${demandGapSectionText}

Least relevant listings this week:
${notRelevantSectionText}

Why people unsubscribe:
${unsubscribeReasonsSectionText}

${cronReliabilityText}

${selfCheckText}

Full dashboard: ${dashboardUrl}`

  return { subject, html, text }
}

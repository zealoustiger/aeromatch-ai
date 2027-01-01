import type { Metadata } from 'next'
import Link from 'next/link'
import { CheckCircle2, Bell, BellOff, AlertCircle, MailOpen, Moon, ThumbsUp, ThumbsDown } from 'lucide-react'
import UnsubscribeRecover from '@/components/UnsubscribeRecover'
import AlertCrossSell from '@/components/AlertCrossSell'
import AlertStatusTracker from '@/components/AlertStatusTracker'
import SnoozeUndo from '@/components/SnoozeUndo'
import { getCrossSellSuggestion } from '@/lib/alertCrossSell'
import { createAdminClient } from '@/lib/supabase-admin'
import { normalizeFrequency, type AlertFrequency } from '@/lib/alertFrequency'
import { formatResumeDate } from '@/lib/alertSnooze'
import { getAlertMatchCount, getNarrowSuggestions } from '@/lib/alertMatchCounts'
import { isListingWatchPath } from '@/lib/alertWatchStatus'
import { parseAlertTokens } from '@/lib/alertTokenList'
import { FROM_PAGE_FIELD } from '@/lib/unsubscribeRequest'
import NarrowAlertNudge from '@/components/NarrowAlertNudge'

// Landing page for the double-opt-in confirm / unsubscribe routes. Utility page,
// NOT an SEO surface — keep it out of the index and the sitemap.
export const metadata: Metadata = {
  title: 'Alert preferences',
  description: 'Manage your ClubHanger new-listing alert preferences.',
  robots: { index: false, follow: false },
}

type SearchParams = Record<string, string | string[] | undefined>

const STATES = {
  confirmed: {
    icon: CheckCircle2,
    tint: 'text-emerald-600',
    ring: 'bg-emerald-50',
    title: "You're all set",
    body: "Your email is confirmed. We'll send you an alert whenever a new aircraft that matches lands on ClubHanger — and nothing else.",
  },
  unsubscribe: {
    icon: BellOff,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Unsubscribe from these emails?',
    body: "Nothing has changed yet. Tap the button to stop getting these alert emails.",
  },
  'match-unsubscribe': {
    icon: BellOff,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Stop match emails?',
    body: "Tap the button and we'll stop emailing you about matches for your posts. Your posts stay up.",
  },
  'confirm-snooze': {
    icon: Moon,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Snooze for 30 days?',
    body: 'Nothing has changed yet. Tap the button to pause these alert emails for 30 days. They start again on their own.',
  },
  'confirm-weekly': {
    icon: MailOpen,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Switch to weekly emails?',
    body: 'Nothing has changed yet. Tap the button to get these alerts at most once a week.',
  },
  'confirm-monthly': {
    icon: MailOpen,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Switch to monthly emails?',
    body: 'Nothing has changed yet. Tap the button to get these alerts at most once a month.',
  },
  'confirm-daily': {
    icon: MailOpen,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Switch to daily emails?',
    body: 'Nothing has changed yet. Tap the button to check for new matches once a day.',
  },
  'confirm-step': {
    icon: MailOpen,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Get fewer emails?',
    body: 'Nothing has changed yet. Tap the button and daily alerts become weekly, and weekly alerts become monthly.',
  },
  'confirm-watch': {
    icon: Bell,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Watch this listing?',
    body: "Nothing has changed yet. Tap the button and we'll email you if its price drops or it's no longer available.",
  },
  'confirm-alert': {
    icon: Bell,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Add this alert?',
    body: "Nothing has changed yet. Tap the button and we'll email you about new matches for this search too.",
  },
  'confirm-vote-up': {
    icon: ThumbsUp,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Was this email useful?',
    body: "Tap the button to tell us it was. Nothing is recorded until you do.",
  },
  'confirm-vote-down': {
    icon: ThumbsDown,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Did this email miss the mark?',
    body: "Tap the button to tell us it wasn't useful. Nothing is recorded until you do.",
  },
  'confirm-not-relevant': {
    icon: ThumbsDown,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Not relevant to you?',
    body: "Tap the button to tell us this listing wasn't a good match. Nothing is recorded until you do.",
  },
  'confirm-email-change': {
    icon: MailOpen,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Use this address for your alerts?',
    body: "Nothing has changed yet. Tap the button to send all of your ClubHanger alerts to this address.",
  },
  unsubscribed: {
    icon: BellOff,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'You have been unsubscribed',
    body: "You won't receive any more alert emails for this subscription. You can sign up again anytime from any aircraft page.",
  },
  weekly: {
    icon: MailOpen,
    tint: 'text-emerald-600',
    ring: 'bg-emerald-50',
    title: "You're on weekly emails now",
    body: "This alert will email you at most once a week instead of daily — same matches, fewer emails. You're still subscribed, nothing else changed.",
  },
  daily: {
    icon: MailOpen,
    tint: 'text-emerald-600',
    ring: 'bg-emerald-50',
    title: "You're on daily emails now",
    body: "This alert will check for new matches once a day instead of once a week — same alert, sooner. You're still subscribed, nothing else changed.",
  },
  monthly: {
    icon: MailOpen,
    tint: 'text-emerald-600',
    ring: 'bg-emerald-50',
    title: "You're on monthly emails now",
    body: "This alert will email you at most once a month instead of weekly — far less often, same matches. You're still subscribed, nothing else changed.",
  },
  fewer: {
    icon: MailOpen,
    tint: 'text-emerald-600',
    ring: 'bg-emerald-50',
    title: "You're on fewer emails now",
    body: "Every alert covered by this link just stepped down to a lighter cadence — same matches, less often. You're still subscribed, nothing else changed.",
  },
  snoozed: {
    icon: Moon,
    tint: 'text-emerald-600',
    ring: 'bg-emerald-50',
    title: "You're snoozed for 30 days",
    body: "This alert is paused for 30 days — we'll pick back up automatically, no need to come back and resume it yourself.",
  },
  'match-off': {
    icon: BellOff,
    tint: 'text-slate-500',
    ring: 'bg-slate-100',
    title: 'Match emails are off',
    body: "We won't email you about matches for your posts anymore. Your posts stay up, and you can turn these emails back on from My Listings.",
  },
  invalid: {
    icon: AlertCircle,
    tint: 'text-amber-600',
    ring: 'bg-amber-50',
    title: 'This link is no longer valid',
    body: "That confirmation or unsubscribe link has expired or was already used. If you meant to manage alerts, you can sign up again from any aircraft page.",
  },
  cross_sell_added: {
    icon: CheckCircle2,
    tint: 'text-emerald-600',
    ring: 'bg-emerald-50',
    title: "You're all set",
    body: "You're now also getting alerts for that too — no extra sign-up needed.",
  },
  email_changed: {
    icon: CheckCircle2,
    tint: 'text-emerald-600',
    ring: 'bg-emerald-50',
    title: 'Your alerts email is updated',
    body: 'All of your ClubHanger alerts now go to the new address.',
  },
  digest_feedback_up: {
    icon: ThumbsUp,
    tint: 'text-emerald-600',
    ring: 'bg-emerald-50',
    title: 'Thanks for the feedback!',
    body: "Glad that digest was useful — we'll keep sending real matches, nothing else.",
  },
  digest_feedback_down: {
    icon: ThumbsDown,
    tint: 'text-amber-600',
    ring: 'bg-amber-50',
    title: "Thanks — we'll do better",
    body: 'Sorry that digest missed the mark. You can switch to fewer emails, pause, or fine-tune exactly what you get anytime.',
  },
  digest_listing_feedback: {
    icon: ThumbsDown,
    tint: 'text-amber-600',
    ring: 'bg-amber-50',
    title: 'Thanks — noted!',
    body: "Noted — that alone won't change what's in future emails, but you can tune exactly what you get below.",
  },
} as const

type StateKey = keyof typeof STATES

// Email links that change something land on one of these first: a page whose
// button makes the change. Email scanners open links, but don't tap buttons.
// `carry` names the other query params the button has to send on.
const CONFIRM: Partial<Record<StateKey, { action: string; label: string; carry?: string[] }>> = {
  unsubscribe: { action: '/api/alerts/unsubscribe', label: 'Unsubscribe' },
  'match-unsubscribe': { action: '/api/match-emails/unsubscribe', label: 'Stop match emails' },
  'confirm-snooze': { action: '/api/alerts/snooze', label: 'Snooze for 30 days' },
  'confirm-weekly': { action: '/api/alerts/frequency?dir=weekly', label: 'Switch to weekly' },
  'confirm-monthly': { action: '/api/alerts/frequency?dir=monthly', label: 'Switch to monthly' },
  'confirm-daily': { action: '/api/alerts/frequency?dir=daily', label: 'Switch to daily' },
  'confirm-step': { action: '/api/alerts/frequency?dir=step', label: 'Get fewer emails' },
  'confirm-watch': { action: '/api/alerts/digest-cross-sell', label: 'Watch this listing', carry: ['path', 'context', 'source'] },
  'confirm-alert': { action: '/api/alerts/digest-cross-sell', label: 'Add this alert', carry: ['path', 'context', 'source'] },
  'confirm-vote-up': { action: '/api/alerts/digest-feedback?vote=up', label: 'Yes, it was useful' },
  'confirm-vote-down': { action: '/api/alerts/digest-feedback?vote=down', label: 'It was not useful' },
  'confirm-not-relevant': { action: '/api/alerts/digest-feedback', label: 'Not relevant', carry: ['listing', 'type', 'title'] },
  'confirm-email-change': { action: '/api/alerts/confirm-email-change', label: 'Use this address' },
}

function resolveState(raw: string | string[] | undefined): StateKey {
  const v = Array.isArray(raw) ? raw[0] : raw
  return v && Object.hasOwn(STATES, v) ? (v as StateKey) : 'invalid'
}

export default async function AlertStatusPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>
}) {
  const params = await searchParams
  const key = resolveState(params.state)
  const { icon: Icon, tint, ring, title, body } = STATES[key]
  const confirm = CONFIRM[key]
  const rawToken = params.token
  const token = Array.isArray(rawToken) ? rawToken[0] : rawToken
  const rawContext = params.context
  const crossSellContext = Array.isArray(rawContext) ? rawContext[0] : rawContext
  const rawCrossSellSource = params.source
  const crossSellSource = Array.isArray(rawCrossSellSource) ? rawCrossSellSource[0] : rawCrossSellSource
  const confirmQuery = new URLSearchParams({ token: token ?? '' })
  for (const name of confirm?.carry ?? []) {
    const raw = params[name]
    confirmQuery.set(name, (Array.isArray(raw) ? raw[0] : raw) ?? '')
  }
  // What a "watch", "add alert" or "not relevant" button is about.
  const confirmSubject = confirmQuery.get('context') || confirmQuery.get('title')
  const rawNewEmail = params.newEmail
  const emailChangedTo = Array.isArray(rawNewEmail) ? rawNewEmail[0] : rawNewEmail

  // Post-confirmation cross-sell: look up the just-confirmed alert's source_path
  // (admin client — anon has no SELECT on `alerts`, it holds PII) and offer a
  // one-click counterpart suggestion (aircraft ↔ partnerships for the same make).
  // Never shown outside the confirmed state; null when no suggestion applies.
  // Also grabs unsubscribe_token here — that's the token `/alerts/manage`
  // authenticates with, distinct from the `confirm_token` this page's own
  // `token` param carries.
  let crossSell = null as Awaited<ReturnType<typeof getCrossSellSuggestion>>
  let manageToken: string | null = null
  let confirmedBody: string | null = null
  let confirmedSourcePath: string | null = null
  let confirmedMatchCount: Awaited<ReturnType<typeof getAlertMatchCount>> = null
  if (key === 'confirmed' && token) {
    const admin = createAdminClient()
    let cols = ['source_path', 'unsubscribe_token', 'frequency']
    let { data, error } = (await admin
      .from('alerts')
      .select(cols.join(', '))
      .eq('confirm_token', token)
      .eq('status', 'confirmed')
      .maybeSingle()) as unknown as {
      data: { source_path: string | null; unsubscribe_token: string | null; frequency?: string } | null
      error: { message: string } | null
    }
    // `frequency` may not be migrated live yet — same graceful-degrade retry
    // precedent as `/alerts/manage`'s fetchAlertsForEmail.
    if (error?.message?.includes('frequency')) {
      cols = cols.filter((c) => c !== 'frequency')
      ;({ data, error } = (await admin
        .from('alerts')
        .select(cols.join(', '))
        .eq('confirm_token', token)
        .eq('status', 'confirmed')
        .maybeSingle()) as unknown as {
        data: { source_path: string | null; unsubscribe_token: string | null } | null
        error: { message: string } | null
      })
    }
    crossSell = await getCrossSellSuggestion(data?.source_path ?? null)
    manageToken = data?.unsubscribe_token ?? null
    confirmedSourcePath = data?.source_path ?? null

    // "What happens next": name the alert's real cadence + live match count
    // instead of the generic static copy, when the data's genuinely available.
    if (data?.source_path) {
      const cadence = normalizeFrequency((data as { frequency?: string }).frequency)
      const match = await getAlertMatchCount(data.source_path)
      confirmedMatchCount = match
      const cadenceLabel = cadence === 'daily' ? 'a daily digest' : cadence === 'monthly' ? 'a monthly digest' : 'a weekly digest'
      let sentence = `You're confirmed — we'll send ${cadenceLabel} whenever there's a new match, and nothing else.`
      if (match) {
        const nounLabel = match.noun === 'pilot' ? (match.count === 1 ? 'pilot matches' : 'pilots match') : (match.count === 1 ? 'listing matches' : 'listings match')
        sentence += match.count > 0
          ? ` ${match.count} ${nounLabel} right now — you'll hear about the next one too.`
          : ` None match right now — you'll be first to know when one does.`
      }
      confirmedBody = sentence
    }
  }

  // The recovery box's "Switch to weekly instead" option only makes sense if AT
  // LEAST ONE covered alert was firing daily — for a weekly (or not-yet-migrated)
  // alert, the resulting cadence would be identical to what it already was.
  // Same logic for "Switch to monthly instead": only offered if at least one
  // covered alert isn't already monthly. `token` is the same value the
  // unsubscribe link forwards here — usually one alert's `unsubscribe_token`,
  // but a combined-digest unsubscribe forwards every covered alert's token
  // comma-separated, so this looks up ALL of them (not just one) to compute an
  // honest recovery-box count + cadence.
  let unsubFrequency: AlertFrequency = 'weekly'
  let unsubHasNonMonthly = false
  let unsubSourcePath: string | null = null
  let unsubCount = 0
  if (key === 'unsubscribed' && token) {
    const tokens = parseAlertTokens(token)
    const admin = createAdminClient()
    let cols = ['frequency', 'source_path']
    let { data, error } = (await admin
      .from('alerts')
      .select(cols.join(', '))
      .in('unsubscribe_token', tokens)) as unknown as {
      data: { frequency?: string; source_path: string | null }[] | null
      error: { message: string } | null
    }
    // `frequency` may not be migrated live yet — same graceful-degrade retry
    // precedent as the `confirmed` branch above / `/alerts/manage`'s fetchAlertsForEmail.
    if (error?.message?.includes('frequency')) {
      cols = cols.filter((c) => c !== 'frequency')
      ;({ data, error } = (await admin
        .from('alerts')
        .select(cols.join(', '))
        .in('unsubscribe_token', tokens)) as unknown as {
        data: { frequency?: string; source_path: string | null }[] | null
        error: { message: string } | null
      })
    }
    if (!error && data) {
      unsubCount = data.length
      unsubFrequency = data.some((row) => normalizeFrequency(row.frequency) === 'daily') ? 'daily' : 'weekly'
      unsubHasNonMonthly = data.some((row) => normalizeFrequency(row.frequency) !== 'monthly')
      unsubSourcePath = data[0]?.source_path ?? null
    }
  }

  // Real resume date for the "snoozed" landing state — never fabricate one.
  // `token` may cover several alerts (a combined-digest snooze link); they're
  // all snoozed together by the same click, so any one row's `paused_until`
  // is representative. `paused_until` may not be migrated live yet, in which
  // case this stays null and the generic STATES.snoozed copy is used instead.
  let snoozeResumeDate: string | null = null
  if (key === 'snoozed' && token) {
    const tokens = parseAlertTokens(token)
    const admin = createAdminClient()
    const { data, error } = (await admin
      .from('alerts')
      .select('paused_until')
      .in('unsubscribe_token', tokens)
      .limit(1)
      .maybeSingle()) as unknown as { data: { paused_until: string | null } | null; error: { message: string } | null }
    if (!error && data) snoozeResumeDate = formatResumeDate(data.paused_until)
  }

  // Honest digest-👎 landing (GOAL.md: never fabricate a "we'll act on this"
  // claim) — resolve the one real alert this vote's token belongs to (same
  // `.eq('unsubscribe_token', token)` lookup the digest-feedback route itself
  // already does) so this page can offer real, count-verified narrowing
  // suggestions and a direct deep link into that alert's own Edit/mode/
  // frequency controls, instead of a generic "Manage your alerts" link.
  let feedbackAlertId: string | null = null
  let feedbackSuggestions: Awaited<ReturnType<typeof getNarrowSuggestions>> = []
  let feedbackFrequency: AlertFrequency = 'weekly'
  if ((key === 'digest_listing_feedback' || key === 'digest_feedback_down') && token) {
    const admin = createAdminClient()
    let cols = ['id', 'source_path', 'frequency']
    let { data, error } = (await admin
      .from('alerts')
      .select(cols.join(', '))
      .eq('unsubscribe_token', token)
      .maybeSingle()) as unknown as {
      data: { id: string; source_path: string | null; frequency?: string } | null
      error: { message: string } | null
    }
    // `frequency` may not be migrated live yet — same graceful-degrade retry
    // precedent as the `confirmed`/`unsubscribed` branches above.
    if (error?.message?.includes('frequency')) {
      cols = cols.filter((c) => c !== 'frequency')
      ;({ data, error } = (await admin
        .from('alerts')
        .select(cols.join(', '))
        .eq('unsubscribe_token', token)
        .maybeSingle()) as unknown as {
        data: { id: string; source_path: string | null } | null
        error: { message: string } | null
      })
    }
    if (!error && data) {
      feedbackAlertId = data.id
      feedbackFrequency = normalizeFrequency((data as { frequency?: string }).frequency)
      const match = await getAlertMatchCount(data.source_path)
      if (match) feedbackSuggestions = await getNarrowSuggestions(data.source_path, match.count)
    }
  }

  return (
    <div className="ch-surface min-h-screen">
      <main className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-center justify-center px-4 py-16 text-center sm:px-6">
        <div className="ch-panel w-full px-6 py-10 sm:px-10">
          <div className={`mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-2xl ${ring}`}>
            <Icon className={`h-8 w-8 ${tint}`} />
          </div>
          <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
          <p className="mt-3 text-base leading-relaxed text-slate-600">
            {key === 'cross_sell_added' && crossSellContext
              ? `You're now also getting alerts for ${crossSellContext} — no extra sign-up needed.`
              : key === 'email_changed' && emailChangedTo
                ? `All of your ClubHanger alerts now go to ${emailChangedTo}.`
                : key === 'snoozed' && snoozeResumeDate
                  ? `This alert is paused until ${snoozeResumeDate} — we'll pick back up automatically then, no need to come back and resume it yourself.`
                  : confirmedBody ?? body}
          </p>
          {confirmSubject && (
            <p className="mt-3 text-base font-semibold text-slate-900">{confirmSubject}</p>
          )}
          {confirm && token && (
            <form
              method="post"
              action={`${confirm.action}${confirm.action.includes('?') ? '&' : '?'}${confirmQuery}`}
              className="mt-6"
            >
              <input type="hidden" name={FROM_PAGE_FIELD} value="1" />
              <button
                type="submit"
                className="min-h-11 w-full rounded-lg bg-slate-900 px-5 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 sm:w-auto"
              >
                {confirm.label}
              </button>
            </form>
          )}
          {/* These two carry a token that doesn't open /alerts/manage. */}
          {confirm && key !== 'match-unsubscribe' && key !== 'confirm-email-change' && token && (
            <p className="mt-4 text-sm text-slate-500">
              <Link
                href={`/alerts/manage?token=${parseAlertTokens(token)[0] ?? token}`}
                className="font-medium text-sky-600 hover:text-sky-700"
              >
                {key === 'unsubscribe' ? 'Change how often you get them instead' : 'Manage your alerts'}
              </Link>
            </p>
          )}
          {key === 'confirmed' && confirmedSourcePath && confirmedMatchCount && confirmedMatchCount.count > 0 && (
            <p className="mt-2">
              <Link href={confirmedSourcePath} className="font-medium text-sky-600 hover:text-sky-700">
                See the {confirmedMatchCount.count}{' '}
                {confirmedMatchCount.noun === 'pilot'
                  ? confirmedMatchCount.count === 1 ? 'matching pilot' : 'matching pilots'
                  : confirmedMatchCount.count === 1 ? 'matching listing' : 'matching listings'}{' '}
                →
              </Link>
            </p>
          )}
          {key === 'confirmed' && confirmedSourcePath && !confirmedMatchCount && isListingWatchPath(confirmedSourcePath) && (
            <p className="mt-2">
              <Link href={confirmedSourcePath} className="font-medium text-sky-600 hover:text-sky-700">
                See this listing →
              </Link>
            </p>
          )}
          {key === 'confirmed' && token && (
            <AlertStatusTracker event="alert_confirmed" token={token} sourcePath={confirmedSourcePath} />
          )}
          {key === 'unsubscribed' && token && (
            <AlertStatusTracker event="alert_unsubscribed" token={token} sourcePath={unsubSourcePath} />
          )}
          {key === 'cross_sell_added' && token && (
            <AlertStatusTracker
              event="alert_subscribed"
              token={token}
              context={crossSellContext}
              source={crossSellSource || 'digest_cross_sell'}
            />
          )}
          {key === 'unsubscribed' && token && (
            <UnsubscribeRecover
              token={token}
              showWeeklyOption={unsubFrequency === 'daily'}
              showMonthlyOption={unsubHasNonMonthly}
              alertCount={Math.max(unsubCount, 1)}
              sourcePath={unsubSourcePath}
            />
          )}
          {key === 'confirmed' && token && crossSell && (
            <AlertCrossSell originalToken={token} suggestion={crossSell} />
          )}
          {key === 'confirmed' && manageToken && (
            <p className="mt-4 text-sm text-slate-500">
              <Link href={`/alerts/manage?token=${manageToken}`} className="font-medium text-sky-600 hover:text-sky-700">
                Manage your alerts
              </Link>
            </p>
          )}
          {key === 'weekly' && token && (
            <p className="mt-4 text-sm text-slate-500">
              <Link href={`/alerts/manage?token=${token}`} className="font-medium text-sky-600 hover:text-sky-700">
                Manage your alerts
              </Link>
            </p>
          )}
          {key === 'daily' && token && (
            <p className="mt-4 text-sm text-slate-500">
              <Link href={`/alerts/manage?token=${token}`} className="font-medium text-sky-600 hover:text-sky-700">
                Manage your alerts
              </Link>
            </p>
          )}
          {key === 'monthly' && token && (
            <p className="mt-4 text-sm text-slate-500">
              <Link href={`/alerts/manage?token=${token}`} className="font-medium text-sky-600 hover:text-sky-700">
                Manage your alerts
              </Link>
            </p>
          )}
          {key === 'fewer' && token && (
            <p className="mt-4 text-sm text-slate-500">
              {/* `token` may be a combined digest's comma-joined list — any
                  one alert's token resolves the whole email on /alerts/manage
                  (same precedent as the cron's own `firstToken` manageUrl). */}
              <Link
                href={`/alerts/manage?token=${parseAlertTokens(token)[0] ?? token}`}
                className="font-medium text-sky-600 hover:text-sky-700"
              >
                Manage your alerts
              </Link>
            </p>
          )}
          {key === 'snoozed' && token && <SnoozeUndo token={token} />}
          {key === 'snoozed' && token && (
            <p className="mt-4 text-sm text-slate-500">
              {/* `token` may be a combined digest's comma-joined list — same
                  precedent as the 'fewer' state's manage link above. */}
              <Link
                href={`/alerts/manage?token=${parseAlertTokens(token)[0] ?? token}`}
                className="font-medium text-sky-600 hover:text-sky-700"
              >
                Manage your alerts
              </Link>
            </p>
          )}
          {key === 'cross_sell_added' && token && (
            <p className="mt-4 text-sm text-slate-500">
              <Link href={`/alerts/manage?token=${token}`} className="font-medium text-sky-600 hover:text-sky-700">
                Manage your alerts
              </Link>
            </p>
          )}
          {key === 'email_changed' && token && (
            <p className="mt-4 text-sm text-slate-500">
              <Link href={`/alerts/manage?token=${token}`} className="font-medium text-sky-600 hover:text-sky-700">
                Manage your alerts
              </Link>
            </p>
          )}
          {(key === 'digest_feedback_down' || key === 'digest_listing_feedback') && feedbackAlertId && (
            <div className="mt-2 flex justify-center">
              <NarrowAlertNudge
                id={feedbackAlertId}
                token={token}
                suggestions={feedbackSuggestions}
                frequency={feedbackFrequency}
              />
            </div>
          )}
          {key === 'digest_feedback_down' && token && (
            <p className="mt-4 text-sm text-slate-500">
              <Link
                href={feedbackAlertId ? `/alerts/manage?token=${token}&edit=${feedbackAlertId}#alert-${feedbackAlertId}` : `/alerts/manage?token=${token}`}
                className="font-medium text-sky-600 hover:text-sky-700"
              >
                Get fewer emails, pause, or fine-tune your alerts &rarr;
              </Link>
            </p>
          )}
          {key === 'digest_feedback_up' && token && (
            <p className="mt-4 text-sm text-slate-500">
              <Link href={`/alerts/manage?token=${token}`} className="font-medium text-sky-600 hover:text-sky-700">
                Manage your alerts
              </Link>
            </p>
          )}
          {key === 'digest_listing_feedback' && token && (
            <p className="mt-4 text-sm text-slate-500">
              <Link
                href={feedbackAlertId ? `/alerts/manage?token=${token}&edit=${feedbackAlertId}#alert-${feedbackAlertId}` : `/alerts/manage?token=${token}`}
                className="font-medium text-sky-600 hover:text-sky-700"
              >
                Tune this alert &rarr;
              </Link>
            </p>
          )}
          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:justify-center">
            <Link
              href="/aircraft"
              className="rounded-lg bg-sky-600 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-sky-700"
            >
              Browse aircraft for sale
            </Link>
            <Link
              href="/"
              className="rounded-lg border border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50"
            >
              Back to ClubHanger
            </Link>
          </div>
        </div>
      </main>
    </div>
  )
}

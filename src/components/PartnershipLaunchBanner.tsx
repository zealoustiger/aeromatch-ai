'use client'

import { useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { CheckCircle2, ArrowRight } from 'lucide-react'
import { subscribeToAlerts } from '@/app/actions'
import { track } from '@/lib/analytics'
import { STATE_NAMES } from '@/lib/seo'
import { addLocalSubscription, isLocallySubscribed, setLocalEmail } from '@/lib/alertLocalSubscriptions'

interface Props {
  visitorState: string | null
  seekerCount: number
}

export default function PartnershipLaunchBanner({ visitorState, seekerCount }: Props) {
  const [email, setEmail] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [pending, setPending] = useState(false)
  const [locallySubscribed, setLocallySubscribed] = useState(false)

  // `visitorState` is an IP region code, which outside the US isn't a state.
  const stateCode = visitorState?.toUpperCase() ?? ''
  const stateName = STATE_NAMES[stateCode]
  const area = stateName ?? 'your area'
  // The alert must search what the label promises. This banner used to save the
  // page it sat on: `/partnerships` matched every state under a one-state label,
  // and a listing page's path matched nothing, so those alerts never sent.
  const context = stateName ? `partnerships in ${stateName}` : 'aircraft partnerships'
  const sourcePath = stateName ? `/partnerships?state=${stateCode}` : '/partnerships'

  useEffect(() => {
    setLocallySubscribed(isLocallySubscribed(sourcePath))
  }, [sourcePath])

  // Impression denominator — same one-shot IntersectionObserver pattern
  // `footer-alert-capture-known-subscriber` shipped for FooterAlertCapture, so this
  // banner's view→subscribe conversion is finally measurable like every other surface.
  const rootRef = useRef<HTMLElement>(null)
  const viewedRef = useRef(false)
  useEffect(() => {
    const el = rootRef.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (viewedRef.current || !entry.isIntersecting) return
        viewedRef.current = true
        track('alert_capture_viewed', { context, source_path: sourcePath, source: 'partnership_launch_banner' })
        observer.disconnect()
      },
      { threshold: 0.5 }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [context, sourcePath])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (pending) return
    setErrorMsg('')
    setPending(true)
    const result = await subscribeToAlerts(email, context, sourcePath, true, 'weekly', 'partnership_launch_banner')
    setPending(false)
    if (result.error) {
      setErrorMsg(result.error)
      return
    }
    track('alert_subscribed', {
      context,
      source_path: sourcePath,
      source: 'partnership_launch_banner',
      frequency: 'weekly',
    })
    addLocalSubscription(sourcePath)
    setLocalEmail(email)
    setSubmitted(true)
  }

  if (submitted) {
    return (
      <section ref={rootRef} className="my-4 rounded-lg border border-violet-200 bg-violet-50/60 px-4 py-3">
        <div className="flex items-center gap-2 text-sm">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-violet-600" />
          <span className="text-slate-700">
            You&apos;re on the list for <strong>{area}</strong> &mdash; we&apos;ll email you when partnerships launch.
          </span>
        </div>
        <div className="mt-2 flex items-center gap-2 rounded-md bg-amber-50 px-3 py-2 ring-1 ring-amber-200">
          <span className="text-sm text-slate-600">
            Want to get matched faster?{' '}
            <Link
              href="/partnerships/seeking/new"
              className="inline-flex items-center gap-0.5 font-semibold text-violet-700 hover:text-violet-800 hover:underline"
            >
              Post a seeking profile <ArrowRight className="h-3.5 w-3.5" />
            </Link>
          </span>
        </div>
      </section>
    )
  }

  if (locallySubscribed) {
    return (
      <section ref={rootRef} className="my-4 rounded-lg border border-violet-200 bg-violet-50/60 px-4 py-3">
        <div className="flex items-center gap-2 text-sm text-slate-700">
          <CheckCircle2 className="h-4 w-4 shrink-0 text-violet-600" />
          You&apos;re on the list &mdash;{' '}
          <Link href="/alerts/manage" className="font-medium text-violet-700 underline-offset-2 hover:underline">
            manage your alerts
          </Link>
        </div>
      </section>
    )
  }

  return (
    <section ref={rootRef} className="my-4 rounded-lg border border-violet-200 bg-violet-50/60 px-4 py-3">
      <p className="text-sm leading-relaxed text-slate-700">
        We&apos;re in beta near <strong className="text-violet-700">{area}</strong>.
        {seekerCount > 0 && (
          <>
            {' '}<strong className="text-violet-700">{seekerCount} pilot{seekerCount === 1 ? '' : 's'}</strong>{' '}
            {seekerCount === 1 ? 'is' : 'are'} actively seeking a partnership right now.
          </>
        )}{' '}
        Get email alerts when more post. Alert demand helps us prioritize next launch locations.
      </p>

      <form
        onSubmit={handleSubmit}
        className="mt-2 flex items-center gap-2"
        noValidate
      >
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="your@email.com"
          autoComplete="email"
          className="w-48 rounded-md border border-violet-200 bg-white px-3 py-1.5 text-sm placeholder-slate-400 focus:border-violet-400 focus:outline-none focus:ring-2 focus:ring-violet-100 sm:w-56"
        />
        <button
          type="submit"
          disabled={pending}
          className="shrink-0 rounded-md bg-violet-600 px-3 py-1.5 text-sm font-semibold text-white transition-colors hover:bg-violet-700 disabled:opacity-60"
        >
          {pending ? 'Saving…' : 'Get alerts'}
        </button>
        {errorMsg && <span className="text-xs text-red-600">{errorMsg}</span>}
      </form>
    </section>
  )
}

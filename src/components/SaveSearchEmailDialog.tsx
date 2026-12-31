'use client'

import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Link from 'next/link'
import { Bookmark, MailCheck, X } from 'lucide-react'
import { resendAlertConfirmationByEmail, subscribeToAlerts } from '@/app/actions'
import { track } from '@/lib/analytics'
import { addLocalSubscription, getLocalEmail, setLocalEmail } from '@/lib/alertLocalSubscriptions'
import { markAlertSubscriber } from '@/lib/alertSubscriberFlag'
import { getEmailProviderLink } from '@/lib/emailProviderLink'
import { suggestEmailFix } from '@/lib/suggestEmailFix'

interface Props {
  /** The search in words, e.g. "Piper Cherokee for sale $10k–$130k". */
  name: string
  /** How the alert emails describe this search. */
  context: string
  /** Base path plus the active filters, e.g. "/aircraft?make=Piper". */
  sourcePath: string
  signInHref: string
  onClose: (saved: boolean) => void
}

const SOURCE = 'save_search'

/** Saves a signed-out visitor's search with just an email: the same `alerts` row and
 *  confirmation email as every other alert sign-up. It shows up on /searches if they
 *  later sign in with that address. */
export default function SaveSearchEmailDialog({ name, context, sourcePath, signInHref, onClose }: Props) {
  const id = useId()
  const dialogRef = useRef<HTMLDialogElement>(null)
  const sentHeadingRef = useRef<HTMLHeadingElement>(null)
  // Only ever mounted by a tap, so reading localStorage here can't mismatch the server.
  const [email, setEmail] = useState(() => getLocalEmail() ?? '')
  const [step, setStep] = useState<'form' | 'sent'>('form')
  const [pending, setPending] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [bounced, setBounced] = useState(false)
  const [resendMsg, setResendMsg] = useState('')
  const suggestion = suggestEmailFix(email)
  const dropsOnly = new URLSearchParams(sourcePath.split('?')[1]).has('drops')
  const provider = getEmailProviderLink(email)

  useEffect(() => {
    const el = dialogRef.current
    if (el && !el.open) el.showModal()
  }, [])

  useEffect(() => {
    if (step === 'sent') sentHeadingRef.current?.focus()
  }, [step])

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    if (pending) return
    setErrorMsg('')
    setPending(true)
    try {
      const result = await subscribeToAlerts(email, context, sourcePath, true, 'weekly', SOURCE)
      if (result.error) {
        setErrorMsg(result.error)
        return
      }
      track('alert_subscribed', { context, source_path: sourcePath, source: SOURCE, frequency: 'weekly' })
      markAlertSubscriber()
      addLocalSubscription(sourcePath)
      setLocalEmail(email.trim())
      setBounced(!!result.bouncedHint)
      setStep('sent')
    } catch {
      setErrorMsg('Something went wrong. Please try again.')
    } finally {
      setPending(false)
    }
  }

  async function handleResend() {
    if (pending) return
    setPending(true)
    try {
      const result = await resendAlertConfirmationByEmail(email, sourcePath)
      setResendMsg(result.error || 'Sent. Check your inbox again in a moment.')
    } catch {
      setResendMsg('Something went wrong. Please try again.')
    } finally {
      setPending(false)
    }
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      aria-labelledby={`${id}-title`}
      onClose={() => onClose(step === 'sent')}
      onClick={(e) => {
        // The dialog has no padding of its own, so a click on it is a click outside the card.
        if (e.target === e.currentTarget) dialogRef.current?.close()
      }}
      className="mx-0 mb-0 mt-auto w-full max-w-none rounded-t-2xl bg-white p-0 text-left text-slate-900 shadow-2xl backdrop:bg-slate-900/50 sm:m-auto sm:max-w-md sm:rounded-2xl"
    >
      <div className="relative p-6">
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close"
          className="absolute right-3 top-3 rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
        >
          <X className="h-4 w-4" />
        </button>

        {step === 'form' ? (
          <>
            <h2 id={`${id}-title`} className="flex items-center gap-2 pr-8 text-lg font-semibold">
              <Bookmark className="h-5 w-5 shrink-0 text-sky-600" />
              Save this search
            </h2>
            <p className="mt-2 text-sm font-medium text-slate-800">{name}</p>
            <p className="mt-1 text-sm text-slate-600">
              {dropsOnly
                ? 'We’ll email you when a match drops in price, at most once a week. No account needed.'
                : 'We’ll email you when new listings match, at most once a week. No account needed.'}
            </p>
            <form onSubmit={handleSubmit} noValidate className="mt-4 space-y-2">
              <label htmlFor={`${id}-email`} className="sr-only">
                Email address
              </label>
              {/* 16px text keeps iOS from zooming the page on focus. */}
              <input
                id={`${id}-email`}
                type="email"
                autoFocus
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="your@email.com"
                autoComplete="email"
                inputMode="email"
                spellCheck={false}
                enterKeyHint="send"
                aria-invalid={!!errorMsg}
                aria-describedby={errorMsg ? `${id}-error` : undefined}
                className="w-full rounded-lg border border-slate-200 bg-white px-4 py-3 text-base placeholder-slate-400 focus:border-sky-400 focus:outline-none focus:ring-2 focus:ring-sky-100"
              />
              {suggestion && (
                <button
                  type="button"
                  onClick={() => setEmail(suggestion)}
                  className="block text-xs font-medium text-sky-700 underline-offset-2 hover:underline"
                >
                  Did you mean <span className="font-semibold">{suggestion}</span>?
                </button>
              )}
              {errorMsg && (
                <p id={`${id}-error`} role="alert" className="text-sm text-red-600">
                  {errorMsg}
                </p>
              )}
              <button
                type="submit"
                disabled={pending}
                className="w-full rounded-lg bg-sky-600 px-5 py-3 text-sm font-semibold text-white transition-colors hover:bg-sky-700 disabled:opacity-60"
              >
                {pending ? 'Saving…' : 'Save search'}
              </button>
            </form>
            <p className="mt-4 text-center text-sm text-slate-500">
              Have an account?{' '}
              <Link href={signInHref} className="font-medium text-sky-700 underline-offset-2 hover:underline">
                Sign in to save it there
              </Link>
            </p>
          </>
        ) : (
          <>
            <h2
              id={`${id}-title`}
              ref={sentHeadingRef}
              tabIndex={-1}
              className="flex items-center gap-2 pr-8 text-lg font-semibold outline-none"
            >
              <MailCheck className="h-5 w-5 shrink-0 text-sky-600" />
              One last step: check your inbox
            </h2>
            <p className="mt-2 text-sm text-slate-600">
              Tap the link we sent to <strong className="break-all">{email.trim()}</strong>{' '}
              and we&rsquo;ll start emailing you new matches for this search.
            </p>
            {bounced && (
              <p className="mt-2 text-xs font-medium text-amber-700">
                Mail to this address has bounced before. Double-check the spelling, or try a different address.
              </p>
            )}
            <div className="mt-4 flex flex-col gap-2 sm:flex-row">
              {provider && (
                <a
                  href={provider.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 rounded-lg bg-sky-600 px-5 py-3 text-center text-sm font-semibold text-white transition-colors hover:bg-sky-700"
                >
                  Open {provider.label}
                </a>
              )}
              <button
                type="button"
                onClick={() => dialogRef.current?.close()}
                className="flex-1 rounded-lg border border-slate-200 px-5 py-3 text-sm font-semibold text-slate-700 transition-colors hover:bg-slate-50"
              >
                Keep browsing
              </button>
            </div>
            <p role="status" className="mt-3 text-xs text-slate-500">
              {resendMsg || (
                <>
                  Can&rsquo;t find it? Check your spam folder, or{' '}
                  <button
                    type="button"
                    onClick={handleResend}
                    disabled={pending}
                    className="font-medium text-sky-700 underline-offset-2 hover:underline disabled:opacity-60"
                  >
                    {pending ? 'sending…' : 'send it again'}
                  </button>
                </>
              )}
            </p>
          </>
        )}
      </div>
    </dialog>,
    document.body
  )
}

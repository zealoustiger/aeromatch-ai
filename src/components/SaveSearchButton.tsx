'use client'

import { useState, useEffect, useRef, useTransition } from 'react'
import Link from 'next/link'
import { useSearchParams } from 'next/navigation'
import { Bookmark, CheckCircle, ArrowRight } from 'lucide-react'
import { createClient } from '@/lib/supabase'
import { saveSearch } from '@/app/actions'
import { autoNameSearch } from '@/lib/savedSearchName'
import { track } from '@/lib/analytics'
import { isLocallySubscribed } from '@/lib/alertLocalSubscriptions'
import { describeLocalAlertContext } from '@/lib/alertEditCriteria'
import { stripNonFilterParams } from '@/lib/shareAlertLink'
import SaveSearchEmailDialog from './SaveSearchEmailDialog'
import type { User } from '@supabase/supabase-js'

// Signed-out visitors save with just an email (SaveSearchEmailDialog). This marker is for
// the ones who choose to sign in instead: appended to the post-auth `next=` URL, their
// "save this search" intent survives the sign-in round trip and auto-completes on return —
// mirrors the ?contact=1 pattern the message buttons use to auto-open a thread.
const SAVE_INTENT_PARAM = 'saveSearch'

// The confirmation shown in place of the button. Email-only saves live on the alerts page.
const DONE = {
  saved: { label: 'Search saved', href: '/searches', link: 'View in Saved Searches' },
  already: { label: 'Already saved', href: '/searches', link: 'View in Saved Searches' },
  email: { label: 'Check your email to confirm', href: '/alerts/manage', link: 'Manage' },
  'already-email': { label: 'Already saved', href: '/alerts/manage', link: 'Manage' },
} as const

export default function SaveSearchButton({
  basePath = '/partnerships',
  fullWidth = false,
}: {
  basePath?: string
  /** Render full-width — used inside the narrow filter panel / mobile drawer so the
   *  control matches the adjacent "Clear all filters" button. Default keeps the
   *  compact inline appearance for the top action bar (unchanged). */
  fullWidth?: boolean
}) {
  const searchParams = useSearchParams()
  const [user, setUser] = useState<User | null>(null)
  // After a save we swap the button for a confirmation that links to /searches.
  // `params` ties it to the search that was saved, so changing a filter brings the button back.
  const [done, setDone] = useState<null | { params: string; kind: keyof typeof DONE }>(null)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [errorMsg, setErrorMsg] = useState('')
  const [isPending, startTransition] = useTransition()
  const didAutoSave = useRef(false)

  useEffect(() => {
    const supabase = createClient()
    supabase.auth.getUser().then(({ data }) => setUser(data.user))
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_, session) => {
      setUser(session?.user ?? null)
    })
    return () => subscription.unsubscribe()
  }, [])

  // Active filters minus our auth round-trip marker and any campaign tags — this is what
  // we actually save and auto-name from (neither may leak into the stored search query).
  const cleanParams = (() => {
    const sp = new URLSearchParams(searchParams.toString())
    sp.delete(SAVE_INTENT_PARAM)
    return stripNonFilterParams(sp.toString())
  })()
  const sourcePath = `${basePath}?${cleanParams}`

  // One-shot save: auto-name from the active filters and persist. Shared by the
  // click handler and the post-auth auto-trigger.
  function runSave() {
    setErrorMsg('')
    const name = autoNameSearch(cleanParams, basePath)
    startTransition(async () => {
      const result = await saveSearch(name, cleanParams, basePath)
      if (result.error) {
        // A same-name collision means this exact search is already saved — treat as
        // success (still point them to where it lives) rather than a scary error.
        if (/already have a search/i.test(result.error)) setDone({ params: cleanParams, kind: 'already' })
        else setErrorMsg(result.error)
      } else {
        setDone({ params: cleanParams, kind: 'saved' })
      }
    })
  }

  // Returning from auth with the save-search intent marker → complete the save the
  // user originally clicked, once, then strip the marker from the URL so a reload
  // won't re-fire it and the saved filters stay clean (mirrors ContactBar's
  // ?contact=1 auto-open).
  useEffect(() => {
    if (searchParams.get(SAVE_INTENT_PARAM) !== '1') return
    if (!user || !cleanParams || didAutoSave.current) return
    didAutoSave.current = true
    const url = new URL(window.location.href)
    url.searchParams.delete(SAVE_INTENT_PARAM)
    window.history.replaceState({}, '', url.toString())
    runSave()
  }, [user, searchParams, cleanParams]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!cleanParams) return null

  // Signed in: one click auto-names the search and saves it (renamed later on /searches).
  // Signed out: ask for an email right here instead of sending them to a sign-in page.
  async function handleSaveClick() {
    if (user) return runSave()
    // `user` is null until the check on mount resolves; don't ask a member for their email.
    const { data } = await createClient().auth.getSession()
    if (data.session) return runSave()
    if (isLocallySubscribed(sourcePath)) {
      setDone({ params: cleanParams, kind: 'already-email' })
      return
    }
    track('alert_capture_opened', { source_path: sourcePath, source: 'save_search' })
    setDialogOpen(true)
  }

  const dialog = dialogOpen && (
    <SaveSearchEmailDialog
      name={autoNameSearch(cleanParams, basePath)}
      // Aircraft emails read better with the plain filter description; the partnership
      // and seeker ones leave out budget and share size, so those use the full name.
      context={(basePath === '/aircraft' && describeLocalAlertContext(sourcePath)) || autoNameSearch(cleanParams, basePath)}
      sourcePath={sourcePath}
      signInHref={`/auth?next=${encodeURIComponent(`${sourcePath}&${SAVE_INTENT_PARAM}=1`)}`}
      onClose={(saved) => {
        setDialogOpen(false)
        if (saved) setDone({ params: cleanParams, kind: 'email' })
      }}
    />
  )

  if (done && done.params === cleanParams) {
    return (
      <div
        className={`flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-700${
          fullWidth ? ' w-full justify-center' : ''
        }`}
      >
        <span className="flex items-center gap-1.5">
          <CheckCircle className="h-4 w-4" />
          {DONE[done.kind].label}
        </span>
        <Link
          href={DONE[done.kind].href}
          className="inline-flex items-center gap-0.5 font-semibold text-emerald-800 underline underline-offset-2 hover:text-emerald-900"
        >
          {DONE[done.kind].link} <ArrowRight className="h-3.5 w-3.5" />
        </Link>
      </div>
    )
  }

  // Prominent sky-accent treatment: saving a *listing* (the heart on every card) is
  // obvious, but saving a *search* was a muted gray control users missed. This makes
  // the two discoverable at the same level without adding a second affordance.
  return (
    <div className={fullWidth ? 'w-full' : undefined}>
      <button
        onClick={handleSaveClick}
        disabled={isPending}
        className={`flex items-center gap-1.5 rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-sm font-semibold text-sky-700 transition-colors hover:border-sky-400 hover:bg-sky-100 disabled:opacity-60${
          fullWidth ? ' w-full justify-center' : ''
        }`}
      >
        <Bookmark className="h-4 w-4" />
        {isPending ? 'Saving…' : 'Save this search'}
      </button>
      {errorMsg && <p className="mt-1 text-xs text-red-600">{errorMsg}</p>}
      {dialog}
    </div>
  )
}

'use client'

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { Sparkles, X } from 'lucide-react'
import BriefChat, { type ChatJob, type ChatMsg } from './BriefChat'

/**
 * The "Ask Claude" side panel for a brief.
 *
 * Desktop: a panel docked on the right that PUSHES the brief narrower rather
 * than covering it, so the chart and findings stay readable while you ask
 * about them. Phones: the same panel as a bottom sheet. Anything on the page
 * can open it with something attached ("Ask about this") via `useAssistant`.
 */

type Attached = { label: string } | null
type Ctx = { open: boolean; setOpen: (v: boolean) => void; askAbout: (label: string) => void }
const AssistantContext = createContext<Ctx | null>(null)

export function useAssistant(): Ctx {
  const ctx = useContext(AssistantContext)
  if (!ctx) throw new Error('useAssistant must be used inside <BriefAssistant>')
  return ctx
}

// Open/closed and width live in localStorage so the panel is how you left it.
const OPEN_KEY = 'brief-assistant-open'
const WIDTH_KEY = 'brief-assistant-width'
const MIN_W = 320
const MAX_W = 640
const DEFAULT_W = 400
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  window.addEventListener('storage', fn)
  return () => {
    listeners.delete(fn)
    window.removeEventListener('storage', fn)
  }
}
const read = (key: string) => {
  try {
    return window.localStorage.getItem(key)
  } catch {
    return null
  }
}
const write = (key: string, value: string) => {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    /* private mode: state just won't persist */
  }
  listeners.forEach((fn) => fn())
}
const clampW = (n: number) => Math.min(MAX_W, Math.max(MIN_W, Math.round(n)))

export default function BriefAssistant({
  briefId,
  initialMessages,
  initialJob,
  findings,
  children,
}: {
  briefId: string
  initialMessages: ChatMsg[]
  initialJob: ChatJob
  findings: { id: string; title: string }[]
  children: React.ReactNode
}) {
  const open = useSyncExternalStore(subscribe, () => read(OPEN_KEY) === '1', () => false)
  const width = useSyncExternalStore(subscribe, () => clampW(Number(read(WIDTH_KEY)) || DEFAULT_W), () => DEFAULT_W)
  const [attached, setAttached] = useState<Attached>(null)
  const panelRef = useRef<HTMLElement>(null)

  const setOpen = useCallback((v: boolean) => write(OPEN_KEY, v ? '1' : '0'), [])
  const askAbout = useCallback(
    (label: string) => {
      setAttached({ label })
      setOpen(true)
      // Let the panel paint, then put the cursor in the question box.
      window.setTimeout(() => panelRef.current?.querySelector<HTMLInputElement>('input[data-chat-input]')?.focus(), 60)
    },
    [setOpen]
  )

  // ⌘I / Ctrl+I toggles; Escape closes when focus is inside the panel.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'i') {
        e.preventDefault()
        const next = read(OPEN_KEY) !== '1'
        setOpen(next)
        if (next) window.setTimeout(() => panelRef.current?.querySelector<HTMLInputElement>('input[data-chat-input]')?.focus(), 60)
      } else if (e.key === 'Escape' && panelRef.current?.contains(document.activeElement)) {
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setOpen])

  // Sit directly under the sticky site header, whatever height it renders at.
  useEffect(() => {
    const header = document.querySelector('header')
    const apply = () => panelRef.current?.style.setProperty('--nav-h', `${header?.getBoundingClientRect().height ?? 0}px`)
    apply()
    window.addEventListener('resize', apply)
    return () => window.removeEventListener('resize', apply)
  }, [])

  const startDrag = (e: React.PointerEvent) => {
    e.preventDefault()
    const move = (ev: PointerEvent) => write(WIDTH_KEY, String(clampW(window.innerWidth - ev.clientX)))
    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      document.body.style.userSelect = ''
    }
    document.body.style.userSelect = 'none'
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const ctx = useMemo(() => ({ open, setOpen, askAbout }), [open, setOpen, askAbout])
  const vars = { '--chat-w': open ? `${width}px` : '0px' } as React.CSSProperties

  return (
    <AssistantContext.Provider value={ctx}>
      <div style={vars} className="transition-[padding] duration-200 lg:pr-[var(--chat-w)]">
        {children}
      </div>

      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="fixed bottom-40 right-0 z-40 flex items-center gap-1.5 rounded-l-xl bg-sky-600 py-2.5 pl-3 pr-2.5 text-sm font-semibold text-white shadow-lg hover:bg-sky-700 lg:bottom-auto lg:top-1/2"
          aria-label="Open Ask Claude panel"
        >
          <Sparkles className="h-4 w-4" /> Ask Claude
        </button>
      )}

      <aside
        ref={panelRef}
        aria-label="Ask Claude about this flight"
        aria-hidden={!open}
        style={{ ...vars, '--panel-w': `${width}px` } as React.CSSProperties}
        className={`fixed inset-x-0 bottom-0 z-[45] flex h-[75vh] flex-col rounded-t-2xl border-t border-slate-200 bg-white shadow-2xl transition-transform duration-200 lg:inset-x-auto lg:bottom-0 lg:right-0 lg:top-[var(--nav-h,0px)] lg:h-auto lg:w-[var(--panel-w)] lg:rounded-none lg:border-l lg:border-t-0 ${
          open ? 'translate-x-0 translate-y-0' : 'pointer-events-none translate-y-full lg:translate-x-full lg:translate-y-0'
        }`}
      >
        {/* Drag to resize (desktop) */}
        <div
          onPointerDown={startDrag}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize panel"
          className="absolute inset-y-0 -left-1 hidden w-2 cursor-col-resize hover:bg-sky-200/60 lg:block"
        />
        <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
          <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
            <Sparkles className="h-4 w-4 text-sky-600" /> Ask Claude
            <kbd className="hidden rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 lg:inline">⌘I</kbd>
          </div>
          <button type="button" onClick={() => setOpen(false)} className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100" aria-label="Close panel">
            <X className="h-4 w-4" />
          </button>
        </div>
        {open && (
          <BriefChat briefId={briefId} initialMessages={initialMessages} initialJob={initialJob} findings={findings} attached={attached}
            onClearAttached={() => setAttached(null)}
            // On phones the sheet covers the brief, so get out of the way of what was asked for.
            onJump={() => {
              if (window.matchMedia('(max-width: 1023px)').matches) setOpen(false)
            }}
          />
        )}
      </aside>
    </AssistantContext.Provider>
  )
}

/** Header button: opens or closes the panel. */
export function AskClaudeButton() {
  const { open, setOpen } = useAssistant()
  return (
    <button
      type="button"
      onClick={() => setOpen(!open)}
      aria-pressed={open}
      className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 text-sm font-semibold shadow-sm transition-colors ${
        open ? 'bg-slate-900 text-white hover:bg-slate-800' : 'bg-sky-600 text-white hover:bg-sky-700'
      }`}
    >
      <Sparkles className="h-4 w-4" /> {open ? 'Hide Claude' : 'Ask Claude'}
    </button>
  )
}

/** Small "Ask about this" control placed next to a finding, chart or table. */
export function AskAboutButton({ label, className = '' }: { label: string; className?: string }) {
  const { askAbout } = useAssistant()
  return (
    <button
      type="button"
      onClick={(e) => {
        // Inside a <summary>: don't also toggle the finding open/closed.
        e.preventDefault()
        e.stopPropagation()
        askAbout(label)
      }}
      className={`inline-flex items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2.5 py-1 text-xs font-semibold text-sky-800 hover:bg-sky-100 ${className}`}
    >
      <Sparkles className="h-3 w-3" /> Ask about this
    </button>
  )
}

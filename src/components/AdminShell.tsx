'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { useRef, useState } from 'react'
import {
  Bell, Bookmark, ChevronDown, ClipboardCheck, DollarSign, Eye, FlaskConical, Home, Inbox, ListChecks, Mail,
  MailWarning, MapPin, Menu, MessageSquare, PanelLeft, Plane, ShieldCheck, Star, Target, Workflow, X,
  type LucideIcon,
} from 'lucide-react'
import type { AdminCounts } from '@/lib/adminCounts'
import {
  ADMIN_MENU, ADMIN_MENU_COOKIE, ADMIN_PAGES_WITHOUT_MENU, isActivePage, writeMenuState, type AdminMenuState,
} from '@/lib/adminMenu'
import { cn } from '@/lib/utils'

const ICONS: Record<string, LucideIcon> = {
  '/admin': Home,
  '/admin/messages': MailWarning,
  '/admin/feedback': MessageSquare,
  '/admin/review': Inbox,
  '/admin/pilots': ShieldCheck,
  '/admin/listings': ClipboardCheck,
  '/admin/quality': Star,
  '/admin/views': Eye,
  '/admin/coverage': MapPin,
  '/admin/bookmarklet': Bookmark,
  '/admin/emails': Mail,
  '/admin/alerts': Bell,
  '/admin/outreach': Plane,
  '/admin/monetization': DollarSign,
  '/admin/goal': Target,
  '/admin/backlog': ListChecks,
  '/admin/how-it-works': Workflow,
  '/admin/smoke': FlaskConical,
}

function MenuList({
  counts,
  state,
  narrow = false,
  onToggleGroup,
  onNavigate,
}: {
  counts: AdminCounts
  state: AdminMenuState
  narrow?: boolean
  onToggleGroup: (name: string) => void
  onNavigate?: () => void
}) {
  const pathname = usePathname()
  return ADMIN_MENU.map(({ name, items }) => {
    const closed = !narrow && !!name && state.closed.includes(name)
    // A closed group still shows the page you are on, so you can see where you are.
    const shown = closed ? items.filter((i) => isActivePage(i.href, pathname)) : items
    return (
      <div key={name ?? 'top'} className={cn(narrow && name && 'mt-2 border-t border-slate-200 pt-2')}>
        {name && !narrow && (
          <button
            type="button"
            onClick={() => onToggleGroup(name)}
            aria-expanded={!closed}
            className="mt-2 flex min-h-9 w-full items-center justify-between rounded-lg px-3 text-[13px] font-semibold text-slate-500 hover:text-slate-800"
          >
            {name}
            <ChevronDown className={cn('h-4 w-4 transition-transform', closed && '-rotate-90')} />
          </button>
        )}
        <ul className="space-y-0.5">
          {shown.map(({ href, label, count }) => {
            const Icon = ICONS[href]
            const active = isActivePage(href, pathname)
            const waiting = count ? counts[count] : 0
            return (
              <li key={href}>
                <Link
                  href={href}
                  onClick={onNavigate}
                  aria-current={active ? 'page' : undefined}
                  title={narrow ? label : undefined}
                  className={cn(
                    'relative flex min-h-10 items-center gap-2.5 rounded-lg px-3 text-sm transition-colors',
                    active ? 'bg-sky-100 font-semibold text-sky-800' : 'text-slate-700 hover:bg-slate-100'
                  )}
                >
                  <Icon className="h-[18px] w-[18px] shrink-0" />
                  <span className={narrow ? 'sr-only' : 'flex-1'}>{label}</span>
                  {waiting > 0 &&
                    (narrow ? (
                      <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-sky-700">
                        <span className="sr-only">{waiting} waiting</span>
                      </span>
                    ) : (
                      <span className="rounded-full bg-sky-700 px-2 py-px text-xs font-semibold text-white">
                        {waiting}
                        <span className="sr-only"> waiting</span>
                      </span>
                    ))}
                </Link>
              </li>
            )
          })}
        </ul>
      </div>
    )
  })
}

/** The menu around every admin page: a column on a computer, a drawer on a phone. */
export default function AdminShell({
  email,
  counts,
  initialState,
  children,
}: {
  email: string
  counts: AdminCounts
  initialState: AdminMenuState
  children: React.ReactNode
}) {
  const pathname = usePathname()
  const [state, setState] = useState(initialState)
  const drawer = useRef<HTMLDialogElement>(null)

  function save(next: AdminMenuState) {
    setState(next)
    document.cookie = `${ADMIN_MENU_COOKIE}=${writeMenuState(next)}; path=/admin; max-age=31536000; samesite=lax`
  }
  function toggleGroup(name: string) {
    const closed = state.closed.includes(name) ? state.closed.filter((n) => n !== name) : [...state.closed, name]
    save({ ...state, closed })
  }
  const close = () => drawer.current?.close()

  if (ADMIN_PAGES_WITHOUT_MENU.includes(pathname)) return children

  const group = ADMIN_MENU.find((g) => g.items.some((i) => isActivePage(i.href, pathname)))
  const page = group?.items.find((i) => isActivePage(i.href, pathname))
  const menuLabel = state.narrow ? 'Expand menu' : 'Collapse menu'

  return (
    <div className="md:flex">
      <div className="sticky top-16 z-30 flex min-h-13 items-center gap-1 border-b border-slate-200 bg-white px-2 md:hidden">
        <button
          type="button"
          onClick={() => drawer.current?.showModal()}
          aria-label="Open the admin menu"
          className="flex h-11 w-11 items-center justify-center rounded-lg text-slate-700"
        >
          <Menu className="h-5 w-5" />
        </button>
        <p className="truncate text-[15px] text-slate-500">
          {group?.name && `${group.name} / `}
          <span className="font-semibold text-slate-900">{page?.label ?? 'Admin'}</span>
        </p>
      </div>

      <dialog
        ref={drawer}
        aria-label="Admin menu"
        onClick={(e) => e.target === e.currentTarget && close()}
        className="m-0 h-dvh max-h-none w-[300px] max-w-[86vw] overflow-y-auto bg-white text-slate-900 backdrop:bg-slate-900/45 md:hidden"
      >
        <nav aria-label="Admin" className="min-h-full p-2.5 pb-8">
          <div className="flex items-center justify-between pl-3">
            <span className="font-semibold">Admin</span>
            <button
              type="button"
              onClick={close}
              aria-label="Close the admin menu"
              className="flex h-11 w-11 items-center justify-center rounded-lg text-slate-600"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <MenuList counts={counts} state={state} onToggleGroup={toggleGroup} onNavigate={close} />
          <p className="mt-4 truncate px-3 text-xs text-slate-500">{email}</p>
        </nav>
      </dialog>

      <nav
        aria-label="Admin"
        className={cn(
          'sticky top-16 hidden h-[calc(100dvh-4rem)] shrink-0 overflow-y-auto border-r border-slate-200 bg-white p-2.5 md:block',
          state.narrow ? 'w-[67px]' : 'w-60'
        )}
      >
        <button
          type="button"
          onClick={() => save({ ...state, narrow: !state.narrow })}
          aria-expanded={!state.narrow}
          title={state.narrow ? menuLabel : undefined}
          className="flex min-h-10 w-full items-center gap-2.5 rounded-lg px-3 text-sm text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        >
          <PanelLeft className="h-[18px] w-[18px] shrink-0" />
          <span className={cn(state.narrow && 'sr-only')}>{menuLabel}</span>
        </button>
        <MenuList counts={counts} state={state} narrow={state.narrow} onToggleGroup={toggleGroup} />
        {!state.narrow && (
          <p className="mt-4 truncate px-3 text-xs text-slate-500" title={email}>
            {email}
          </p>
        )}
      </nav>

      <div className="min-w-0 flex-1 px-4 py-6 sm:px-6 md:py-8 lg:px-10">
        <div className="max-w-5xl">{children}</div>
      </div>
    </div>
  )
}

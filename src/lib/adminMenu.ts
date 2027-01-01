/** The admin menu. Every admin page is listed here; the addresses are unchanged from the old tab row. */
export type AdminMenuItem = { href: string; label: string; count?: 'feedback' | 'captures' }
export type AdminMenuGroup = { name: string | null; items: AdminMenuItem[] }

export const ADMIN_MENU: AdminMenuGroup[] = [
  { name: null, items: [{ href: '/admin', label: 'Home' }] },
  {
    name: 'Inbox',
    items: [
      { href: '/admin/messages', label: 'Missed messages' },
      { href: '/admin/feedback', label: 'User feedback', count: 'feedback' },
      { href: '/admin/review', label: 'Captured listings', count: 'captures' },
      { href: '/admin/pilots', label: 'Verify pilots' },
    ],
  },
  {
    name: 'Listings',
    items: [
      { href: '/admin/listings', label: 'Review listings' },
      { href: '/admin/quality', label: 'Listing quality' },
      { href: '/admin/views', label: 'Listing views' },
      { href: '/admin/coverage', label: 'Bay Area coverage' },
      { href: '/admin/bookmarklet', label: 'Capture bookmarklet' },
    ],
  },
  {
    name: 'Email',
    items: [
      { href: '/admin/emails', label: 'Emails' },
      { href: '/admin/alerts', label: 'Alert scoreboard' },
    ],
  },
  {
    name: 'Growth',
    items: [
      { href: '/admin/outreach', label: 'Outreach' },
      { href: '/admin/monetization', label: 'Revenue signals' },
    ],
  },
  {
    name: 'Build',
    items: [
      { href: '/admin/goal', label: 'Goal and allocation' },
      { href: '/admin/backlog', label: 'Backlog' },
      { href: '/admin/how-it-works', label: 'How it works' },
      { href: '/admin/smoke', label: 'Smoke tests' },
    ],
  },
]

/** Admin pages that open in their own window, so they get no menu. */
export const ADMIN_PAGES_WITHOUT_MENU = ['/admin/capture']

export function isActivePage(href: string, pathname: string): boolean {
  return pathname === href || (href !== '/admin' && pathname.startsWith(`${href}/`))
}

/** What the menu looked like last time. A cookie, so the server draws it right the first time. */
export const ADMIN_MENU_COOKIE = 'admin_menu'
export type AdminMenuState = { narrow: boolean; closed: string[] }

export function readMenuState(cookie: string | undefined): AdminMenuState {
  if (cookie === undefined) return { narrow: false, closed: ['Build'] }
  const parts = cookie.split('.')
  return {
    narrow: parts.includes('narrow'),
    closed: ADMIN_MENU.flatMap((g) => (g.name && parts.includes(g.name) ? [g.name] : [])),
  }
}

export function writeMenuState({ narrow, closed }: AdminMenuState): string {
  return [narrow ? 'narrow' : 'wide', ...closed].join('.')
}

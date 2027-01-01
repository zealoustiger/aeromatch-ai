import Link from 'next/link'
import AdminOpenAll from '@/components/AdminOpenAll'
import { cn } from '@/lib/utils'

export type AdminTab = { key: string; label: string; /** Something in this tab needs a look. */ alert?: boolean }

/** The tab named in the address, or the first one. */
export function pickTab<K extends string>(tabs: readonly { key: K }[], wanted: string | undefined): K {
  return (tabs.find((t) => t.key === wanted) ?? tabs[0]).key
}

/** Title, optional tabs and "Open all" for an admin page made of sections. Tabs are links, so each one has an address. */
export default function AdminPageHeader({
  title,
  lead,
  path,
  tabs,
  tab,
}: {
  title: string
  lead?: React.ReactNode
  path?: string
  tabs?: readonly AdminTab[]
  tab?: string
}) {
  return (
    <header className="mb-4">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-1">
        <div className="min-w-0 flex-[1_1_16rem]">
          <h1 className="text-2xl font-bold text-slate-900">{title}</h1>
          {lead && <p className="mt-1 max-w-2xl text-sm text-slate-500">{lead}</p>}
        </div>
        {/* Keyed by tab, so its label starts over with each tab's own sections. */}
        <AdminOpenAll key={tab} />
      </div>
      {tabs && path && (
        <nav aria-label={title} className="mt-3 flex gap-1 overflow-x-auto border-b border-slate-200">
          {tabs.map((t, i) => (
            <Link
              key={t.key}
              href={i === 0 ? path : `${path}?tab=${t.key}`}
              scroll={false}
              aria-current={t.key === tab ? 'page' : undefined}
              className={cn(
                'flex min-h-11 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-medium transition-colors',
                t.key === tab ? 'border-sky-600 text-sky-700' : 'border-transparent text-slate-600 hover:text-slate-900'
              )}
            >
              {t.label}
              {t.alert && (
                <span className="h-2 w-2 rounded-full bg-amber-500">
                  <span className="sr-only">needs a look</span>
                </span>
              )}
            </Link>
          ))}
        </nav>
      )}
    </header>
  )
}

import { ChevronRight } from 'lucide-react'
import { cn } from '@/lib/utils'

const TONES = {
  good: 'bg-emerald-50 text-emerald-700',
  warn: 'bg-amber-100 text-amber-800',
  plain: 'bg-slate-100 text-slate-600',
}
export type AdminBadge = { text: string; tone: keyof typeof TONES }

/** A card that opens and closes. Works without JavaScript; AdminOpenAll opens or closes them all. */
export default function AdminSection({
  title,
  sub,
  badge,
  open = false,
  flush = false,
  children,
}: {
  title: string
  sub?: string
  badge?: AdminBadge | null
  open?: boolean
  /** Leave out the padding, for a list that runs edge to edge. */
  flush?: boolean
  children: React.ReactNode
}) {
  return (
    <details
      open={open}
      data-admin-section=""
      className="group/section overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm"
    >
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-3 hover:bg-slate-50 [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-4 w-4 shrink-0 text-slate-500 transition-transform group-open/section:rotate-90" />
        <span className="min-w-0 flex-1">
          <h2 className="text-[15px] font-semibold text-slate-900">{title}</h2>
          {sub && <span className="mt-0.5 block text-[13px] text-slate-500">{sub}</span>}
        </span>
        {badge && (
          <span className={cn('shrink-0 rounded-full px-2.5 py-0.5 text-xs font-semibold', TONES[badge.tone])}>
            {badge.text}
          </span>
        )}
      </summary>
      <div className={cn('border-t border-slate-200', !flush && 'p-4 sm:p-6')}>{children}</div>
    </details>
  )
}

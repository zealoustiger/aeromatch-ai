'use client'

import { useSyncExternalStore } from 'react'

const noop = () => () => {}

/**
 * Renders an instant in the viewer's own timezone. The server only knows
 * Zulu, so SSR shows the Zulu text and the browser swaps in local time.
 */
export default function LocalTime({ ms, zulu, withDate = true }: { ms: number; zulu: string; withDate?: boolean }) {
  const local = useSyncExternalStore(
    noop,
    () =>
      new Date(ms).toLocaleString(undefined, {
        ...(withDate ? { weekday: 'short', month: 'short', day: 'numeric' } : {}),
        hour: 'numeric',
        minute: '2-digit',
        timeZoneName: 'short',
      }),
    () => null
  )
  return (
    <time dateTime={new Date(ms).toISOString()} title={zulu}>
      {local ?? zulu}
    </time>
  )
}

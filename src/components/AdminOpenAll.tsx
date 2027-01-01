'use client'

import { useState } from 'react'

/** Opens or closes every section on the page. */
export default function AdminOpenAll() {
  const [opened, setOpened] = useState(false)
  function toggle() {
    const sections = document.querySelectorAll<HTMLDetailsElement>('details[data-admin-section]')
    const open = [...sections].some((s) => !s.open)
    sections.forEach((s) => (s.open = open))
    setOpened(open)
  }
  return (
    <button
      type="button"
      onClick={toggle}
      className="min-h-11 shrink-0 rounded-lg px-3 text-sm font-medium text-sky-700 hover:bg-sky-50"
    >
      {opened ? 'Close all' : 'Open all'}
    </button>
  )
}

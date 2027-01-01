import { cache } from 'react'
import { createAdminClient } from '@/lib/supabase-admin'

export type AdminCounts = { feedback: number; captures: number }

/** What is waiting for the admin. Callers must have checked that the viewer is one. A failed read counts as 0. */
export const getAdminCounts = cache(async (): Promise<AdminCounts> => {
  const admin = createAdminClient()
  const [feedback, captures] = await Promise.all([
    admin.from('feedback').select('id', { count: 'exact', head: true }).eq('status', 'new'),
    admin.from('listing_drafts').select('id', { count: 'exact', head: true }).eq('status', 'draft'),
  ])
  return { feedback: feedback.count ?? 0, captures: captures.count ?? 0 }
})

import { redirect } from 'next/navigation'

/** Moved to /admin/emails, which lists every email and not only alerts. */
export default function MovedPage() {
  redirect('/admin/emails')
}

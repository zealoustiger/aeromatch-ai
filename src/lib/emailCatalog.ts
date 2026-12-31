/**
 * Every kind of email ClubHanger sends, for /admin/emails. A test fails when
 * code sends an `emailType` that isn't listed here.
 *
 * Import-free so the test can load it under `node --test`.
 */
export type EmailCatalogEntry = {
  key: string
  title: string
  /** Who gets it, and when. */
  when: string
  /** The `emailType` it is sent with. Null when another service sends it. */
  type: string | null
  /** A table and column it can't work without, checked live by the page. */
  needs?: [table: string, column: string]
}

export const EMAIL_CATALOG: { group: string; emails: EmailCatalogEntry[] }[] = [
  {
    group: 'Account',
    emails: [
      {
        key: 'sign-in',
        title: 'Sign-in link',
        when: 'To anyone who signs in with their email address. Supabase sends it, so the wording is edited there and it isn’t in the sent history here.',
        type: null,
      },
    ],
  },
  {
    group: 'Messages between members',
    emails: [
      { key: 'new-message', title: 'New message', when: 'To the member who was written to, right away. A burst of messages makes one email.', type: 'new-message' },
      { key: 'message-reminder', title: 'Unanswered message reminder', when: 'To the member who hasn’t replied, once, after 48 hours.', type: 'message-reminder' },
      { key: 'missed-message', title: 'Late message notice', when: 'To an owner who was never told about a message. Only when you press Send on the admin Messages page.', type: 'new-message' },
      { key: 'seed-inquiry', title: 'Message on a demo listing', when: 'To the operator, when someone writes to a listing we posted ourselves.', type: 'seed-inquiry' },
    ],
  },
  {
    group: 'Signing up for alerts',
    emails: [
      { key: 'confirm', title: 'Confirm your alerts', when: 'To anyone who signs up for an alert, right away. Nothing else is sent until they confirm.', type: 'alert-confirm' },
      { key: 'confirm-reminder', title: 'Confirm reminder', when: 'To people who never confirmed, once. Same email as the first.', type: 'alert-confirm', needs: ['alerts', 'confirm_reminder_sent_at'] },
      { key: 'welcome', title: 'Welcome, with matches', when: 'Right after they confirm, when something matches today.', type: 'alert-digest' },
      { key: 'welcome-empty', title: 'Welcome, no matches yet', when: 'Right after they confirm, when nothing matches.', type: 'alert-zero-match-welcome' },
      { key: 'manage-link', title: 'Manage link', when: 'To a subscriber who asks for a link to their alerts.', type: 'manage-link' },
      { key: 'email-change', title: 'Confirm a new address', when: 'To the new address, when someone moves their alerts to it.', type: 'email-change-confirm' },
    ],
  },
  {
    group: 'Alerts',
    emails: [
      { key: 'digest', title: 'Digest for one alert', when: 'Daily, weekly or monthly, as the subscriber chose, and only when something is new. “Instant” alerts use it too, within a day.', type: 'alert-digest' },
      { key: 'combined', title: 'Digest for several alerts', when: 'In place of separate digests, when one person has two or more alerts due.', type: 'combined-digest' },
      { key: 'price-drop', title: 'Price drop', when: 'To people watching one listing, the day after its price falls.', type: 'price-drop' },
      { key: 'unavailable', title: 'No longer available', when: 'To people watching one listing, once, when it sells or closes.', type: 'listing-unavailable' },
      { key: 'back', title: 'Back on the market', when: 'To people who watched a listing that closed, once, if it returns.', type: 'listing-back-on-market' },
      { key: 'widen', title: 'Widen your search', when: 'To subscribers whose alert has never matched anything, once.', type: 'widen-suggestion', needs: ['alerts', 'widen_suggested_at'] },
      { key: 'repermission', title: 'Still want these?', when: 'To subscribers who haven’t opened an email in a long time, once.', type: 'repermission', needs: ['alerts', 'repermission_sent_at'] },
    ],
  },
  {
    group: 'Daily matches',
    emails: [
      { key: 'match-pilot', title: 'Partnerships that may fit', when: 'To members looking for a share, daily, when a partnership fits their post. Each match is sent once.', type: 'match-alert', needs: ['match_email_pairs', 'side'] },
      { key: 'match-owner', title: 'Pilots who may fit', when: 'To members who posted a partnership, daily, when a pilot fits it. Each match is sent once.', type: 'match-alert', needs: ['match_email_pairs', 'side'] },
    ],
  },
  {
    group: 'To you only',
    emails: [
      { key: 'admin-weekly', title: 'Weekly alert numbers', when: 'To admins, every Monday.', type: 'admin-alert-funnel-weekly' },
      { key: 'admin-selfcheck', title: 'Alert sign-up is broken', when: 'To admins, when the daily test sign-up fails.', type: 'admin-alert-selfcheck-failure' },
      { key: 'admin-dns', title: 'Email setup is broken', when: 'To admins, when a daily check finds a problem that could send our email to spam.', type: 'admin-alert-dns-failure' },
    ],
  },
]

/** Copies an admin sends to their own inbox from the admin pages. */
export const ADMIN_TEST_TYPES = /^admin-(preview-|alert-digest-replay$)/

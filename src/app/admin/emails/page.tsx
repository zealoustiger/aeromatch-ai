import {
  buildAlertConfirmEmail,
  buildManageLinkEmail,
  buildAlertEmailChangeConfirmEmail,
  buildNewMessageEmail,
  buildMissedMessageEmail,
  buildSeedInquiryEmail,
  buildPriceDropEmail,
  buildListingUnavailableEmail,
  buildWidenSuggestionEmail,
  buildAlertDigestEmail,
  buildCombinedAlertDigestEmail,
  buildMatchAlertEmail,
  buildAlertZeroMatchWelcomeEmail,
  buildListingBackOnMarketEmail,
  buildRepermissionEmail,
  buildAdminAlertFunnelEmail,
  buildAdminCaptureSelfCheckFailureEmail,
  buildAdminDeliverabilityDnsFailureEmail,
  isEmailAllowed,
  withPostalAddress,
  type AlertDigestSample,
} from '@/lib/email'
import { getAlertDigestPreview } from '@/lib/alertMatchCounts'
import { createAdminClient } from '@/lib/supabase-admin'
import { getPlaceholderPhoto, pickRealPhoto } from '@/lib/aircraftPhotos'
import AdminPageHeader, { pickTab } from '@/components/AdminPageHeader'
import AdminSection from '@/components/AdminSection'
import AdminEmailPreviewCard, { type EmailStatus } from '@/components/AdminEmailPreviewCard'
import { getAdminEmail, isListedAdmin } from '@/lib/admin-auth'
import { EMAIL_CATALOG, type EmailCatalogEntry } from '@/lib/emailCatalog'
import { listSentEmails, type SentEmail } from '@/lib/resendLog'
import { getAlertFunnelWeeklySnapshot } from '@/lib/alertFunnelWeekly'
import AdminAlertDigestReplay from '@/components/AdminAlertDigestReplay'
import { listReplayableAlerts } from '@/lib/alertDigestReplay'
import { adminReplayAlertDigest } from './actions'

export const metadata = { title: 'Emails', robots: { index: false } }
export const dynamic = 'force-dynamic'

const TABS = [
  { key: 'all', label: 'All emails' },
  { key: 'sent', label: 'Sent history' },
  { key: 'replay', label: 'Replay a digest' },
] as const

const SITE_URL = 'https://clubhanger.com'

const MATCH_SAMPLE: AlertDigestSample = {
  title: 'IFR pilot looking for a 1/3 share',
  photoUrl: null,
  isPlaceholder: false,
  year: null,
  ttaf: null,
  lookingFor: '250 hours · PPL, IFR',
  location: 'San Jose, CA',
  price: null,
  url: `${SITE_URL}/partnerships/seeking`,
  memberPost: true,
  why: ['About 27 miles from KSQL', 'Asked for a 1/3 share'],
  check: ['No budget is listed'],
}

type Built = { subject: string; html: string; text: string }

/** Asked of the live settings and database, so it can't go stale. */
async function getStatus(entry: EmailCatalogEntry, adminEmail: string): Promise<EmailStatus> {
  if (entry.needs) {
    const [table, column] = entry.needs
    const { error } = await createAdminClient().from(table).select(column).limit(1)
    if (error) return 'setup'
  }
  if (!entry.type) return 'on'
  const to = entry.type.startsWith('admin-') ? adminEmail : 'anyone@example.com'
  return isEmailAllowed(to, entry.type) ? 'on' : 'paused'
}

function formatSentAt(iso: string | null): string {
  if (!iso) return ''
  return new Date(iso).toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone: 'America/Los_Angeles',
  })
}

const SENT_STATUS: Record<string, string> = {
  bounced: 'bg-rose-50 text-rose-700',
  complained: 'bg-rose-50 text-rose-700',
  failed: 'bg-rose-50 text-rose-700',
  opened: 'bg-emerald-50 text-emerald-700',
  clicked: 'bg-emerald-50 text-emerald-700',
}

function SentHistory({ sent }: { sent: SentEmail[] | null }) {
  if (!sent)
    return (
      <p className="text-sm text-slate-500">
        Couldn&apos;t read the history from Resend. The site&apos;s Resend key may only be allowed to send.
      </p>
    )
  if (!sent.length) return <p className="text-sm text-slate-500">Nothing in Resend&apos;s latest 100 emails.</p>
  return (
    <div className="max-h-[70vh] overflow-auto">
      <table className="w-full text-left text-sm">
        <thead className="sticky top-0 bg-white text-xs text-slate-500">
          <tr>
            <th className="py-2 pr-4 font-medium">Sent (Pacific)</th>
            <th className="py-2 pr-4 font-medium">To</th>
            <th className="py-2 pr-4 font-medium">Subject</th>
            <th className="py-2 font-medium">Status</th>
          </tr>
        </thead>
        <tbody>
          {sent.map((e) => (
            <tr key={e.id} className="border-t border-slate-100 align-top">
              <td className="whitespace-nowrap py-2 pr-4 text-slate-500">{formatSentAt(e.at)}</td>
              <td className="py-2 pr-4 text-slate-700">{e.to.join(', ')}</td>
              <td className="py-2 pr-4">
                <a
                  href={`/api/admin/sent-email?id=${encodeURIComponent(e.id)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sky-700 hover:underline"
                >
                  {e.subject}
                </a>
              </td>
              <td className="py-2">
                <span
                  className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${SENT_STATUS[e.status] ?? 'bg-slate-100 text-slate-600'}`}
                >
                  {e.status}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

// One genuinely on-sale aircraft whose most recent price change was a real
// decrease, for an honest price-drop preview. Returns null (never a guessed
// before/after price) when no live row currently qualifies.
async function getSamplePriceDropListing() {
  const admin = createAdminClient()
  const { data } = await admin
    .from('aircraft_for_sale')
    .select('id, make, model, year, asking_price, previous_price, images, location, price_changed_at')
    .eq('status', 'active')
    .not('previous_price', 'is', null)
    .order('price_changed_at', { ascending: false })
    .limit(20)
  const row = (data ?? []).find((r) => r.previous_price != null && r.asking_price != null && r.previous_price > r.asking_price)
  if (!row) return null
  return {
    title: [row.year, row.make, row.model].filter(Boolean).join(' ') || 'Aircraft',
    photoUrl: pickRealPhoto(row.images) ?? getPlaceholderPhoto(row.make ?? ''),
    previousPrice: row.previous_price as number,
    askingPrice: row.asking_price as number,
    listingUrl: `${SITE_URL}/aircraft/listing/${row.id}`,
  }
}

export default async function AdminEmailsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | undefined>>
}) {
  // Checked here too: this page reads members' addresses, and the layout's own
  // check doesn't stop the page from running.
  const adminEmail = await getAdminEmail()
  if (!adminEmail || !isListedAdmin(adminEmail)) return null

  const tab = pickTab(TABS, (await searchParams).tab)
  return (
    <>
      <AdminPageHeader
        title="Emails"
        lead="Every email ClubHanger can send, what went out, and a way to replay a digest."
        path="/admin/emails"
        tabs={TABS}
        tab={tab}
      />
      <div key={tab} className="space-y-3">
        {tab === 'all' && <AllEmails adminEmail={adminEmail} />}
        {tab === 'sent' && <SentTab />}
        {tab === 'replay' && <ReplayTab />}
      </div>
    </>
  )
}

async function SentTab() {
  const sent = await listSentEmails()
  return (
    <AdminSection title="Latest 100 emails" sub="From Resend. Open a subject to see the exact email" open>
      <p className="mb-3 text-sm text-slate-500">
        Emails the pause holds back are not here, and neither are sign-in links.
      </p>
      <SentHistory sent={sent} />
    </AdminSection>
  )
}

async function ReplayTab() {
  const [alerts, initial] = await Promise.all([
    listReplayableAlerts(),
    // Render the most recently-digested alert straight away, so the page is
    // useful without a click. `send: false` — this only builds the email.
    // Caught, so a failed replay doesn't take the page down.
    adminReplayAlertDigest({ send: false }).catch(() => null),
  ])
  return <AdminAlertDigestReplay alerts={alerts} initial={initial?.ok ? initial : null} />
}

async function AllEmails({ adminEmail }: { adminEmail: string }) {
  const [aircraftPreview, partnershipPreview, priceDropListing, funnel, statuses] = await Promise.all([
    getAlertDigestPreview('/aircraft', 3),
    getAlertDigestPreview('/partnerships', 2),
    getSamplePriceDropListing(),
    getAlertFunnelWeeklySnapshot().catch(() => null),
    Promise.all(
      EMAIL_CATALOG.flatMap((g) => g.emails).map(async (e) => [e.key, await getStatus(e, adminEmail)] as const)
    ).then((rows) => Object.fromEntries(rows) as Record<string, EmailStatus>),
  ])

  const manageUrl = `${SITE_URL}/alerts/manage?token=preview`
  const unsubscribeUrl = `${SITE_URL}/api/alerts/unsubscribe?token=preview`

  const built: Record<string, Built> = {
    confirm: buildAlertConfirmEmail({
      context: 'Cessna 172',
      confirmUrl: `${SITE_URL}/api/alerts/confirm?token=preview`,
      manageUrl,
      unsubscribeUrl,
      preview: aircraftPreview ? { count: aircraftPreview.count, samples: aircraftPreview.samples } : null,
    }),
    'manage-link': buildManageLinkEmail({ manageUrl }),
    'email-change': buildAlertEmailChangeConfirmEmail({
      oldEmail: 'old-address@example.com',
      confirmUrl: `${SITE_URL}/api/alerts/change-email/confirm?token=preview`,
      manageUrl,
    }),
    'new-message': buildNewMessageEmail({
      threadUrl: `${SITE_URL}/messages/preview`,
      listingTitle: '2011 Pipistrel Virus SW100',
      senderName: 'Pat',
      senderEmail: 'buyer@example.com',
      messages: ["Hi, is the share still available? I'd like to learn more about the group, scheduling and costs."],
    }),
    'seed-inquiry': buildSeedInquiryEmail({
      personaName: 'Jordan R.',
      listingTitle: '2015 Cessna 172S Skyhawk',
      listingUrl: `${SITE_URL}/aircraft/listing/preview`,
      threadUrl: `${SITE_URL}/messages/preview`,
      inquirerEmail: 'buyer@example.com',
      body: "Hi — is this still available? I'd love to schedule a look this weekend.",
    }),
    'price-drop': buildPriceDropEmail(
      priceDropListing
        ? {
            title: priceDropListing.title,
            photoUrl: priceDropListing.photoUrl,
            previousPrice: priceDropListing.previousPrice,
            askingPrice: priceDropListing.askingPrice,
            listingUrl: priceDropListing.listingUrl,
            manageUrl,
            unsubscribeUrl,
            frequencyUrl: `${SITE_URL}/api/alerts/frequency?token=preview`,
          }
        : {
            title: '2013 Cessna 172S Skyhawk',
            photoUrl: getPlaceholderPhoto('cessna'),
            previousPrice: 200_000,
            askingPrice: 180_000,
            listingUrl: `${SITE_URL}/aircraft/listing/preview`,
            manageUrl,
            unsubscribeUrl,
            frequencyUrl: `${SITE_URL}/api/alerts/frequency?token=preview`,
          }
    ),
    unavailable: buildListingUnavailableEmail({
      title: '2013 Cessna 172S Skyhawk',
      browseUrl: `${SITE_URL}/aircraft`,
      manageUrl,
      unsubscribeUrl,
    }),
    widen: buildWidenSuggestionEmail({
      context: 'Cessna 172 in Wyoming',
      widenDescription: 'Show all Cessna 172 listings nationwide',
      widenCount: 14,
      widenNoun: 'listing',
      manageUrl,
      unsubscribeUrl,
      samples: aircraftPreview?.samples ?? [],
    }),
    digest: buildAlertDigestEmail({
      context: 'Cessna 172',
      newCount: aircraftPreview?.samples.length ?? 0,
      dropCount: 0,
      listingsUrl: `${SITE_URL}/aircraft?make=Cessna&model=172`,
      manageUrl,
      unsubscribeUrl,
      samples: aircraftPreview?.samples ?? [],
    }),
    combined: buildCombinedAlertDigestEmail({
      manageUrl,
      unsubscribeUrl,
      sections: [
        {
          context: 'Cessna 172',
          newCount: aircraftPreview?.samples.length ?? 0,
          dropCount: 0,
          listingsUrl: `${SITE_URL}/aircraft?make=Cessna&model=172`,
          samples: aircraftPreview?.samples ?? [],
        },
        {
          context: 'Partnerships',
          newCount: partnershipPreview?.samples.length ?? 0,
          dropCount: 0,
          listingsUrl: `${SITE_URL}/partnerships`,
          samples: partnershipPreview?.samples ?? [],
        },
      ],
    }),
    'match-pilot': buildMatchAlertEmail({
      side: 'pilot',
      postTitle: 'IFR pilot looking for a 1/3 share',
      postUrl: `${SITE_URL}/partnerships/seeking`,
      matches: (partnershipPreview?.samples.length ? partnershipPreview.samples : [MATCH_SAMPLE]).slice(0, 1).map((m) => ({
        ...m,
        why: ['About 27 miles from KRHV', '1/3 share, a size you asked for'],
      })),
      total: 1,
      browseUrl: `${SITE_URL}/partnerships`,
      unsubscribeUrl: `${SITE_URL}/api/match-emails/unsubscribe?token=preview`,
    }),
    'match-owner': buildMatchAlertEmail({
      side: 'owner',
      postTitle: '2000 Cessna 182S 1/3 share',
      postUrl: `${SITE_URL}/partnerships`,
      matches: [MATCH_SAMPLE],
      total: 1,
      browseUrl: `${SITE_URL}/partnerships/seeking`,
      unsubscribeUrl: `${SITE_URL}/api/match-emails/unsubscribe?token=preview`,
    }),
    'missed-message': buildMissedMessageEmail({
      threadUrl: `${SITE_URL}/messages/preview`,
      listingsUrl: `${SITE_URL}/listings`,
      listingTitle: '2011 Pipistrel Virus SW100',
      ownerName: 'Sam',
      sentOn: 'November 22',
      messages: ['Hi, is the share still available?'],
      senderEmail: 'buyer@example.com',
    }),
    'message-reminder': buildNewMessageEmail({
      threadUrl: `${SITE_URL}/messages/preview`,
      listingTitle: '2011 Pipistrel Virus SW100',
      senderName: 'Pat',
      senderEmail: 'buyer@example.com',
      messages: ['Hi, is the share still available?'],
      reminder: true,
    }),
    welcome: buildAlertDigestEmail({
      context: 'Cessna 172',
      newCount: aircraftPreview?.samples.length ?? 0,
      dropCount: 0,
      listingsUrl: `${SITE_URL}/aircraft?make=Cessna&model=172`,
      manageUrl,
      unsubscribeUrl,
      samples: aircraftPreview?.samples ?? [],
      firstSend: true,
    }),
    'welcome-empty': buildAlertZeroMatchWelcomeEmail({
      context: 'Cessna 172 in Wyoming',
      frequency: 'weekly',
      manageUrl,
      unsubscribeUrl,
    }),
    back: buildListingBackOnMarketEmail({
      title: '2013 Cessna 172S Skyhawk',
      listingUrl: `${SITE_URL}/aircraft`,
      manageUrl,
      unsubscribeUrl,
    }),
    repermission: buildRepermissionEmail({ context: 'Cessna 172', manageUrl, unsubscribeUrl }),
    ...(funnel && { 'admin-weekly': buildAdminAlertFunnelEmail(funnel, `${SITE_URL}/admin/alerts`) }),
    'admin-selfcheck': buildAdminCaptureSelfCheckFailureEmail({ step: 'confirm', dashboardUrl: `${SITE_URL}/admin/alerts` }),
    'admin-dns': buildAdminDeliverabilityDnsFailureEmail({
      domain: 'clubhanger.com',
      failingChecks: ['SPF'],
      dashboardUrl: `${SITE_URL}/admin/alerts`,
    }),
  }
  built['confirm-reminder'] = built.confirm

  const count = Object.values(statuses).length
  const on = Object.values(statuses).filter((s) => s === 'on').length

  return (
    <>
      <p className="text-sm text-slate-500">
        {`${count} kinds, ${on} on right now. `}Previews use current listings where they can, and made-up people.
        &ldquo;Send to my inbox&rdquo; only ever goes to you.
      </p>
      {EMAIL_CATALOG.map(({ group, emails }) => {
        const off = emails.filter((e) => statuses[e.key] !== 'on').length
        return (
          <AdminSection
            key={group}
            title={group}
            sub={`${emails.length} ${emails.length === 1 ? 'email' : 'emails'}`}
            badge={off ? { text: `${off} off`, tone: 'warn' } : { text: 'All on', tone: 'good' }}
            open={off > 0}
            flush
          >
            <div className="divide-y divide-slate-100">
              {emails.map((e) => (
                <AdminEmailPreviewCard
                  key={e.key}
                  name={e.key}
                  title={e.title}
                  when={e.when}
                  status={statuses[e.key]}
                  built={built[e.key] ? (/unsubscribe/i.test(built[e.key].html) ? withPostalAddress(built[e.key]) : built[e.key]) : null}
                />
              ))}
            </div>
          </AdminSection>
        )
      })}
    </>
  )
}

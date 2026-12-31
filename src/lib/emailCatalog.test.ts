/** Run: node --experimental-strip-types --test src/lib/emailCatalog.test.ts */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isEmailAllowed, withPostalAddress } from './email.ts'
import { ADMIN_TEST_TYPES, EMAIL_CATALOG } from './emailCatalog.ts'

const all = EMAIL_CATALOG.flatMap((g) => g.emails)

test('every email the code sends is on the admin Emails page', () => {
  const sent = new Set<string>()
  const src = join(import.meta.dirname, '..')
  for (const f of readdirSync(src, { recursive: true, encoding: 'utf8' })) {
    if (!/\.tsx?$/.test(f) || /\.test\./.test(f)) continue
    for (const [, value] of readFileSync(join(src, f), 'utf8').matchAll(/emailType: ([^\n]*)/g))
      for (const [, type] of value.matchAll(/['`]([a-z][a-z-]+)/g)) sent.add(type)
  }
  assert.ok(sent.size > 10, 'found the senders')
  const listed = new Set(all.map((e) => e.type))
  const missing = [...sent].filter((t) => !listed.has(t) && !ADMIN_TEST_TYPES.test(t))
  assert.deepEqual(missing, [])
  assert.deepEqual([...listed].filter((t) => t && !sent.has(t)), [], 'listed but never sent')
})

// Catches a new email that reuses an existing emailType.
test('every email template is previewed on the admin Emails page', () => {
  const read = (f: string) => readFileSync(join(import.meta.dirname, f), 'utf8')
  const page = read('../app/admin/emails/page.tsx')
  const builders = [...read('email.ts').matchAll(/^export function (build\w+Email)\(/gm)].map((m) => m[1])
  assert.ok(builders.length > 10, 'found the templates')
  assert.deepEqual(builders.filter((b) => !page.includes(`${b}(`)), [])
})

test('keys are unique', () => {
  assert.equal(new Set(all.map((e) => e.key)).size, all.length)
})

test('with no mailing address set, alerts are held but emails people asked for are not', () => {
  const allowed = (type: string) => isEmailAllowed('stranger@example.com', type)
  for (const type of ['alert-confirm', 'email-change-confirm', 'manage-link']) assert.equal(allowed(type), true, type)
  for (const type of ['alert-digest', 'match-alert', 'price-drop']) assert.equal(allowed(type), false, type)
})

test('the mailing address goes in both versions, escaped', () => {
  const e = withPostalAddress({ html: '<body><p>Hi</p></body>', text: 'Hi' }, '1 A & B St')
  assert.match(e.html, /Hi<\/p><p[^>]*>ClubHanger &middot; 1 A &amp; B St<\/p>\s*<\/body>/)
  assert.equal(e.text, 'Hi\n\nClubHanger, 1 A & B St')
  assert.equal(withPostalAddress(e, ''), e)
})

test('"widen your search" is held for everyone, but an admin can still send themselves a copy', () => {
  assert.equal(isEmailAllowed('zealoustiger@gmail.com', 'widen-suggestion'), false)
  assert.equal(isEmailAllowed('zealoustiger@gmail.com', 'alert-digest'), true)
  assert.equal(isEmailAllowed('zealoustiger@gmail.com', 'admin-preview-widen'), true)
})

test('the hold also applies once alerts are open to everyone, and lifts with its setting', async () => {
  const saved = { ...process.env }
  const load = async (env: Record<string, string>, tag: string) => {
    Object.assign(process.env, env)
    return (await import(`./email.ts?${tag}`)) as typeof import('./email.ts')
  }
  try {
    const open = await load({ EMAIL_POSTAL_ADDRESS: '1 Main St' }, 'open')
    assert.equal(open.isEmailAllowed('stranger@example.com', 'widen-suggestion'), false)
    assert.equal(open.isEmailAllowed('stranger@example.com', 'match-alert'), true)
    const lifted = await load({ EMAIL_POSTAL_ADDRESS: '1 Main St', EMAIL_HELD_TYPES: '' }, 'lifted')
    assert.equal(lifted.isEmailAllowed('stranger@example.com', 'widen-suggestion'), true)
  } finally {
    process.env = saved
  }
})

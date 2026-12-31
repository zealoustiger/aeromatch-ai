/** Run: node --experimental-strip-types --test src/lib/emailCatalog.test.ts */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { isEmailAllowed } from './email.ts'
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

test('the pause holds alerts, not emails people asked for', () => {
  const allowed = (type: string) => isEmailAllowed('stranger@example.com', type)
  for (const type of ['alert-confirm', 'email-change-confirm', 'manage-link']) assert.equal(allowed(type), true, type)
  for (const type of ['alert-digest', 'match-alert', 'price-drop']) assert.equal(allowed(type), false, type)
})

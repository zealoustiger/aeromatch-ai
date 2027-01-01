/** Run: node --experimental-strip-types --test src/lib/adminMenu.test.ts */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ADMIN_MENU, ADMIN_PAGES_WITHOUT_MENU, isActivePage, readMenuState, writeMenuState } from './adminMenu.ts'

const hrefs = ADMIN_MENU.flatMap((g) => g.items.map((i) => i.href))

test('every admin page can be reached from the menu, and every menu link has a page', () => {
  const dir = join(import.meta.dirname, '../app/admin')
  const pages = readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => /(^|\/)page\.tsx$/.test(f))
    .filter((f) => !/redirect\('/.test(readFileSync(join(dir, f), 'utf8')))
    .map((f) => `/admin/${f}`.replace(/\/page\.tsx$/, ''))
  const missing = pages.filter(
    (p) => !ADMIN_PAGES_WITHOUT_MENU.includes(p) && !hrefs.some((h) => isActivePage(h, p))
  )
  assert.deepEqual(missing, [])
  assert.deepEqual(hrefs.filter((h) => !pages.includes(h)), [])
})

test('exactly one menu item is active on any page', () => {
  for (const p of [...hrefs, '/admin/listings/sample'])
    assert.equal(hrefs.filter((h) => isActivePage(h, p)).length, 1, p)
})

test('the menu state survives a round trip and ignores junk', () => {
  assert.deepEqual(readMenuState(undefined), { narrow: false, closed: ['Build'] })
  const state = { narrow: true, closed: ['Inbox', 'Growth'] }
  assert.deepEqual(readMenuState(writeMenuState(state)), state)
  assert.deepEqual(readMenuState(writeMenuState({ narrow: false, closed: [] })), { narrow: false, closed: [] })
  assert.deepEqual(readMenuState('<script>'), { narrow: false, closed: [] })
})

test('every admin page checks who is asking before it loads anything', () => {
  // The layout's check only hides a page: its data would still reach the browser.
  const dir = join(import.meta.dirname, '../app/admin')
  const open = readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((f) => /(^|\/)page\.tsx$/.test(f))
    .filter((f) => {
      const src = readFileSync(join(dir, f), 'utf8')
      if (/redirect\('/.test(src)) return false
      const body = src.slice(src.indexOf('export default'))
      const check = body.search(/getAdminEmail\(\)/)
      const load = body.search(/createAdminClient\(|getAdminDoc\(|\.from\(|Promise\.all/)
      return check < 0 || !/return null/.test(body.slice(check, check + 120)) || (load >= 0 && load < check)
    })
  assert.deepEqual(open, [])
})

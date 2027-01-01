import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isFromUnsubscribePage } from './unsubscribeRequest.ts'

const post = (body?: BodyInit) => new Request('https://example.com/unsubscribe?token=t', { method: 'POST', body })

test('the page button is recognized', async () => {
  assert.equal(await isFromUnsubscribePage(post(new URLSearchParams({ from_page: '1' }))), true)
})

test('mail app one-click requests are not mistaken for the button', async () => {
  assert.equal(await isFromUnsubscribePage(post(new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }))), false)
  const multipart = new FormData()
  multipart.set('List-Unsubscribe', 'One-Click')
  assert.equal(await isFromUnsubscribePage(post(multipart)), false)
  assert.equal(await isFromUnsubscribePage(post()), false)
})

test('opening an email link never changes anything', () => {
  for (const [file, write] of [
    ['alerts/unsubscribe', 'applyUnsubscribe('],
    ['match-emails/unsubscribe', 'stopMatchEmails('],
    ['alerts/snooze', 'snoozeAlertByToken('],
    ['alerts/frequency', 'applyFrequency'],
    ['alerts/digest-cross-sell', '.insert('],
    ['alerts/digest-feedback', '.insert('],
    ['alerts/confirm-email-change', '.update('],
  ]) {
    const src = readFileSync(new URL(`../app/api/${file}/route.ts`, import.meta.url), 'utf8')
    const get = src.slice(src.indexOf('export async function GET'), src.indexOf('export async function POST'))
    assert.ok(get.length > 0)
    assert.ok(!get.includes(write), `${file} GET must not call ${write}`)
  }
})

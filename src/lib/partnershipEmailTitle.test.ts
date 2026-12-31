/** Run: node --experimental-strip-types --test src/lib/partnershipEmailTitle.test.ts */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { partnershipEmailTitle } from './partnershipEmailTitle.ts'

test('partnership title: real make/model wins, "Unknown" never prints', () => {
  assert.equal(partnershipEmailTitle({ make: 'Piper', model: 'PA-140', year: 1966, title: 'x' }), '1966 Piper PA-140')
  assert.equal(partnershipEmailTitle({ make: 'Cessna', model: 'Unknown', year: null }), 'Cessna')
  assert.equal(
    partnershipEmailTitle({ make: 'Unknown', model: 'Unknown', year: null, title: ' Wanted: IFR lease ' }),
    'Wanted: IFR lease'
  )
  assert.equal(partnershipEmailTitle({ make: 'Unknown', model: null, year: null, title: null }), 'Aircraft partnership')
})

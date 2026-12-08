import assert from 'node:assert/strict'
import test from 'node:test'
import { countsTowardStatus, getStatusBreakdown } from '../src/utils/calculations.js'

test('excluded flight projections stay out of planned points and can be counted again', () => {
  const today = '2026-12-08'
  const projected = { type: 'flight', date: '2026-12-17', statusPoints: 1232 }
  const pastProjection = { ...projected, date: today, countsTowardStatus: true }
  const booked = { ...projected, date: today, importedFrom: 'gmail_sync', statusPoints: 3682 }

  assert.equal(countsTowardStatus(pastProjection, today), false)
  assert.deepEqual(getStatusBreakdown([booked, pastProjection, projected], [], today).flights, { earned: 3682, planned: 1232 })
  assert.deepEqual(getStatusBreakdown([booked, { ...projected, countsTowardStatus: false }], [], today).flights, { earned: 3682, planned: 0 })
  assert.deepEqual(getStatusBreakdown([booked, { ...projected, countsTowardStatus: true }], [], today).flights, { earned: 3682, planned: 1232 })
})

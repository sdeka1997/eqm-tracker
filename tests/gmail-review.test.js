import test from 'node:test'
import assert from 'node:assert/strict'
import { gmailReplacement, saveGmailReview } from '../src/utils/gmailReview.js'

test('cancellation suppresses matching bookings in either order, including codeshare aliases', async () => {
  const cancelled = { type: 'cancellation', confirmationNumber: 'AS123' }
  const flight = { type: 'flight', confirmationNumber: 'AA456', confirmationNumbers: ['AA456', 'AS123'] }
  const other = { type: 'flight', confirmationNumber: 'OTHER' }
  for (const results of [[flight, cancelled, other], [cancelled, flight, other]]) {
    const queued = []
    const report = await saveGmailReview(results, {
      onAddPending: entry => { queued.push(entry); return true },
      onFlagCancellation: () => false,
    })
    assert.deepEqual(queued, [other])
    assert.equal(report.suppressed, 1)
  }
})

test('changed itinerary identifies only the eligible leg and leaves existing data intact on a queue failure', async () => {
  const outbound = { id: 'out', origin: 'DFW', destination: 'SEA', date: '2026-12-10', flightNumber: 'AS 123' }
  const inbound = { id: 'return', origin: 'SEA', destination: 'DFW', date: '2026-12-12', flightNumber: 'AS 456' }
  const confirmed = [outbound, inbound]
  const flight = { ...outbound, date: '2026-12-11', confirmationNumber: 'BOOKED' }
  const { replacement } = gmailReplacement(flight, new Map([['BOOKED', confirmed]]))
  assert.equal(replacement.id, 'out')
  await assert.rejects(saveGmailReview([flight], {
    onAddPending: () => { throw new Error('queue write failed') },
  }), /queue write failed/)
  assert.deepEqual(confirmed, [outbound, inbound])
})

test('credited or ambiguous legs have no inferred replacement', () => {
  const flight = { origin: 'DFW', destination: 'SEA', date: '2026-12-10', confirmationNumber: 'BOOKED', flightNumber: 'AS 123' }
  const old = { ...flight, flightNumber: 'AS 321' }
  for (const legs of [
    [{ ...old, id: 'credited', alaskaFlightKey: 'key' }],
    [{ ...old, id: 'one' }, { ...old, id: 'two' }],
  ]) {
    assert.deepEqual(gmailReplacement(flight, new Map([['BOOKED', legs]])), { related: true })
  }
})

test('an unchanged leg in a changed itinerary stays confirmed', () => {
  const flight = { origin: 'DFW', destination: 'SEA', date: '2026-12-10', confirmationNumber: 'BOOKED', flightNumber: 'AS123' }
  const existing = { ...flight, id: 'saved', flightNumber: 'AS 123' }
  assert.deepEqual(gmailReplacement(flight, new Map([['BOOKED', [existing]]])), { related: true, unchanged: true })
})

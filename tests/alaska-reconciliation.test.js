import assert from 'node:assert/strict'
import test from 'node:test'
import { cardSpendReviewItems, compareAlaskaActivity, compareStatusTotals, parseAlaskaActivity } from '../src/utils/alaskaReconciliation.js'
import { canUseCreditedMiles } from '../src/utils/calculations.js'

test('an exact Alaska correction records the match and keeps its route distance', () => {
  const report = parseAlaskaActivity('Date,Activity,Status,Points,Bonus Points,Total Points,Status Points\n'
    + '11/24/2026,PHL-MAD AA740,Credited,3682,0,3682,3682')
  const flight = { id: 'flight', type: 'flight', importedFrom: 'gmail_sync', date: '2026-11-24', flightNumber: 'AA 740',
    origin: 'PHL', destination: 'MAD', bookingType: 'award', distanceMiles: 3672, statusPoints: 3672 }
  const [row] = compareAlaskaActivity(report, [flight], { today: '2026-12-08' }).rows
  assert.equal(row.trackerFlightId, flight.id)
  assert.deepEqual(row.change.data, { statusPoints: 3682, alaskaFlightKey: report.rows[0].key })
  const manual = { ...flight, statusPoints: 3680, statusPointsSource: 'manual' }
  const [manualReview] = compareAlaskaActivity(report, [manual], { today: '2026-12-08' }).rows
  assert.deepEqual(manualReview.change.data, { ...row.change.data, statusPointsSource: null })
  const [sameCredit] = compareAlaskaActivity(report, [{ ...manual, statusPoints: 3682 }], { today: '2026-12-08' }).rows
  assert.equal(sameCredit.result, 'Match')
  assert.equal(sameCredit.change, null)
  assert.equal(canUseCreditedMiles({ ...flight, ...row.change.data }, 'distance'), true)
  assert.equal(canUseCreditedMiles({ ...flight, statusPoints: 500 }, 'distance'), false)
  assert.equal(canUseCreditedMiles({ ...flight, bookingType: 'partner_direct', fareOption: 'business' }, 'distance'), false)
  assert.equal(canUseCreditedMiles(flight, 'spend'), false)
})

test('card review includes posted charges and refunds within three days of either month boundary', () => {
  const activities = [
    { id: 'outside-before', date: '2025-12-28' },
    { id: 'prior-month-refund', date: '2025-12-29', amount: -3 },
    { id: 'january', date: '2026-01-15', amount: 6 },
    { id: 'next-month', date: '2026-02-02', amount: 4 },
    { id: 'future', date: '2026-02-03' },
    { id: 'outside-after', date: '2026-02-04' },
  ].map(item => ({ type: 'card_spend', ...item }))
  activities.push({ id: 'projection', type: 'card_projection', date: '2026-01-05' })

  const review = cardSpendReviewItems(activities, '2026-01-31', '2026-02-02')
  assert.deepEqual(review.month.map(item => item.id), ['january'])
  assert.deepEqual(review.nearby.map(item => item.id), ['prior-month-refund', 'next-month'])
})

test('a month with no remaining spend compares as zero after a posting date correction', () => {
  const report = {
    start: '2026-07-31', end: '2026-08-31',
    rows: [
      { id: 0, kind: 'card', date: '2026-07-31', points: 0, status: 'Credited' },
      { id: 1, kind: 'card', date: '2026-08-31', points: 4, status: 'Credited' },
    ],
  }
  const ledger = [{ type: 'card_spend', date: '2026-08-01', amount: 8 }]
  const { cardRows } = compareAlaskaActivity(report, ledger, { today: '2026-09-01' })
  assert.deepEqual(cardRows.map(row => [row.date, row.result, row.trackerPoints]), [
    ['2026-08-31', 'Match', 4],
    ['2026-07-31', 'Match', 0],
  ])
})

test('a negative carry balance explains zero points for a month missing an Alaska credit', () => {
  const report = {
    start: '2026-08-01', end: '2026-12-04',
    rows: [{ kind: 'card', status: 'Credited', date: '2026-10-31', points: 4 }],
  }
  const activities = [
    { date: '2026-08-08', amount: 0.75 }, { date: '2026-09-08', amount: -8 },
    { date: '2026-10-08', amount: 16 }, { date: '2026-11-28', amount: 6 },
  ].map(activity => ({ type: 'card_spend', ...activity }))

  const { cardRows } = compareAlaskaActivity(report, activities, { today: '2026-12-07' })
  assert.deepEqual(cardRows.map(row => [row.date, row.result]), [
    ['2026-11-30', 'No Alaska credit in CSV'],
    ['2026-10-31', 'Match'],
    ['2026-09-30', 'N/A'],
    ['2026-08-31', 'No Alaska credit in CSV'],
  ])
})

test('totals compare the CSV dates and account for points before and after the export', () => {
  const report = {
    start: '2026-02-01',
    end: '2026-12-04',
    rows: [
      { kind: 'flight', date: '2026-02-03', points: 1400 },
      { kind: 'card', date: '2026-02-28', points: 6 },
      { kind: 'bonus', date: '2026-03-01', points: 10000 },
      { kind: 'other', date: '2026-11-28', points: 40 },
    ],
  }
  const activities = [
    { type: 'card_spend', date: '2026-01-31', amount: 21.50 },
    { type: 'card_spend', date: '2026-02-01', amount: 10.50 },
    { type: 'anniversary_bonus', date: '2026-03-01', statusPoints: 10000 },
    { type: 'flight', importedFrom: 'flighty', date: '2026-02-03', statusPoints: 1500 },
    { type: 'misc', date: '2026-11-28', statusPoints: 40 },
    { type: 'flight', importedFrom: 'flighty', date: '2026-12-07', statusPoints: 500 },
    { type: 'flight', importedFrom: 'flighty', date: '2026-12-07', statusPoints: 3672 },
    { type: 'flight', importedFrom: 'flighty', date: '2026-12-11', statusPoints: 2000 },
  ].map(activity => ({ ...activity, year: 2026 }))

  const { groups, totals } = compareStatusTotals(report, activities, 2026, '2026-12-07')
  assert.deepEqual(groups[0], { group: 'flights', alaska: 1400, tracker: 1500, difference: 100, before: 0, after: 4172, current: 5672 })
  assert.deepEqual(groups[1], { group: 'card', alaska: 6, tracker: 6, difference: 0, before: 10, after: 0, current: 16 })
  assert.deepEqual(groups[2], { group: 'bonus', alaska: 10000, tracker: 10000, difference: 0, before: 0, after: 0, current: 10000 })
  assert.deepEqual(totals, { alaska: 11446, tracker: 11546, difference: 100, before: 10, after: 4172, current: 15728 })
})

test('card spend ends at its latest monthly credit even when the CSV has later activity', () => {
  const report = {
    start: '2026-01-01',
    end: '2026-12-04',
    rows: [{ kind: 'card', date: '2026-10-31', points: 404 }],
  }
  const activities = [
    { date: '2026-10-25', amount: 808.50, source: 'bank_statement' },
    { date: '2026-11-26', amount: 2161.50, source: 'bank_statement' },
    { date: '2026-11-28', amount: 708.44, source: 'plaid' },
    { date: '2026-12-02', amount: 108, source: 'plaid' },
    { date: '2026-12-03', amount: 100, source: 'plaid', excludedFromCardPoints: true },
    { date: '2026-12-05', amount: 3202, source: 'plaid' },
  ].map(activity => ({ type: 'card_spend', year: 2026, cardLast4: '3182', ...activity }))
  const periods = [
    { accountLast4: '3182', end: '2026-11-26' },
    { accountLast4: '3182', end: '2026-10-26' },
  ]

  const { end, cardEnd, groups, totals, plaidCompared, plaidLater } = compareStatusTotals(report, activities, 2026, '2026-12-07', periods)
  assert.equal(end, '2026-12-04')
  assert.equal(cardEnd, '2026-10-31')
  assert.deepEqual(groups[1], { group: 'card', alaska: 404, tracker: 404, difference: 0, before: 0, after: 3090, current: 3494 })
  assert.equal(totals.difference, 0)
  assert.deepEqual(plaidCompared, { points: 0, statementCutoff: null })
  assert.deepEqual(plaidLater, { points: 2009, statementCutoff: '2026-11-26' })
})

test('Plaid attribution uses the cutoff for its own card and accounts for carry and refunds', () => {
  const report = { start: '2026-11-26', end: '2026-12-04', rows: [] }
  const activities = [
    { date: '2026-11-24', amount: 8.50, source: 'bank_statement', cardLast4: '3182' },
    { date: '2026-11-29', amount: 1, source: 'plaid', cardLast4: '3182' },
    { date: '2026-11-30', amount: -1, source: 'plaid', cardLast4: '6410' },
    { date: '2026-11-30', amount: 3, source: 'plaid', cardLast4: '6410', statementMatchKey: 'verified' },
    { date: '2026-12-01', amount: 1.50, source: 'plaid', cardLast4: '3182' },
    { date: '2026-12-02', amount: 2, source: 'plaid', cardLast4: '6410' },
    { date: '2026-12-03', amount: 1, source: 'plaid', cardLast4: '9000' },
  ].map(activity => ({ type: 'card_spend', year: 2026, ...activity }))
  const periods = [
    { accountLast4: '3182', end: '2026-11-26' },
    { accountLast4: '6410', end: '2026-12-01' },
  ]

  const { cardEnd, totals, plaidCompared, plaidLater } = compareStatusTotals(report, activities, 2026, '2026-12-07', periods)
  assert.equal(cardEnd, null)
  assert.equal(totals.before, 4)
  assert.equal(totals.difference, 0)
  assert.equal(totals.after, 4)
  assert.equal(plaidCompared, null)
  assert.deepEqual(plaidLater, { points: 3, statementCutoff: null })
})

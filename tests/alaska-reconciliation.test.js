import assert from 'node:assert/strict'
import test from 'node:test'
import { cardSpendReviewItems, compareAlaskaActivity, compareStatusTotals } from '../src/utils/alaskaReconciliation.js'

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
  assert.deepEqual(groups[1], { group: 'card', alaska: 10006, tracker: 10006, difference: 0, before: 10, after: 0, current: 10016 })
  assert.deepEqual(totals, { alaska: 11446, tracker: 11546, difference: 100, before: 10, after: 4172, current: 15728 })
})

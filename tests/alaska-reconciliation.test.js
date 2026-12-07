import assert from 'node:assert/strict'
import test from 'node:test'
import { compareStatusTotals } from '../src/utils/alaskaReconciliation.js'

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

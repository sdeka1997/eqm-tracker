import assert from 'node:assert/strict'
import test from 'node:test'
import { planFlightBonuses } from '../src/utils/flightBonuses.js'
import { compareAlaskaActivity, compareStatusTotals, parseAlaskaActivity, verifiedAlaskaActivityIds } from '../src/utils/alaskaReconciliation.js'
import { getStatusBreakdown } from '../src/utils/calculations.js'
import { alaskaAuditReport, mergeAlaskaMonth, splitAlaskaExport } from '../src/utils/alaskaAudit.js'

const flight = { id: 'aa741', type: 'flight', importedFrom: 'gmail_sync', date: '2026-12-07', year: 2026,
  origin: 'MAD', destination: 'PHL', flightNumber: 'AA 741', statusPoints: 3682, distanceMiles: 3682 }
const report = parseAlaskaActivity('Date,Activity,Status,Points,Bonus Points,Total Points,Status Points\n'
  + '12/07/2026,MAD-PHL AA741,Credited,3682,0,3682,3682\n'
  + '12/07/2026,GLOBAL LOCALS – 10% STATUS POINTS INTL FLIGHT BONUS,Credited,0,369,369,369')

test('a flight and separate Global Locals credit reconcile independently and count once', () => {
  const initial = compareAlaskaActivity(report, [flight], { today: '2026-12-23' })
  const bonusRow = initial.rows.find(row => row.kind === 'other')
  assert.equal(bonusRow.points, 369)
  assert.equal(bonusRow.change.data.type, 'misc')
  const bonus = { id: 'bonus', year: 2026, ...bonusRow.change.data }
  const [{ data }] = planFlightBonuses(flight.id, [bonus], [bonus])
  const ledger = [flight, { ...bonus, ...data }]
  const comparison = compareAlaskaActivity(report, ledger, { today: '2026-12-23' })
  assert.deepEqual([...verifiedAlaskaActivityIds(comparison, '2026-12-23')], ['aa741', 'bonus'])
  assert.equal(comparison.rows.every(row => row.result === 'Match'), true)
  const totals = compareStatusTotals(report, ledger, 2026, '2026-12-23').totals
  assert.equal(totals.current, 4051)
  assert.equal(totals.difference, 0)
  const groups = compareStatusTotals(report, ledger, 2026, '2026-12-23').groups
  assert.equal(groups.find(group => group.group === 'flights').alaska, 4051)
  assert.equal(groups.find(group => group.group === 'flights').tracker, 4051)
  assert.equal(groups.find(group => group.group === 'misc').tracker, 0)
  assert.equal(flight.statusPoints, 3682)
})

test('linking and unlinking reclassify existing points without changing the total or original credit', () => {
  const bonus = { id: 'bonus', type: 'misc', date: flight.date, statusPoints: 369, description: 'Global Locals' }
  const lyft = { id: 'lyft', type: 'misc', date: flight.date, statusPoints: 45, description: 'Lyft' }
  const before = getStatusBreakdown([flight, bonus, lyft], [], '2026-12-23')
  const linked = getStatusBreakdown([flight, { ...bonus, linkedFlightId: flight.id }, lyft], [], '2026-12-23')
  assert.equal(before.flights.earned, 3682)
  assert.equal(before.misc.earned, 414)
  assert.equal(linked.flights.earned, 4051)
  assert.equal(linked.misc.earned, 45)
  assert.equal(linked.flights.earned + linked.misc.earned, before.flights.earned + before.misc.earned)
  assert.equal(getStatusBreakdown([{ ...bonus, linkedFlightId: 'deleted-flight' }], [], '2026-12-23').misc.earned, 369)
})

test('two saved overlapping CSVs keep one bonus credit and existing verification when it is linked', () => {
  const months = new Map()
  for (const [index, upload] of [report, { ...report, rows: report.rows.slice(1) }].entries()) {
    for (const [month, incoming] of splitAlaskaExport(upload)) {
      months.set(month, mergeAlaskaMonth(month, months.get(month), incoming, `csv-${index}`).data)
    }
  }
  const saved = alaskaAuditReport([...months.values()])
  const snapshot = JSON.stringify(saved)
  const row = compareAlaskaActivity(saved, [flight], { today: '2026-12-23' }).rows.find(row => row.kind === 'other')
  const bonus = { ...row.change.data, id: 'existing-bonus', year: 2026 }
  const before = compareStatusTotals(saved, [flight, bonus], 2026, '2026-12-23')
  const after = compareStatusTotals(saved, [flight, { ...bonus, linkedFlightId: flight.id }], 2026, '2026-12-23')
  assert.equal(saved.rows.filter(row => row.kind === 'other').length, 1)
  assert.equal(before.totals.alaska, 4051)
  assert.equal(after.totals.current, before.totals.current)
  assert.equal(after.totals.difference, 0)
  assert.equal(after.groups.find(group => group.group === 'flights').alaska, 4051)
  assert.equal(JSON.stringify(saved), snapshot)
})

test('a bonus keeps its own credit date and year even when linked to an earlier flight', () => {
  const priorFlight = { ...flight, date: '2025-12-30', year: 2025 }
  const bonus = { type: 'misc', id: 'late-credit', date: '2026-01-03', year: 2026, statusPoints: 369, linkedFlightId: flight.id }
  const ledger = [priorFlight, bonus]
  assert.equal(getStatusBreakdown([bonus], [], '2026-12-23', ledger).flights.earned, 369)
  assert.equal(getStatusBreakdown([bonus], [], '2026-01-01', ledger).flights.planned, 369)
})

test('a manually entered bonus is unverified until its own Alaska credit matches', () => {
  const bonus = { id: 'manual', type: 'misc', date: '2026-12-07', description: 'Global Locals', statusPoints: 369 }
  const comparison = compareAlaskaActivity(report, [flight, bonus], { today: '2026-12-23' })
  assert.equal(verifiedAlaskaActivityIds(comparison, '2026-12-23').has('manual'), false)
  const mismatch = compareAlaskaActivity(report, [{ ...flight, statusPoints: 4051 }], { today: '2026-12-23' })
  assert.equal(verifiedAlaskaActivityIds(mismatch, '2026-12-23').has(flight.id), false)
})

test('unlinking keeps the credit and validation rejects duplicate, conflicting, or invalid bonuses', () => {
  const bonus = { id: 'b', type: 'misc', linkedFlightId: flight.id, date: '2026-12-07', description: 'Bonus', statusPoints: 369 }
  assert.deepEqual(planFlightBonuses(flight.id, [], [bonus]), [{ original: bonus, data: { linkedFlightId: null } }])
  assert.throws(() => planFlightBonuses(flight.id, [bonus, bonus], [bonus]), /once/)
  assert.throws(() => planFlightBonuses('other', [bonus], [bonus]), /another flight/)
  for (const data of [{ statusPoints: -1 }, { statusPoints: 0.5 }, { date: '2026-02-30' }, { description: '' }]) {
    assert.throws(() => planFlightBonuses(flight.id, [{ ...bonus, ...data }], [bonus]))
  }
})

test('ambiguous duplicate CSV credits cannot verify one ledger entry twice', () => {
  const comparison = { rows: [1, 2].map(() => ({ trackerActivityId: 'bonus', result: 'Match', status: 'Credited', date: '2026-12-07' })) }
  assert.equal(verifiedAlaskaActivityIds(comparison, '2026-12-23').size, 0)
})

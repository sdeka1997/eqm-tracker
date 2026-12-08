import assert from 'node:assert/strict'
import test from 'node:test'
import { getCardMonths, getStatusBreakdown } from '../src/utils/calculations.js'
import { activeStatementLedger, archivedPlannedPurchases, canRestorePlaidPostingDate, confirmedCardFields, coveredPlaidDate, groupSavedStatements, knownAssignmentCards, planStatementImport, statementReviewKey,
  unassignedBankImports } from '../src/utils/statementCoverage.js'

const row = { date: '2026-01-26', purchaseDate: '2026-01-24', notes: 'Corner shop', amount: 10, excludedFromCardPoints: false }
const statement = { accountKey: 'bank-a', accountLast4: '1234', start: '2025-12-27', end: '2026-01-26', fingerprint: 'original', rows: [row] }
const estimate = { ...row, id: 'plaid', type: 'card_spend', source: 'plaid', cardLast4: '1234', plaidAccountId: 'plaid-a' }

test('saved statement gaps use inclusive dates and each card’s own coverage', () => {
  const february = { ...statement, start: '2026-01-27', end: '2026-02-26' }
  const april = { ...statement, start: '2026-03-27', end: '2026-04-26' }
  const marchOtherCard = { ...statement, accountKey: 'bank-b', accountLast4: '5678', start: '2026-02-27', end: '2026-03-26' }
  const [first, second] = groupSavedStatements([april, marchOtherCard, statement, february])

  assert.equal(first.latestEnd, '2026-04-26')
  assert.equal(first.gapCount, 1)
  assert.deepEqual(first.entries.map(entry => entry.period || entry), [
    april, { start: '2026-02-27', end: '2026-03-26' }, february, statement,
  ])
  assert.equal(second.gapCount, 0)
  assert.deepEqual(second.entries.map(entry => entry.period), [marchOtherCard])
})

test('card assignments offer known bank cards and reuse the account verified by the uploaded statement', () => {
  const manual = { ...row, type: 'card_spend', cardLast4: '5678' }
  const assumed = { ...estimate, id: 'another-bank-import', cardLast4: '9876', statementAccountKey: 'other-key' }
  const duplicate = { ...estimate, id: 'another-purchase' }
  assert.deepEqual(knownAssignmentCards([estimate, duplicate, manual, assumed]), [
    { last4: '1234', accountKey: undefined }, { last4: '9876', accountKey: 'other-key' },
  ])
  const verifiedCard = { last4: '1234', accountKey: 'bank-a' }
  assert.deepEqual(knownAssignmentCards([estimate, duplicate, manual], verifiedCard), [verifiedCard])
  assert.deepEqual(knownAssignmentCards([assumed, { ...assumed, id: 'collision', statementAccountKey: 'conflict' }]), [])
})

test('statement charges take over one card and date interval and can be undone without mutating the originals', () => {
  const outside = { ...estimate, id: 'after', date: '2026-01-27', postedDate: '2026-01-27' }
  const postingDate = { ...estimate, id: 'posting', date: '2026-01-27', postedDate: '2026-01-26' }
  const other = { ...estimate, id: 'other', cardLast4: '5678' }
  const manual = { ...row, type: 'card_spend', id: 'manual' }
  const bonus = { type: 'anniversary_bonus', date: row.date, id: 'bonus', statusPoints: 10000 }
  const records = [estimate, outside, postingDate, other, manual, bonus]
  const { periods, archived } = planStatementImport(records, [statement])
  assert.deepEqual(archived.map(item => item.id), ['plaid', 'posting'])
  const active = activeStatementLedger([...records, ...periods])
  assert.deepEqual(active.filter(item => !item.statementPeriodId).map(item => item.id), ['after', 'other', 'manual', 'bonus'])
  assert.equal(active.filter(item => item.statementPeriodId).length, 1)
  assert.equal(getCardMonths(active, 2026)[0].earned, 10020)
  assert.equal(getCardMonths(active, 2026)[0].live, 15)
  assert.equal(coveredPlaidDate(estimate, periods), true)
  assert.equal(coveredPlaidDate(outside, periods), false)
  assert.equal(coveredPlaidDate(other, periods), false)
  assert.deepEqual(activeStatementLedger(records), records)
})

test('a hidden Plaid charge can be restored only with a matching posted transaction outside coverage', () => {
  const periods = [{ ...statement, matchCardLast4: true }]
  const saved = { ...estimate, date: '2026-01-25', postedDate: '2026-01-25', plaidTxId: 'same-charge' }
  const incoming = { ...saved, date: '2026-01-27', postedDate: '2026-01-27' }
  assert.equal(canRestorePlaidPostingDate(saved, incoming, periods), true)
  assert.equal(canRestorePlaidPostingDate(saved, saved, periods), false)
  assert.equal(canRestorePlaidPostingDate(saved, { ...incoming, plaidTxId: 'other-charge' }, periods), false)
  assert.equal(canRestorePlaidPostingDate(saved, { ...incoming, cardLast4: '5678' }, periods), false)
  assert.equal(canRestorePlaidPostingDate(saved, { ...incoming, amount: -saved.amount }, periods), false)
  assert.equal(canRestorePlaidPostingDate({ ...saved, statementMatchKey: 'verified' }, incoming, periods), false)
})

test('the verified charge displays the original planned link when the statement match is unique', () => {
  const plannedAs = { type: 'card_projection', date: '2026-02-01', amount: 10, notes: 'Planned purchase' }
  const linked = { ...estimate, plannedAs }
  const plan = planStatementImport([linked], [statement])
  const records = [linked, ...plan.periods]

  assert.equal(plan.periods[0].rows[0].plannedSourceId, linked.id)
  assert.deepEqual(activeStatementLedger(records)[0].plannedAs, plannedAs)
  assert.deepEqual(archivedPlannedPurchases(records), [])
  assert.equal(getCardMonths(activeStatementLedger(records), 2026, '2026-01-30')[0].earned, 5)
  assert.equal(getCardMonths(activeStatementLedger(records), 2026, '2026-01-30')[0].planned, 0)
  assert.notEqual(statementReviewKey(plan), statementReviewKey(planStatementImport([estimate], [statement])))
  const dateRestored = activeStatementLedger([{ ...linked, date: '2026-01-27', postedDate: '2026-01-27' }, ...plan.periods])
  assert.equal(dateRestored.filter(entry => entry.plannedAs).length, 1)
  assert.equal(dateRestored.find(entry => entry.plannedAs).id, linked.id)
})

test('ambiguous and previously archived matches stay accessible through the archived planned-purchase list', () => {
  const linked = { ...estimate, plannedAs: { type: 'card_projection', date: '2026-02-01', amount: 10 } }
  const ambiguous = planStatementImport([linked], [{ ...statement, rows: [row, row] }])
  const records = [linked, ...ambiguous.periods]
  assert(activeStatementLedger(records).every(entry => !entry.plannedAs))
  assert.deepEqual(archivedPlannedPurchases(records), [linked])

  const previouslySaved = planStatementImport([estimate], [statement]).periods
  assert.deepEqual(archivedPlannedPurchases([linked, ...previouslySaved]), [linked])
})

test('statement-backed, live, and planned points use carry and keep posted bonuses in the baseline', () => {
  const activities = [
    { type: 'card_spend', date: '2026-03-21', amount: 7.75, source: 'bank_statement' },
    { type: 'card_spend', date: '2026-03-28', amount: -0.60, source: 'plaid' },
    { type: 'anniversary_bonus', date: '2026-03-31', statusPoints: 50 },
    { type: 'card_spend', date: '2026-04-01', amount: 0.50, statementMatchKey: 'older-statement-match' },
    { type: 'card_spend', date: '2026-04-02', amount: 20, source: 'bank_statement', excludedFromCardPoints: true },
    { type: 'card_projection', date: '2026-04-03', amount: 1 },
  ]
  const months = getCardMonths(activities, 2026, '2026-04-02')
  assert.deepEqual(months.map(({ earned, live, planned }) => ({ backed: earned - live, live, planned })), [
    { backed: 1, live: -1, planned: 1 },
    { backed: 53, live: 0, planned: 0 },
  ])
  assert.deepEqual(getStatusBreakdown(activities, months, '2026-04-02').card, { earned: 53, live: -1, planned: 1 })
})

test('legacy bank entries with uncertain card ownership require confirmation', () => {
  const legacy = { ...estimate, id: 'legacy', cardLast4: undefined }
  const second = { ...estimate, id: 'possible-other-card', plaidAccountId: 'plaid-b' }
  const records = [legacy, estimate, second]
  const before = planStatementImport(records, [statement])
  assert.equal(before.archived.length, 0)
  assert.equal(before.unknown.length, 3)
  assert.deepEqual(unassignedBankImports(records), [legacy])
  const fields = confirmedCardFields({ last4: '1234', accountKey: 'bank-a' })
  const assigned = [{ ...legacy, ...fields }, { ...estimate, ...fields }, { ...second, statementAccountKey: 'bank-b' }]
  const plan = planStatementImport(assigned, [statement])
  assert.deepEqual(plan.archived.map(item => item.id), ['legacy', 'plaid'])
  assert.deepEqual(activeStatementLedger([...assigned, ...plan.periods]).filter(item => !item.statementPeriodId), [assigned[2]])
  assert.equal(plan.unknown.length, 0)
  assert.deepEqual(unassignedBankImports(assigned), [])
  assert.notEqual(statementReviewKey(before), statementReviewKey(plan))
  assert.equal(statementReviewKey(plan), statementReviewKey(planStatementImport([...assigned].reverse(), [statement])))
  const olderPeriod = { ...plan.periods[0], legacyIds: ['legacy'] }
  assert.deepEqual(unassignedBankImports([legacy, olderPeriod]), [])
})

test('re-uploading an identical statement is a no-op and conflicting dates or card identifiers are rejected', () => {
  const { periods } = planStatementImport([], [statement, statement])
  assert.equal(periods.length, 1)
  assert.equal(planStatementImport(periods, [statement]).periods.length, 0)
  assert.throws(() => planStatementImport(periods, [{ ...statement, fingerprint: 'different' }]), /overlaps/)
  assert.throws(() => planStatementImport(periods, [{ ...statement, accountKey: 'other-card' }]), /same last four/)
  const next = { ...statement, start: '2026-01-27', end: '2026-02-26', fingerprint: 'next', rows: [] }
  assert.equal(planStatementImport(periods, [next]).periods.length, 1)
})

test('legitimate same-day repeats and fees survive the import while bill payments stay out of card spend', () => {
  const fee = { ...row, notes: 'Fees', amount: 50, excludedFromCardPoints: true }
  const payment = { ...row, notes: 'BA ELECTRONIC PAYMENT', amount: -100, excludedFromCardPoints: true }
  const { periods } = planStatementImport([], [{ ...statement, rows: [row, row, fee, payment] }])
  const active = activeStatementLedger(periods)
  assert.equal(new Set(active.map(entry => entry.id)).size, 3)
  assert.equal(getCardMonths(active, 2026)[0].spendPoints, 10)
})

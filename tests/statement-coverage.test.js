import assert from 'node:assert/strict'
import test from 'node:test'
import { getCardMonths } from '../src/utils/calculations.js'
import { activeStatementLedger, coveredPlaidDate, planStatementImport, statementReviewKey } from '../src/utils/statementCoverage.js'

const row = { date: '2026-01-26', purchaseDate: '2026-01-24', notes: 'Corner shop', amount: 10, excludedFromCardPoints: false }
const statement = { accountKey: 'bank-a', accountLast4: '1234', start: '2025-12-27', end: '2026-01-26', fingerprint: 'original', rows: [row] }
const estimate = { ...row, id: 'plaid', type: 'card_spend', source: 'plaid', cardLast4: '1234', plaidAccountId: 'plaid-a' }

test('statement charges take over one card and date interval and can be undone without mutating the originals', () => {
  const outside = { ...estimate, id: 'after', date: '2026-01-27', postedDate: '2026-01-27' }
  const postingDate = { ...estimate, id: 'posting', date: '2026-01-27', postedDate: '2026-01-26' }
  const other = { ...estimate, id: 'other', cardLast4: '5678' }
  const manual = { ...row, type: 'card_spend', id: 'manual' }
  const bonus = { type: 'anniversary_bonus', date: row.date, id: 'bonus', statusPoints: 10000 }
  const records = [estimate, outside, postingDate, other, manual, bonus]
  const { periods, archived } = planStatementImport(records, [statement], new Set())
  assert.deepEqual(archived.map(item => item.id), ['plaid', 'posting'])
  const active = activeStatementLedger([...records, ...periods])
  assert.deepEqual(active.filter(item => !item.statementPeriodId).map(item => item.id), ['after', 'other', 'manual', 'bonus'])
  assert.equal(active.filter(item => item.statementPeriodId).length, 1)
  assert.equal(getCardMonths(active, 2026)[0].earned, 10020)
  assert.equal(coveredPlaidDate(estimate, periods), true)
  assert.equal(coveredPlaidDate(outside, periods), false)
  assert.equal(coveredPlaidDate(other, periods), false)
  assert.deepEqual(activeStatementLedger(records), records)
})

test('legacy bank entries with uncertain card ownership require confirmation', () => {
  const legacy = { ...estimate, id: 'legacy', cardLast4: undefined }
  const second = { ...estimate, id: 'possible-other-card', plaidAccountId: 'plaid-b' }
  const records = [legacy, estimate, second]
  const before = planStatementImport(records, [statement], new Set())
  assert.equal(before.archived.length, 0)
  assert.equal(before.unknown.length, 3)
  const plan = planStatementImport(records, [statement], new Set(['legacy', 'plaid']))
  assert.deepEqual(plan.archived.map(item => item.id), ['legacy', 'plaid'])
  assert.deepEqual(activeStatementLedger([...records, ...plan.periods]).filter(item => !item.statementPeriodId), [second])
  assert.notEqual(statementReviewKey(before), statementReviewKey(plan))
  assert.equal(statementReviewKey(plan), statementReviewKey(planStatementImport([...records].reverse(), [statement], new Set(['plaid', 'legacy']))))
})

test('re-uploading an identical statement is a no-op and conflicting dates or card identifiers are rejected', () => {
  const { periods } = planStatementImport([], [statement, statement], new Set())
  assert.equal(periods.length, 1)
  assert.equal(planStatementImport(periods, [statement], new Set()).periods.length, 0)
  assert.throws(() => planStatementImport(periods, [{ ...statement, fingerprint: 'different' }], new Set()), /overlaps/)
  assert.throws(() => planStatementImport(periods, [{ ...statement, accountKey: 'other-card' }], new Set()), /same last four/)
  const next = { ...statement, start: '2026-01-27', end: '2026-02-26', fingerprint: 'next', rows: [] }
  assert.equal(planStatementImport(periods, [next], new Set()).periods.length, 1)
})

test('legitimate same-day repeats and fees survive the import while bill payments stay out of card spend', () => {
  const fee = { ...row, notes: 'Fees', amount: 50, excludedFromCardPoints: true }
  const payment = { ...row, notes: 'BA ELECTRONIC PAYMENT', amount: -100, excludedFromCardPoints: true }
  const { periods } = planStatementImport([], [{ ...statement, rows: [row, row, fee, payment] }], new Set())
  const active = activeStatementLedger(periods)
  assert.equal(new Set(active.map(entry => entry.id)).size, 3)
  assert.equal(getCardMonths(active, 2026)[0].spendPoints, 10)
})

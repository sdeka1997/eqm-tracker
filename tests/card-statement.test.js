import assert from 'node:assert/strict'
import test from 'node:test'
import { historicalPlaidTickets, matchCardStatement } from '../src/utils/cardStatement.js'

const firstCharge = { date: '2026-05-07', notes: 'North Cafe', amount: 6.54 }
const secondCharge = { ...firstCharge, date: '2026-05-11', notes: 'South Bakery' }
const firstEntry = { ...firstCharge, type: 'card_spend', id: 'first' }
const secondEntry = { ...secondCharge, type: 'card_spend', id: 'second' }

test('one-to-one exact matches survive nearby charges with the same amount', () => {
  const matches = matchCardStatement([firstCharge, secondCharge], [firstEntry, secondEntry])
  assert.deepEqual(matches.map(({ candidates, uniqueExactMatch }) => [candidates[0]?.id, uniqueExactMatch]), [
    ['first', true],
    ['second', true],
  ])
})

test('a repeated description, date and amount stays ambiguous on either side', () => {
  const duplicateEntry = { ...firstEntry, id: 'duplicate' }
  const [ledgerTie] = matchCardStatement([firstCharge], [firstEntry, duplicateEntry])
  assert.equal(ledgerTie.candidates.length, 2)
  assert.equal(ledgerTie.uniqueExactMatch, false)

  const statementTie = matchCardStatement([firstCharge, { ...firstCharge }], [firstEntry])
  assert.deepEqual(statementTie.map(({ uniqueExactMatch }) => uniqueExactMatch), [false, false])
})

test('a matching purchase date alone does not count as an exact posting date', () => {
  const [match] = matchCardStatement([
    { ...firstCharge, purchaseDate: firstCharge.date, date: '2026-05-08' },
  ], [firstEntry])
  assert.deepEqual(match.candidates, [firstEntry])
  assert.equal(match.uniqueExactMatch, false)
})

test('historical Plaid ticket numbers resolve same-day refunds by their existing transaction IDs', () => {
  const date = '2026-09-07'
  const amount = -62.18
  const tickets = ['0271234567890', '0271234567891']
  const rows = tickets.map(ticket => ({ date, amount, notes: `ALASKA AIR ${ticket}SEATTLE WA` }))
  const activities = rows.map((row, index) => ({
    id: `row-${index}`, plaidTxId: `tx-${index}`, plaidAccountId: 'card',
    type: 'card_spend', date, amount, notes: 'Alaska Airlines',
  }))
  const history = rows.map((row, index) => ({
    id: `tx-${index}`, accountId: 'card', status: 'posted', amount, originalDescription: row.notes,
  }))
  assert.deepEqual(matchCardStatement(rows, activities).map(({ candidates }) => candidates.length), [2, 2])
  const recovered = historicalPlaidTickets(activities, history)
  const matches = matchCardStatement(rows, activities, recovered)
  assert.deepEqual(matches.map(({ candidates, uniqueTicketMatch }) => [candidates[0]?.id, uniqueTicketMatch]), [
    ['row-0', true], ['row-1', true],
  ])
  assert(activities.every(activity => activity.airlineTicketNumber === undefined))

  for (const change of [{ id: 'unknown' }, { accountId: 'other' }, { amount: -5.60 }, { status: 'pending' }]) {
    assert.equal(historicalPlaidTickets(activities, [{ ...history[0], ...change }]).size, 0)
  }
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { matchCardStatement } from '../src/utils/cardStatement.js'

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

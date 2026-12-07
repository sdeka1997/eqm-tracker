import assert from 'node:assert/strict'
import test from 'node:test'
import { compareStatementSpend, historicalPlaidTickets, identifyStatementRows, matchCardStatement, plaidTicketReport, statementDuplicateGroups } from '../src/utils/cardStatement.js'

const firstCharge = { date: '2026-05-07', notes: 'North Cafe', amount: 6.54 }
const secondCharge = { ...firstCharge, date: '2026-05-11', notes: 'South Bakery' }
const firstEntry = { ...firstCharge, type: 'card_spend', id: 'first' }
const secondEntry = { ...secondCharge, type: 'card_spend', id: 'second' }

test('statement spend uses only covered posting dates within the selected year', () => {
  const card = { accountKey: 'card', accountLast4: '1234' }
  const purchase = { type: 'card_spend', date: '2026-01-01', amount: 10 }
  const refund = { ...purchase, date: '2026-03-26', amount: -4 }
  const fee = { ...refund, amount: 20, excludedFromCardPoints: true }
  const statements = [
    { ...card, start: '2025-12-27', end: '2026-01-26', rows: [purchase, { ...purchase, date: '2025-12-31' }] },
    { ...card, start: '2026-03-01', end: '2026-03-26', rows: [refund, fee] },
  ]
  const copies = [purchase, { ...purchase, cardLast4: card.accountLast4 }]
  const ledger = [...copies, { ...refund, date: '2026-03-27', postedDate: refund.date, cardLast4: card.accountLast4 }, fee,
    { ...purchase, date: '2026-02-01' }, { ...purchase, date: '2026-03-27' }, { ...purchase, cardLast4: '9876' }]
  const result = compareStatementSpend(statements, 2026, ledger, [{ ...purchase, excludedFromCardPoints: true }, ...ledger.slice(1)])
  assert.deepEqual(result, {
    start: '2026-01-01', end: '2026-03-26', unknownCard: 1,
    months: [{ month: '2026-01', statement: 1000, tracker: 2000, after: 1000 }, { month: '2026-03', statement: -400, tracker: -400, after: -400 }],
    totals: { statement: 600, tracker: 1600, after: 600 }, counts: { statement: 2, tracker: 3 },
  })
})

test('same-day refunds can be staged as extra copies once each distinct statement row has a verified match', () => {
  const card = { accountKey: 'card', accountLast4: '4321' }
  const charge = { date: '2026-09-01', amount: -24.18, notes: 'Alaska Airlines', type: 'card_spend' }
  const tickets = ['0271234567890', '0272345678901']
  const rows = identifyStatementRows(tickets.map(ticket => ({ ...charge, notes: `ALASKA AIR ${ticket} SEATTLE WA` })), card.accountKey)
  const kept = rows.map((row, index) => ({ ...charge, id: `kept-${index}`, plaidTxId: `new-${index}`, cardLast4: card.accountLast4,
    plaidOriginalDescription: row.notes }))
  const copies = rows.map((_, index) => ({ ...charge, id: `extra-${index}`, plaidTxId: `old-${index}` }))
  const [first, second] = rows
  const complete = new Map([[first.statementMatchKey, kept[0]], [second.statementMatchKey, kept[1]]])
  const incomplete = new Map([[first.statementMatchKey, kept[0]]])
  assert.deepEqual(statementDuplicateGroups(rows, incomplete, copies, card), [])
  assert.deepEqual(statementDuplicateGroups(rows, complete, [...copies, { ...copies[0], plaidTxId: 'another' }], card), [])
  assert.deepEqual(statementDuplicateGroups(rows, complete, copies, null), [])
  assert.deepEqual(statementDuplicateGroups(rows, complete, copies, card), [{ rows, keeps: kept, copies }])
  const conflictingTicket = { ...copies[0], airlineTicketNumber: '0273456789012' }
  assert.deepEqual(statementDuplicateGroups(rows, complete, [conflictingTicket], card), [])
  assert.deepEqual(statementDuplicateGroups(rows, complete, copies.map(copy => ({ ...copy, airlineTicketNumber: tickets[0] })), card), [])
  assert.deepEqual(statementDuplicateGroups(rows, complete, [{ ...copies[0], cardLast4: '1234' }], card), [])
  assert.deepEqual(statementDuplicateGroups(rows, complete, [{ ...copies[0], plannedAs: { date: charge.date } }], card), [])
})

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

test('Plaid bank descriptions distinguish same-day purchases with the same merchant label and amount', () => {
  const rows = ['MURPHY USA #7437 PLANO TX', 'MURPHY USA #3943 PLANO TX'].map(notes => ({ ...firstCharge, notes }))
  const ledger = rows.map((row, id) => ({
    ...row, id, type: 'card_spend', notes: 'Murphy USA',
    plaidOriginalDescription: row.notes.toLowerCase().replace('USA #', 'USA  #'),
  }))
  const matches = matchCardStatement(rows, ledger)
  assert.deepEqual(matches.map(({ candidates, uniqueExactMatch }) => [candidates.map(({ id }) => id), uniqueExactMatch]), [
    [[0], true],
    [[1], true],
  ])
  assert(ledger.every(activity => activity.notes === 'Murphy USA'))
  const [duplicate] = matchCardStatement([rows[0]], [ledger[0], { ...ledger[0], id: 'duplicate' }])
  assert.equal(duplicate.candidates.length, 2)
  assert.equal(duplicate.uniqueExactMatch, false)
})

test('Plaid name supplies the exact description when the bank description is missing', () => {
  const row = { ...firstCharge, notes: 'METRO WASHINGTON DC' }
  const entry = { ...firstEntry, notes: 'WMATA Red Line Metro', plaidName: row.notes }
  const [fallback] = matchCardStatement([row], [entry])
  assert.equal(fallback.uniqueExactMatch, true)
  const [prioritized] = matchCardStatement([row], [{ ...entry, plaidOriginalDescription: 'METRO WASHINGTON DC OTHER' }])
  assert.equal(prioritized.uniqueExactMatch, false)
  const [wrongAmount] = matchCardStatement([row], [{ ...entry, amount: -row.amount }])
  assert.equal(wrongAmount.candidates.length, 0)
})

test('unique Alaska posting dates take priority even when a purchase date overlaps', () => {
  const first = { date: '2026-09-16', purchaseDate: '2026-09-14', amount: -5.60, notes: 'ALASKA AIR 0271234567890' }
  const second = { ...first, date: '2026-09-19', purchaseDate: first.date, notes: 'ALASKA AIR 0271234567891' }
  const ledger = [first, second].map((row, id) => ({
    id, type: 'card_spend', date: row.date, amount: row.amount, notes: 'Alaska Airlines',
  }))

  const matches = matchCardStatement([first, second], ledger)
  assert.deepEqual(matches.map(match => match.sameDayAirlineMatch?.id), [0, 1])
  assert.equal(matches[1].candidates.length, 2)

  const [unrelatedTicket] = matchCardStatement([first], [{ ...ledger[0], airlineTicketNumber: '0271234567891' }])
  assert.equal(unrelatedTicket.sameDayAirlineMatch, null)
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
  assert(matchCardStatement(rows, activities).every(match => match.sameDayAirlineMatch === null))
  assert(matchCardStatement(rows, activities.slice(0, 1)).every(match => match.sameDayAirlineMatch === null))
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

test('Plaid ticket report explains lookup gaps and omits full ticket and transaction IDs', () => {
  const date = '2026-09-07'
  const [unresolved, recovered] = identifyStatementRows([
    { date, purchaseDate: date, amount: -62.18, notes: 'ALASKA AIR 0271234567890' },
    { date, purchaseDate: date, amount: -5.60, notes: 'ALASKA AIR 0271234567891' },
  ])
  const activities = [
    { id: 'legacy', date, amount: -62.18, notes: 'Alaska Airlines' },
    { id: 'not-returned', date, amount: -62.18, notes: 'Alaska Airlines', plaidTxId: 'private-id-missing' },
    { id: 'unknown-format', date, amount: -62.18, notes: 'Alaska Airlines', plaidTxId: 'private-id-found' },
    { id: 'known', date, amount: -5.60, notes: 'Alaska Airlines' },
  ]
  const transactions = [{
    id: 'private-id-found', status: 'posted', amount: -62.18, originalDescription: 'AIR 027/1234567890',
  }]
  const report = plaidTicketReport({
    rows: [unresolved, recovered], ledger: activities, activities, transactions,
    ready: [{ row: recovered, activity: activities[3] }], recoveredTickets: new Map([['known', '0271234567891']]),
    originalDescriptionsRequested: true,
  })
  assert.match(report, /Ledger entry has no Plaid transaction ID/)
  assert.match(report, /Saved ID absent from Plaid history/)
  assert.match(report, /digit group lengths 3 \(027 prefix\), 10/)
  assert.match(report, /ticket …7890/)
  assert.doesNotMatch(report, /0271234567890|1234567890|private-id|ticket …7891/)
})

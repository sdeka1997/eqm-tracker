import assert from 'node:assert/strict'
import test from 'node:test'
import plaidAccounts from '../functions/plaidAccounts.js'
import { hasUnreviewedPlaidOverlap, plaidOverlapCandidates } from '../src/utils/cardStatement.js'
import { plaidSyncStart } from '../src/utils/plaidSync.js'

test('stale or partial account selection requires re-selection', () => {
  const accounts = ['selected', 'unselected'].map(account_id => ({ account_id }))
  for (const saved of [[], ['old'], ['selected', 'old']]) {
    assert.deepEqual(plaidAccounts.resolvePlaidAccounts(saved, accounts), [])
  }
  assert.deepEqual(plaidAccounts.resolvePlaidAccounts(['selected'], accounts), ['selected'])
})

test('older clients retain their original selection fallback', () => {
  const accounts = ['card-a', 'card-b'].map(account_id => ({ account_id }))
  assert.deepEqual(plaidAccounts.resolvePlaidAccounts([], accounts, false), ['card-a', 'card-b'])
  assert.deepEqual(plaidAccounts.resolvePlaidAccounts(['old'], accounts, false), ['card-a', 'card-b'])
  assert.deepEqual(plaidAccounts.resolvePlaidAccounts(['card-b', 'old'], accounts, false), ['card-b'])
})

test('sync starts from the oldest selected card with a late-arrival buffer', () => {
  const rows = [
    { plaidTxId: '1', plaidAccountId: 'fast', source: 'plaid', date: '2026-12-05' },
    { plaidTxId: '2', plaidAccountId: 'slow', source: 'plaid', date: '2026-11-14' },
    { source: 'bank_statement', date: '2026-12-10' },
  ]
  assert.equal(plaidSyncStart(rows, ['fast', 'slow']), '2026-10-31')
  assert.equal(plaidSyncStart(rows, ['fast', 'new']), '')
})

test('default does not re-import pre-Plaid history without transaction IDs', () => {
  assert.equal(plaidSyncStart([
    { date: '2026-11-03', source: 'teller' },
    { date: '2026-11-04', source: 'plaid', plaidAccountId: 'card', plaidTxId: 'tx' },
  ], ['card']), '2026-11-04')
})

test('a staged match explains one Plaid charge without blocking a separate statement charge', () => {
  const row = { amount: 25, date: '2026-12-03', cardLast4: '1234', type: 'card_spend' }
  const plaid = { ...row, id: 'existing', source: 'plaid', notes: 'MARKET' }
  const bond = { activity: plaid, data: { statementMatchKey: 'first' } }
  const separate = { data: { ...row, source: 'bank_statement', notes: 'BOOK SHOP' } }
  assert.equal(hasUnreviewedPlaidOverlap([separate], [plaid]), true)
  assert.equal(hasUnreviewedPlaidOverlap([bond, separate], [plaid]), false)
  assert.equal(hasUnreviewedPlaidOverlap([bond, separate], [plaid, {...plaid, id: 'unexplained'}]), true)
})

test('a replacement Plaid ID is reviewed while a separate ID still in the feed stays separate', () => {
  const charge = { type: 'card_spend', date: '2026-10-10', amount: 25, notes: 'Riverside Cafe' }
  const incoming = { ...charge, cardLast4: '4321', plaidTxId: 'new', plaidOriginalDescription: 'TST*RIVERSIDE CAFE 123' }
  const historical = { ...charge, id: 'original', plaidTxId: 'old' }
  assert.deepEqual(plaidOverlapCandidates(incoming, [historical], new Set(['new'])), [historical])
  assert.deepEqual(plaidOverlapCandidates(incoming, [historical], new Set(['new', 'old'])), [])
  assert.deepEqual(plaidOverlapCandidates(incoming, [{ ...historical, plaidTxAliases: ['current'] }], new Set(['new', 'current'])), [])
  assert.deepEqual(plaidOverlapCandidates(incoming, [{ ...historical, cardLast4: '1234' }]), [])
  assert.deepEqual(plaidOverlapCandidates(incoming, [{ ...historical, plaidOriginalDescription: 'TST*RIVERSIDE CAFE 321' }]), [])
  assert.deepEqual(plaidOverlapCandidates(incoming, [{ ...historical, amount: -25 }]), [])
})

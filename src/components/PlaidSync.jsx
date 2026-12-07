import { plaidSyncStart } from '../utils/plaidSync'
import { useState, useEffect, useCallback, useId } from 'react'
import ImportInstructions from './ImportInstructions'
import Spinner from './Spinner'
import SyncActions from './SyncActions'
import { SyncProgress, SyncResult } from './SyncStatus'
import { usePlaidLink } from 'react-plaid-link'
import { httpsCallable } from 'firebase/functions'
import { doc, onSnapshot } from 'firebase/firestore'
import { functions, db, getPlaidTransactions } from '../firebase'
import { alaskaTicketNumber, plaidOverlapCandidates } from '../utils/cardStatement'
import { canRestorePlaidPostingDate, coveredByStatement, coveredPlaidDate } from '../utils/statementCoverage'

const createLinkToken   = httpsCallable(functions, 'createPlaidLinkToken')
const exchangeToken     = httpsCallable(functions, 'exchangePlaidPublicToken')
const selectAccount     = httpsCallable(functions, 'selectPlaidAccount')
const disconnect        = httpsCallable(functions, 'disconnectPlaid')

// Bill payments and card-level credits are not spend. Plaid's own category is
// the primary signal; the description patterns are a backstop for issuers whose
// payment rows come through uncategorised.
const PAYMENT_CATEGORIES = new Set(['LOAN_PAYMENTS', 'TRANSFER_OUT', 'TRANSFER_IN'])
const PAYMENT_PATTERNS = [
  /online\/mobile\s+(payment|recurring)/i,
  /ba electronic payment/i,
  /automated phone payment/i,
  /payment\s*-\s*thank you/i,
  /^payment\b/i,
]

function isPayment(tx) {
  if (PAYMENT_CATEGORIES.has(tx.category)) return true
  return PAYMENT_PATTERNS.some(re => re.test(tx.description || '') || re.test(tx.originalDescription || ''))
}

function isCardFee(tx) {
  return ['BANK_FEES_INTEREST_CHARGE', 'BANK_FEES_FOREIGN_TRANSACTION_FEES', 'BANK_FEES_LATE_PAYMENT', 'BANK_FEES_OVERDRAFT_FEES', 'BANK_FEES_INSUFFICIENT_FUNDS'].includes(tx.categoryDetail)
    || [tx.description, tx.originalDescription].some(description =>
      /^(?:annual (?:membership )?fee|interest charged on\b.*|late (?:payment )?fee)$/i.test(description?.trim() || ''))
}

export default function PlaidSync({
  uid, cardCharges, statementBackup, loadLedger, onAddActivity, onCorrectDate, onCancel,
}) {
  const [connected, setConnected] = useState(null) // null = loading
  const [institution, setInstitution] = useState('')
  const [selectedAccountIds, setSelectedAccountIds] = useState([])
  const [accounts, setAccounts] = useState(null)
  const [pickerSelection, setPickerSelection] = useState(new Set())
  const [syncing, setSyncing] = useState(false)
  const [status, setStatus] = useState(null)
  const [result, setResult] = useState(null)
  const [disconnecting, setDisconnecting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [linkToken, setLinkToken] = useState(null)

  const [customStart, setCustomStart] = useState(null)
  const [showStartDate, setShowStartDate] = useState(false)
  const startDateId = useId()
  const cutoff = customStart ?? plaidSyncStart(cardCharges, selectedAccountIds)
  const [batch, setBatch] = useState(null)
  const [choices, setChoices] = useState({})
  const [restoreIds, setRestoreIds] = useState(new Set())
  const selectedIds = new Set(Object.values(choices).filter(Boolean))
  const overlaps = batch?.entries.filter(({ candidates }) => candidates.length) || []
  useEffect(() => {
    const unsub = onSnapshot(doc(db, 'users', uid), (snap) => {
      const plaid = snap.data()?.plaid
      setConnected(!!plaid?.accessToken)
      setInstitution(plaid?.institutionName || '')
      setSelectedAccountIds(plaid?.selectedAccountIds || [])
    })
    return unsub
  }, [uid])

  // Link needs a token before it can open, so fetch one whenever disconnected.
  useEffect(() => {
    if (connected === false && !linkToken) {
      createLinkToken()
        .then(res => setLinkToken(res.data.linkToken))
        .catch(err => setStatus({ error: `Could not start Plaid Link: ${err.message}` }))
    }
  }, [connected, linkToken])

  useEffect(() => {
    if (connected && selectedAccountIds.length === 0) handleFetchAccounts()
  }, [connected])

  const onLinkSuccess = useCallback(async (publicToken, metadata) => {
    setSaving(true)
    try {
      await exchangeToken({ publicToken, institutionName: metadata?.institution?.name || '' })
      setLinkToken(null)
    } catch (err) {
      setStatus({ error: `Failed to save connection: ${err.message}` })
    } finally {
      setSaving(false)
    }
  }, [])

  const { open, ready } = usePlaidLink({
    token: linkToken,
    onSuccess: onLinkSuccess,
    onExit: () => {},
  })

  async function handleFetchAccounts() {
    setSyncing(true)
    try {
      const { data } = await getPlaidTransactions({ accountsOnly: true })
      const fetched = data.accounts || []
      if (fetched.length === 0) { setAccounts([]); return }
      if (fetched.length === 1) {
        await selectAccount({ accountIds: [fetched[0].id], accountNames: [fetched[0].name] })
      } else {
        setAccounts(fetched)
        setPickerSelection(new Set(fetched.filter(a => selectedAccountIds.includes(a.id)).map(a => a.id)))
      }
    } catch (err) {
      setStatus({ error: err.message })
    } finally {
      setSyncing(false)
    }
  }

  async function handleConfirmAccounts() {
    const chosen = accounts.filter(a => pickerSelection.has(a.id))
    if (chosen.length === 0) return
    setSaving(true)
    try {
      await selectAccount({
        accountIds: chosen.map(a => a.id),
        accountNames: chosen.map(a => a.name),
      })
      setSelectedAccountIds(chosen.map(a => a.id))
      setAccounts(null)
      setCustomStart(null)
      setStatus(null)
    } catch (error) {
      setStatus({ error: error.message })
    } finally {
      setSaving(false)
    }
  }

  async function handleSync() {
    setSyncing(true)
    setStatus(null)
    try {
      const { data } = await getPlaidTransactions({ startDate: cutoff || undefined })
      const fetchedAccounts = data.accounts || []
      const returnedIds = new Set(fetchedAccounts.map(account => account.id))
      if (data.needsAccountSelection || !selectedAccountIds.length || selectedAccountIds.some(id => !returnedIds.has(id))
        || (data.transactions || []).some(tx => !selectedAccountIds.includes(tx.accountId))) {
        setAccounts(fetchedAccounts)
        setPickerSelection(new Set(selectedAccountIds.filter(id => returnedIds.has(id))))
        setStatus({ info: 'Choose which cards to sync, then run sync again.' })
        return
      }
      const transactions = data.transactions || []
      const { ledger, backupId, revision, periods } = await loadLedger()
      const selectedAccounts = fetchedAccounts.filter(account => selectedAccountIds.includes(account.id))
      if (periods.length && selectedAccounts.some(account => !account.last4)) {
        throw new Error('Plaid did not provide the last four digits for a selected card. Its statement coverage cannot be checked.')
      }
      if (selectedAccounts.some(account => periods.some(period => period.accountLast4 === account.last4)
        && fetchedAccounts.filter(other => other.last4 === account.last4).length > 1)) {
        throw new Error('Two linked cards have the same last four digits. Their statement coverage cannot be distinguished during sync.')
      }
      const uncoveredLedger = ledger.filter(activity => !coveredByStatement(activity, periods))
      const returnedTransactionIds = new Set(transactions.filter(({ status }) => status === 'posted').map(({ id }) => id))
      const cardLast4ById = new Map((data.accounts || []).map(account => [account.id, account.last4]))
      const entries = []
      const seen = new Set(ledger.flatMap(({ plaidTxId, plaidTxAliases = [] }) => [plaidTxId, ...plaidTxAliases]))
      const savedById = new Map()
      for (const charge of ledger) {
        if (charge.plaidTxId) savedById.set(charge.plaidTxId, savedById.has(charge.plaidTxId) ? null : charge)
      }
      const dateRepairs = new Map()
      for (const tx of transactions) {
        if (isPayment(tx) || tx.status === 'pending') continue
        const date = tx.postedDate || tx.date
        const ticket = alaskaTicketNumber(tx.originalDescription) || alaskaTicketNumber(tx.description)
        const cardLast4 = cardLast4ById.get(tx.accountId)
        const activity = {
          type: 'card_spend',
          date,
          postedDate: date,
          purchaseDate: tx.purchaseDate || null,
          excludedFromCardPoints: isCardFee(tx),
          amount: tx.amount,
          notes: tx.description || tx.bankDescription || '',
          ...(tx.bankDescription ? { plaidOriginalDescription: tx.bankDescription } : {}),
          ...(tx.name ? { plaidName: tx.name } : {}),
          ...(tx.merchantName ? { plaidMerchantName: tx.merchantName } : {}),
          ...(ticket ? { airlineTicketNumber: ticket } : {}),
          ...(cardLast4 ? { cardLast4 } : {}),
          plaidTxId: tx.id,
          plaidAccountId: tx.accountId,
          source: 'plaid',
        }
        if (seen.has(tx.id)) {
          const saved = savedById.get(tx.id)
          if (onCorrectDate && saved && coveredByStatement(saved, periods) &&
            canRestorePlaidPostingDate(saved, activity, periods)) {
            dateRepairs.set(saved.id, { saved, incoming: activity })
          }
          continue
        }
        seen.add(tx.id)
        if (coveredPlaidDate(activity, periods)) continue
        entries.push({ activity, candidates: plaidOverlapCandidates(activity, uncoveredLedger, returnedTransactionIds) })
      }
      entries.sort((a, b) => a.activity.date.localeCompare(b.activity.date))
      if (entries.length || dateRepairs.size) {
        setChoices({})
        setRestoreIds(new Set())
        setBatch({ entries, dateRepairs: [...dateRepairs.values()], backupId, revision })
      } else {
        setResult({
          title: 'No new transactions to review',
          description: transactions.length
            ? 'Returned transactions were already in the tracker, covered by a saved statement, or ineligible for import.'
            : `Plaid returned no transactions${cutoff ? ` on or after ${cutoff}` : ''}.`,
        })
      }
    } catch (err) {
      setStatus({ error: err.message })
    } finally {
      setSyncing(false)
    }
  }

  async function saveEntries({ entries, backupId, revision, dateRepairs }, selections) {
    let saved = 0
    let linked = 0
    for (const { activity, candidates } of entries) {
      const match = candidates.find(({ id }) => id === selections[activity.plaidTxId])
      if (await onAddActivity(activity, match, candidates.map(({ id }) => id), backupId, revision + saved + linked)) {
        if (match) linked++
        else saved++
      }
    }
    for (const { saved, incoming } of dateRepairs) {
      if (restoreIds.has(saved.id)) await onCorrectDate(saved, incoming.postedDate, { plaidMatch: incoming })
    }
    setBatch(null)
    const results = [saved && `Imported ${saved} new ${saved === 1 ? 'transaction' : 'transactions'}.`,
      linked && `Linked ${linked} to existing ledger entries.`,
      restoreIds.size && `Restored ${restoreIds.size} Plaid posting ${restoreIds.size === 1 ? 'date' : 'dates'}.`].filter(Boolean)
    setResult({ title: 'Plaid sync complete', description: results.join(' ') || 'No changes to your transactions.' })
  }

  async function saveReview() {
    setSyncing(true)
    setStatus(null)
    try {
      await saveEntries(batch, choices)
    } catch (error) {
      setBatch(null)
      setStatus({ error: error.message })
    } finally {
      setSyncing(false)
    }
  }

  async function handleDisconnect() {
    setDisconnecting(true)
    try {
      await disconnect()
      setLinkToken(null)
    } catch (err) {
      setStatus({ error: err.message })
    } finally {
      setDisconnecting(false)
    }
  }

  if (connected === null || saving) {
    return <div className="py-8 flex justify-center"><Spinner /></div>
  }

  if (syncing) return <SyncProgress label={batch ? 'Saving Plaid transactions…' : 'Checking Plaid transactions…'} />

  if (result) {
    return <SyncResult title={result.title} onDone={onCancel}
      summary={<p className="text-sm text-slate-500">{result.description}</p>} />
  }

  if (!connected) {
    return (
      <div className="space-y-4">
        <div className="bg-slate-50 rounded-xl p-4 text-sm text-slate-600 space-y-1.5">
          <p className="font-semibold text-slate-800">Connect your card</p>
          <p>Plaid links your card read-only and imports posted transactions into your Card Spend totals.</p>
        </div>
        {status?.error && (
          <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-700">{status.error}</div>
        )}
        <div className="flex gap-2">
          <button onClick={onCancel} className="flex-1 border border-slate-200 text-slate-600 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-50">
            Cancel
          </button>
          <button
            onClick={() => open()}
            disabled={!ready || !linkToken}
            className="flex-1 bg-alaska-teal hover:bg-teal-700 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-40"
          >
            {linkToken ? 'Connect Bank' : 'Preparing…'}
          </button>
        </div>
      </div>
    )
  }

  if (batch) {
    return (
      <section className="space-y-3">
        {batch.dateRepairs.length > 0 && (
          <div className="space-y-2">
            <h3 className="font-semibold text-slate-800">Restore Plaid posting dates</h3>
            <p className="text-xs text-slate-600">The saved dates fall inside a statement. Select the transactions whose Plaid dates you want to restore.</p>
            {batch.dateRepairs.map(({ saved, incoming }) => (
              <label key={saved.id} className="flex items-start gap-2 rounded-lg border border-slate-200 p-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={restoreIds.has(saved.id)}
                  onChange={event => {
                    const checked = event.target.checked
                    setRestoreIds(current => {
                      const next = new Set(current)
                      if (checked) next.add(saved.id)
                      else next.delete(saved.id)
                      return next
                    })
                  }} />
                <span>
                  <span className="block">{saved.notes || 'Card transaction'} · ${saved.amount.toFixed(2)}</span>
                  <span className="text-xs text-slate-600">{saved.postedDate || saved.date} → {incoming.postedDate}</span>
                </span>
              </label>
            ))}
          </div>
        )}
        {batch.entries.length > 0 && (
          <>
            <h3 className="font-semibold text-slate-800">Review {batch.entries.length} Plaid {batch.entries.length === 1 ? 'transaction' : 'transactions'}</h3>
            <p className="text-xs text-slate-600">{batch.entries[0].activity.date} to {batch.entries.at(-1).activity.date} · Dates without saved statements</p>
            <details className="text-xs text-slate-600">
              <summary className="cursor-pointer">View Plaid transactions</summary>
              <ul className="mt-2 max-h-52 divide-y divide-slate-100 overflow-auto">
                {batch.entries.map(({ activity }) => <li key={activity.plaidTxId} className="py-1.5">
                  {activity.date} · {activity.notes} · {activity.amount.toFixed(2)}{activity.cardLast4 && ` · Card ••${activity.cardLast4}`}
                </li>)}
              </ul>
            </details>
            {overlaps.length > 0 && <p className="text-sm text-slate-600">Link each likely repeat to an existing entry, or import it separately.</p>}
            {overlaps.map(({ activity, candidates }) => (
              <label key={activity.plaidTxId} className="block space-y-1 rounded-lg border border-slate-200 p-3 text-sm">
                <span className="block">{activity.date} · {activity.notes} · {activity.amount.toFixed(2)}</span>
                <select value={choices[activity.plaidTxId] ?? ''}
                  className="w-full rounded-md border border-slate-200 p-1"
                  onChange={event => {
                    const value = event.target.value
                    setChoices(current => ({ ...current, [activity.plaidTxId]: value }))
                  }}>
                  <option value="">Choose how to handle this charge</option>
                  <option value="separate">Import as a separate charge</option>
                  {candidates.map(candidate => (
                    <option key={candidate.id} value={candidate.id}
                      disabled={selectedIds.has(candidate.id) && choices[activity.plaidTxId] !== candidate.id}>
                      Link to {candidate.date} · {candidate.notes} · {candidate.cardLast4 ? `Card ••${candidate.cardLast4}` : 'Confirm same card'}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </>
        )}
        <SyncActions onCancel={() => setBatch(null)} onSync={saveReview}
          disabled={(!batch.entries.length && !restoreIds.size) || overlaps.some(({ activity }) => !choices[activity.plaidTxId])}
          label={batch.entries.length && restoreIds.size ? 'Save Plaid review'
            : batch.entries.length ? 'Import Plaid transactions' : 'Restore selected dates'} />
      </section>
    )
  }

  return (
    <div className="space-y-4">
      <ImportInstructions title="What this does">
        <p>Fetch posted card transactions for dates without a saved statement. Review the transactions before saving them.</p>
        <p className="text-xs text-slate-400">
          Checking from{' '}
          <button type="button" aria-expanded={showStartDate} aria-controls={startDateId}
            onClick={() => setShowStartDate(open => !open)}
            className="underline decoration-dashed underline-offset-2 hover:text-alaska-blue"
            title="Change the Plaid start date">{cutoff || 'the earliest available date'}</button>
        </p>
      </ImportInstructions>
      <div id={startDateId} hidden={!showStartDate} className="rounded-lg border border-slate-200 p-3 text-sm text-slate-600">
        <label className="block space-y-1">
          <span className="block text-xs font-medium">Import transactions on or after</span>
          <input type="date" value={cutoff} onChange={event => setCustomStart(event.target.value)}
            className="rounded-lg border border-slate-200 px-2 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-alaska-blue" />
        </label>
        <p className="mt-1 text-xs text-slate-400">Choose an earlier date to check more history.</p>
      </div>

      <div className="flex items-center justify-between gap-2 text-xs text-slate-400">
        <span>{institution || 'Bank'} connected{selectedAccountIds.length > 0 &&
          ` · ${selectedAccountIds.length} card${selectedAccountIds.length !== 1 ? 's' : ''} selected`}</span>
        <button type="button" onClick={handleDisconnect} disabled={disconnecting}
          className="shrink-0 hover:text-red-400 disabled:opacity-40">
          {disconnecting ? 'Disconnecting…' : 'Disconnect'}
        </button>
      </div>

      {status?.error && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-3 text-sm text-red-700">{status.error}</div>
      )}
      {status?.info && (
        <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 text-sm text-blue-700">{status.info}</div>
      )}

      {accounts && (
        accounts.length === 0 ? (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-sm text-amber-700">
            No credit card accounts found on this connection.
          </div>
        ) : (
          <div className="space-y-2">
            {accounts.map(a => (
              <label key={a.id} className="flex items-center gap-2 text-sm text-slate-700 border border-slate-200 rounded-xl px-3 py-2">
                <input
                  type="checkbox"
                  checked={pickerSelection.has(a.id)}
                  onChange={e => {
                    const next = new Set(pickerSelection)
                    e.target.checked ? next.add(a.id) : next.delete(a.id)
                    setPickerSelection(next)
                  }}
                />
                <span className="flex-1">{a.name}</span>
                {a.last4 && <span className="text-xs text-slate-400">···{a.last4}</span>}
              </label>
            ))}
            <button onClick={handleConfirmAccounts} disabled={saving || !pickerSelection.size} className="w-full bg-alaska-teal text-white py-2.5 rounded-xl text-sm font-semibold">
              Use selected
            </button>
          </div>
        )
      )}

      <SyncActions onCancel={onCancel} onSync={handleSync}
        disabled={disconnecting || statementBackup === undefined || !selectedAccountIds.length || !!accounts}
        label="Sync from Plaid" />
    </div>
  )
}

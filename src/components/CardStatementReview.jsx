import StatementMatchSearch from './StatementMatchSearch'
import ReconciliationUpload from './ReconciliationUpload'
import { useMemo, useRef, useState } from 'react'
import { alaskaTicketNumber, cardActivityTicketNumber, compareStatementSpend, historicalPlaidTickets, identifyStatementRows, matchCardStatement, nearbyStatementEntry, parseCardStatement, plaidTicketReport, sameStatementAmount, statementCorrection, statementDuplicateGroups, statementRowIdentity } from '../utils/cardStatement'
import { getCardMonths } from '../utils/calculations'
import { isStatementBillPayment, readBankOfAmericaStatement } from '../utils/bankOfAmericaStatement'
import { shiftDate } from '../utils/plaidSync'

const maxReviewWrites = 400
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

function describeActivity(activity) {
  return `${activity.postedDate || activity.date} · ${activity.notes || 'Card spend'} · ${money.format(activity.amount)}`
}

function StatementSpend({ comparison }) {
  const { start, end, months, totals, counts, unknownCard } = comparison
  const showAfter = months.some(row => row.tracker !== row.after)
  return (
    <details className="rounded-xl border border-slate-200 px-3 py-2">
      <summary className="cursor-pointer font-medium">Net spend through {end}</summary>
      <p className="mt-2 text-xs text-slate-600">{start} to {end} · Posting dates covered by the uploaded statements</p>
      <p className="mt-1 text-xs text-slate-600">Eligible transactions · {counts.statement.toLocaleString()} on statements · {counts.tracker.toLocaleString()} in tracker</p>
      {unknownCard > 0 && (
        <p className="mt-1 text-xs text-slate-600">The tracker total includes {unknownCard} {unknownCard === 1 ? 'entry' : 'entries'} without a saved card number.</p>
      )}
      <div className="mt-2 overflow-x-auto">
        <table className="w-full text-right text-xs tabular-nums" aria-label="Compare eligible card spend">
          <thead className="text-slate-600">
            <tr>
              <th scope="col" className="text-left">Month</th><th scope="col">Statements</th><th scope="col">Tracker</th>
              {showAfter && <th scope="col">After saving</th>}
            </tr>
          </thead>
          <tbody>
            {[...months, totals].map(row => (
              <tr key={row.month || 'total'} className={`border-t border-slate-200 ${row.month ? '' : 'font-semibold'}`}>
                <th scope="row" className="py-1.5 text-left font-medium">{row.month || 'Total'}</th>
                <td className="pl-2">{money.format(row.statement / 100)}</td>
                <td className="pl-2">{money.format(row.tracker / 100)}</td>
                {showAfter && <td className="pl-2">{money.format(row.after / 100)}</td>}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  )
}

export default function CardStatementReview({ activities, year, backup, loadPlaidHistory, onApply, onRestore, onClose, csvOnly = false }) {
  const [rows, setRows] = useState([])
  const [statements, setStatements] = useState([])
  const [reading, setReading] = useState(false)
  const [choices, setChoices] = useState({})
  const [lastQueuedKey, setLastQueuedKey] = useState(null)
  const [batchQueued, setBatchQueued] = useState(0)
  const readySectionRef = useRef(null)
  const queuedRowRef = useRef(null)
  const [deferred, setDeferred] = useState({})
  const [rejected, setRejected] = useState({})
  const [exclusions, setExclusions] = useState({})
  const [duplicateExclusions, setDuplicateExclusions] = useState({})
  const [selectedAdditions, setSelectedAdditions] = useState({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [checkingPlaid, setCheckingPlaid] = useState(false)
  const [plaidHistory, setPlaidHistory] = useState(null)
  const [plaidError, setPlaidError] = useState('')
  const [plaidReport, setPlaidReport] = useState('')
  const [plaidReportStatus, setPlaidReportStatus] = useState('')
  const [confirmRestoreId, setConfirmRestoreId] = useState(null)
  const accountKey = statements[0]?.accountKey
  const plaidTickets = useMemo(() => historicalPlaidTickets(activities, plaidHistory?.transactions ?? []), [activities, plaidHistory])
  const review = useMemo(() => {
    const ledger = activities.filter(activity => activity.type === 'card_spend' && activity.date
      && !activity.statementDuplicate
      && (!statements.length || !activity.cardLast4 || activity.cardLast4 === statements[0].accountLast4)
      && (!accountKey || !activity.statementAccountKey || accountKey === activity.statementAccountKey))
    const statementRows = identifyStatementRows(rows.filter(row => !isStatementBillPayment(row)), accountKey)
    const linksByFingerprint = new Map()
    for (const activity of ledger) {
      const identity = statementRowIdentity(activity.statementMatchKey)
      if (!identity) continue
      const entries = linksByFingerprint.get(identity.fingerprint) || []
      entries.push({ activity, account: identity.account })
      linksByFingerprint.set(identity.fingerprint, entries)
    }
    const linksByRow = new Map()
    const savedIds = new Set()
    const alignedMatches = new Map()
    const pending = statementRows.filter(row => {
      const { account, fingerprint } = statementRowIdentity(row.statementMatchKey)
      const entries = (linksByFingerprint.get(fingerprint) || [])
        .filter(link => !account || !link.account || account === link.account)
        .map(({ activity }) => activity)
      linksByRow.set(row.statementMatchKey, entries)
      const activity = entries.length === 1 && entries[0]
      if (!activity || !sameStatementAmount(row, activity) || statementCorrection(row, activity)) return true
      savedIds.add(activity.id)
      alignedMatches.set(row.statementMatchKey, activity)
      return false
    })
    const pendingLinkIds = new Set(pending.flatMap(row => linksByRow.get(row.statementMatchKey).map(({ id }) => id)))
    const available = ledger.filter(({ id, statementMatchKey }) => !savedIds.has(id)
      && (!statementMatchKey || pendingLinkIds.has(id)))
    const items = matchCardStatement(pending, available, plaidTickets).map(({ row, candidates, ticketMatch, uniqueExactMatch, uniqueTicketMatch, sameDayAirlineMatch }) => ({
      row,
      strong: candidates,
      ticketMatch,
      uniqueExactMatch,
      uniqueTicketMatch,
      sameDayAirlineMatch,
      candidates: [...new Set([...candidates, ...linksByRow.get(row.statementMatchKey), ...available.filter(activity => {
        if (ticketMatch) return false
        const statementTicket = alaskaTicketNumber(row.notes)
        const trackerTicket = cardActivityTicketNumber(activity) || plaidTickets.get(activity.id)
        return !candidates.includes(activity) && (activity.statementMatchKey === row.statementMatchKey
          || ((!statementTicket || !trackerTicket || statementTicket === trackerTicket)
            && nearbyStatementEntry(row, activity)))
      })])],
    }))
    return { available, ledger, linksByRow, statementRows, items, alignedMatches, aligned: statementRows.length - pending.length }
  }, [rows, activities, accountKey, statements, plaidTickets])

  const reserved = new Set(Object.values(choices).filter(Boolean))
  const candidateCount = new Map()
  for (const item of review.items) {
    for (const candidate of item.candidates) {
      if (rejected[item.row.statementMatchKey]?.includes(candidate.id)) continue
      candidateCount.set(candidate.id, (candidateCount.get(candidate.id) || 0) + 1)
    }
  }
  const items = review.items.map(({ row, strong, candidates, ticketMatch, uniqueExactMatch, uniqueTicketMatch, sameDayAirlineMatch }) => {
    const key = row.statementMatchKey
    const blocked = rejected[key] || []
    const existingLinks = review.linksByRow.get(key)
    const available = review.available.filter(activity => sameStatementAmount(row, activity)
      && (!activity.statementMatchKey || existingLinks.includes(activity))
      && (!reserved.has(activity.id) || activity.id === choices[key]))
    const suggested = available.filter(activity => !blocked.includes(activity.id)
      && (candidates.includes(activity) || activity.id === deferred[key]))
      .sort((a, b) => Number(strong.includes(b)) - Number(strong.includes(a))
        || Math.abs(Date.parse(a.postedDate || a.date) - Date.parse(row.date))
          - Math.abs(Date.parse(b.postedDate || b.date) - Date.parse(row.date)))
    const candidate = sameDayAirlineMatch || (strong.length === 1 && strong[0])
    const verifiedCard = candidate && (accountKey
      ? candidate.statementAccountKey === accountKey || candidate.cardLast4 === statements[0].accountLast4
        || plaidTickets.has(candidate.id)
      : false)
    const hasConflictingLink = existingLinks.some(activity => activity !== candidate)
    const clearMatch = candidate && suggested.includes(candidate) && !hasConflictingLink
      && (uniqueExactMatch || sameDayAirlineMatch || (uniqueTicketMatch && plaidTickets.has(candidate.id))
        || (candidateCount.get(candidate.id) === 1 && (ticketMatch || suggested.length === 1)))
    const activity = choices[key] === undefined
      ? (verifiedCard && clearMatch ? candidate : undefined)
      : available.find(({ id }) => id === choices[key])
    const cardConfirmation = accountKey && choices[key] === undefined && clearMatch && !verifiedCard ? candidate : null
    return { key, row, activity, suggested, available, cardConfirmation }
  })
  const chosenIds = new Set(items.flatMap(({ activity }) => activity ? [activity.id] : []))
  const ready = items.filter(({ activity }) => activity)
  const lastQueued = ready.find(({ key }) => key === lastQueuedKey)
  const readyEntries = lastQueued ? [lastQueued, ...ready.filter(item => item !== lastQueued)] : ready
  const openItems = items.filter(({ activity }) => !activity).map(item => ({
    ...item, suggested: item.suggested.filter(({ id }) => !chosenIds.has(id)),
    cardConfirmation: chosenIds.has(item.cardConfirmation?.id) ? null : item.cardConfirmation,
  }))
  const pendingMatches = openItems.filter(({ suggested }) => suggested.length)
  const cardConfirmations = pendingMatches.filter(({ cardConfirmation }) => cardConfirmation)
  const needsDecision = pendingMatches.filter(({ cardConfirmation }) => !cardConfirmation)
  const bankOnly = openItems.filter(({ suggested }) => !suggested.length)
  const canCheckPlaid = loadPlaidHistory && accountKey && (plaidHistory || plaidError
    || openItems.some(({ row }) => alaskaTicketNumber(row.notes)))
  const recoveredMatches = ready.filter(({ row, activity }) => alaskaTicketNumber(row.notes) === plaidTickets.get(activity.id)).length
  const pendingIds = new Set(pendingMatches.flatMap(({ suggested }) => suggested.map(({ id }) => id)))
  const dates = rows.map(row => row.date).sort()
  const unmatchedTracker = review.available.filter(activity => {
    const date = activity.postedDate || activity.date
    return !activity.excludedFromCardPoints && !chosenIds.has(activity.id) && !pendingIds.has(activity.id)
      && (statements.length ? statements.some(statement => date >= statement.start && date <= statement.end
        && (!activity.cardLast4 || activity.cardLast4 === statement.accountLast4))
        : date >= dates[0] && date <= dates.at(-1))
  })
  const accountFields = accountKey ? { statementAccountKey: accountKey, cardLast4: statements[0].accountLast4 } : {}
  const replacedIds = new Set(ready.flatMap(({ key }) => review.linksByRow.get(key)
    .filter(({ id }) => !chosenIds.has(id)).map(({ id }) => id)))
  const keptMatches = new Map([...review.alignedMatches, ...ready.map(({ key, activity }) => [key, activity])])
  const duplicateGroups = statementDuplicateGroups(review.statementRows, keptMatches, unmatchedTracker, statements[0])
  const duplicateCopies = duplicateGroups.flatMap(({ copies }) => copies)
  const duplicateIds = new Set(duplicateCopies.map(({ id }) => id))
  const otherUnmatched = unmatchedTracker.filter(({ id }) => !duplicateIds.has(id))
  const duplicateChanges = duplicateGroups.flatMap(({ keeps, copies }) => copies.filter(({ id }) => duplicateExclusions[id])
    .map(activity => ({ activity, duplicateKeeps: keeps, data: { statementDuplicate: true, excludedFromCardPoints: true } })))
  const changes = [
    ...review.available.filter(({ id }) => replacedIds.has(id)).map(activity => ({ activity, data: { statementMatchKey: null } })),
    ...ready.map(({ activity, row, key }) => {
      const ticket = plaidTickets.get(activity.id)
      return {
        activity, data: {
          ...statementCorrection(row, activity), statementMatchKey: key, ...accountFields,
          ...(ticket && ticket === alaskaTicketNumber(row.notes) ? { airlineTicketNumber: ticket } : {}),
        },
      }
    }),
    ...otherUnmatched.filter(({ id }) => exclusions[id] && !replacedIds.has(id)).map(activity => ({
      activity, data: { excludedFromCardPoints: true },
    })),
    ...duplicateChanges,
  ]
  const additions = bankOnly.filter(({ key }) => selectedAdditions[key] && !review.linksByRow.get(key).length)
    .map(({ row, key }) => ({
      rejectedPlaidIds: rejected[key] || [],
      data: { ...row, ...accountFields, type: 'card_spend', postedDate: row.date, source: 'bank_statement' },
    }))
  const changeCount = changes.length + additions.length
  const transactionEdits = ready.filter(({ row, activity }) => statementCorrection(row, activity)).length
    + changes.filter(({ data }) => data.excludedFromCardPoints === true && !data.statementMatchKey).length
    + additions.length
  const updates = new Map(changes.map(({ activity, data }) => [activity.id, data]))
  const affectedYears = new Set([year, ...[...changes, ...additions]
    .flatMap(({ activity, data }) => [activity?.date, data.date])
    .filter(Boolean).map(date => Number(date.slice(0, 4)))])
  const nextActivities = [
    ...activities.map(activity => ({ ...activity, ...updates.get(activity.id) })),
    ...additions.map(({ data }) => data),
  ]
  const statementSpend = compareStatementSpend(statements, year, activities, nextActivities)
  const pointsByMonth = ledger => new Map([...affectedYears].flatMap(affectedYear =>
    getCardMonths(ledger, affectedYear).map(month => [month.close, month.spendPoints])))
  const before = pointsByMonth(activities)
  const after = pointsByMonth(nextActivities)
  const changedMonths = [...new Set([...before.keys(), ...after.keys()])].filter(date => (before.get(date) || 0) !== (after.get(date) || 0))
  const pointsDelta = changedMonths.reduce((sum, month) => sum + (after.get(month) || 0) - (before.get(month) || 0), 0)

  function choose(key, id) {
    setBatchQueued(0)
    setChoices(current => ({ ...current, [key]: id }))
    setLastQueuedKey(current => id ? key : current === key ? null : current)
    setSelectedAdditions(current => ({ ...current, [key]: false }))
    if (id) {
      setRejected(current => ({ ...current, [key]: (current[key] || []).filter(candidate => candidate !== id) }))
      setExclusions(current => ({ ...current, [id]: false }))
      setDuplicateExclusions(current => ({ ...current, [id]: false }))
    }
  }

  function confirmStatementCard() {
    setBatchQueued(cardConfirmations.length)
    setChoices(current => ({
      ...current,
      ...Object.fromEntries(cardConfirmations.map(({ key, cardConfirmation }) => [key, cardConfirmation.id])),
    }))
  }

  function defer(key, id) {
    setDeferred(current => ({ ...current, [key]: id }))
    choose(key, '')
  }

  function reject(key, id) {
    setRejected(current => ({ ...current, [key]: [...(current[key] || []), id] }))
    choose(key, '')
  }

  function viewQueuedMatch() {
    if (!readySectionRef.current || !queuedRowRef.current) return
    readySectionRef.current.open = true
    queuedRowRef.current.focus({ preventScroll: true })
    queuedRowRef.current.scrollIntoView({ block: 'center' })
  }

  async function checkPlaidHistory() {
    setCheckingPlaid(true)
    setPlaidError('')
    try {
      const startDate = shiftDate(statements[0].start, -7)
      const endDate = [shiftDate(statements.at(-1).end, 7), new Date().toISOString().slice(0, 10)].sort()[0]
      const { data } = await loadPlaidHistory({ startDate, endDate })
      const cardAccounts = (data.accounts || []).filter(account => account.last4 === statements[0].accountLast4)
      if (cardAccounts.length !== 1) throw new Error('Plaid could not identify a single account for this statement card.')
      const accountId = cardAccounts[0].id
      if (data.needsAccountSelection || (data.selectedAccountIds?.length && !data.selectedAccountIds.includes(accountId))) {
        throw new Error('Select this card in Card Spend → Sync before checking Plaid history.')
      }
      setPlaidHistory({
        transactions: (data.transactions || []).filter(transaction => transaction.accountId === accountId),
        originalDescriptionsRequested: data.originalDescriptionsRequested,
      })
    } catch (error) {
      setPlaidError(error.message)
    } finally {
      setCheckingPlaid(false)
    }
  }

  async function copyPlaidReport() {
    const report = plaidTicketReport({
      rows: review.items.map(({ row }) => row), ledger: review.available, activities,
      transactions: plaidHistory.transactions, originalDescriptionsRequested: plaidHistory.originalDescriptionsRequested,
      ready, recoveredTickets: plaidTickets,
    })
    setPlaidReportStatus('')
    try {
      await navigator.clipboard.writeText(report)
      setPlaidReportStatus('Copied ticket lookup report.')
      setPlaidReport('')
    } catch {
      setPlaidReport(report)
      setPlaidReportStatus('Select and copy the report below.')
    }
  }

  async function upload(files) {
    setRows([])
    setStatements([])
    setSelectedAdditions({})
    setChoices({})
    setLastQueuedKey(null)
    setBatchQueued(0)
    setDeferred({})
    setRejected({})
    setExclusions({})
    setDuplicateExclusions({})
    setPlaidHistory(null)
    setPlaidError('')
    setPlaidReport('')
    setPlaidReportStatus('')
    setError('')
    if (!files.length) return
    setReading(true)
    try {
      if (files.length === 1 && /\.csv$/i.test(files[0].name)) {
        setRows(parseCardStatement(await files[0].text()))
        return
      }
      if (csvOnly) throw new Error('Choose one prepared card statement CSV.')
      if (files.some(file => !/\.pdf$/i.test(file.name))) throw new Error('Choose Bank of America PDFs or one prepared CSV.')
      const [{ getDocument, GlobalWorkerOptions }, { default: workerUrl }] = await Promise.all([
        import('pdfjs-dist/legacy/build/pdf.mjs'),
        import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
      ])
      GlobalWorkerOptions.workerSrc = workerUrl
      const verified = []
      for (const file of files) {
        try {
          const statement = await readBankOfAmericaStatement(new Uint8Array(await file.arrayBuffer()), getDocument)
          if (verified.length && verified[0].accountKey !== statement.accountKey) throw new Error('Upload statements for one card account at a time.')
          const overlap = verified.find(existing => existing.start <= statement.end && statement.start <= existing.end)
          if (overlap) {
            if (overlap.start === statement.start && overlap.end === statement.end
              && JSON.stringify(overlap.rows) === JSON.stringify(statement.rows)) continue
            throw new Error('This period overlaps another statement in the upload.')
          }
          verified.push(statement)
        } catch (error) {
          throw new Error(`${file.name}: ${error.message}`)
        }
      }
      verified.sort((a, b) => a.start.localeCompare(b.start))
      setStatements(verified)
      setRows(verified.flatMap(statement => statement.rows))
    } catch (error) {
      setError(error.message)
    } finally {
      setReading(false)
    }
  }

  async function apply() {
    setSaving(true)
    setError('')
    try {
      await onApply([...changes, ...additions], backup?.id ?? null)
      onClose()
    } catch (error) {
      setError(error.message)
      setSaving(false)
    }
  }

  async function restore() {
    setSaving(true)
    setError('')
    try {
      await onRestore(confirmRestoreId)
      onClose()
    } catch (error) {
      setError(error.message)
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4 text-sm">
      <div className={rows.length ? 'flex flex-wrap items-start justify-between gap-2 border-b border-slate-200 pb-3' : ''}>
        {rows.length > 0 && (
          statements.length > 0 ? (
            <details className="min-w-0 text-slate-700">
              <summary className="cursor-pointer py-1 font-medium">{statements.length} verified statement{statements.length === 1 ? '' : 's'} · Card ending in {statements[0].accountLast4}</summary>
              <ul className="mt-2 space-y-1">
                {statements.map(({ start, end }) => <li key={start}>{start} through {end}</li>)}
              </ul>
            </details>
          ) : <p className="py-1 font-medium text-slate-700">Statement CSV loaded</p>
        )}
        <ReconciliationUpload
          compact={rows.length > 0}
          label={rows.length ? 'Change files' : 'Choose statements'}
          description={csvOnly ? 'Prepared card statement CSV' : 'Bank of America PDFs for one card, or one prepared CSV'}
          busyLabel="Checking statement totals…"
          reading={reading}
          disabled={saving || checkingPlaid}
          accept={csvOnly ? '.csv,text/csv' : '.pdf,.csv,application/pdf,text/csv'}
          multiple={!csvOnly}
          onChange={event => {
            const files = Array.from(event.target.files)
            event.target.value = ''
            if (files.length) upload(files)
          }}
        />
      </div>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {rows.length > 0 && <>
        {statementSpend && <StatementSpend comparison={statementSpend} />}
        {canCheckPlaid && (
          <div className="space-y-1">
            <button type="button" disabled={saving || checkingPlaid || !!plaidHistory} onClick={checkPlaidHistory}
              className="text-xs font-semibold text-alaska-blue hover:underline disabled:opacity-60">
              {checkingPlaid ? 'Checking Plaid for ticket numbers…' : plaidHistory ? 'Checked Plaid for ticket numbers' : 'Check Plaid for ticket numbers'}
            </button>
            {plaidError && <p role="alert" className="text-xs text-red-700">{plaidError}</p>}
            {plaidHistory && <>
              <p role="status" className="text-xs text-slate-600">
                Plaid provided {plaidTickets.size.toLocaleString()} {plaidTickets.size === 1 ? 'ticket number' : 'ticket numbers'} for existing ledger entries.
                {' '}{recoveredMatches.toLocaleString()} {recoveredMatches === 1 ? 'match is' : 'matches are'} ready to save using those numbers.
                {!plaidHistory.originalDescriptionsRequested && ' The Plaid server update is required to check the original bank descriptions.'}
              </p>
              <button type="button" className="text-xs font-medium text-alaska-blue hover:underline" onClick={copyPlaidReport}>
                Copy ticket lookup report
              </button>
              {plaidReportStatus && <p role="status" className="text-xs text-slate-600">{plaidReportStatus}</p>}
              {plaidReport && <textarea readOnly value={plaidReport} rows={6} onFocus={event => event.currentTarget.select()}
                aria-label="Plaid ticket lookup report" className="w-full rounded-md border border-slate-200 bg-white p-2 text-xs text-slate-800" />}
            </>}
          </div>
        )}
        {cardConfirmations.length > 0 && (
          <section aria-label="Confirm the statement card" className="space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
            <p className="font-semibold text-slate-800">
              {cardConfirmations.length.toLocaleString()} clear {cardConfirmations.length === 1 ? 'match needs' : 'matches need'} card confirmation
            </p>
            <p className="text-xs text-slate-600">
              These ledger entries have no saved card number. Review the suggestions and reject any incorrect pairs.
              Confirm that the remaining matches belong to card {statements[0].accountLast4} to move them to Ready to apply.
            </p>
            <details className="text-xs text-slate-700">
              <summary className="cursor-pointer">Review these matches</summary>
              <ul className="mt-2 max-h-48 divide-y divide-slate-200 overflow-y-auto">
                {cardConfirmations.map(({ key, row, cardConfirmation, available }) => (
                  <li key={key} className="min-w-0 space-y-1 break-words py-2">
                    <p>Statement · {row.date} · {row.notes} · {money.format(row.amount)}</p>
                    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                      <p className="text-slate-600">Ledger · {describeActivity(cardConfirmation)}</p>
                      <div className="flex gap-3">
                        <button type="button" disabled={saving} onClick={() => choose(key, cardConfirmation.id)}
                          className="font-semibold text-alaska-blue hover:underline">Match</button>
                        <button type="button" disabled={saving} onClick={() => reject(key, cardConfirmation.id)}
                          className="text-slate-600 hover:underline">Reject match</button>
                      </div>
                    </div>
                    <StatementMatchSearch label="Find another ledger match" source={row} entries={review.ledger}
                      excludeId={cardConfirmation.id}
                      canMatch={candidate => available.includes(candidate) && !chosenIds.has(candidate.id)}
                      onMatch={candidate => choose(key, candidate.id)} disabled={saving} />
                  </li>
                ))}
              </ul>
            </details>
            <button type="button" disabled={saving} onClick={confirmStatementCard}
              className="rounded-lg border border-alaska-blue px-3 py-1.5 text-xs font-semibold text-alaska-blue hover:underline">
              Confirm card ending in {statements[0].accountLast4}
            </button>
          </section>
        )}
        {batchQueued > 0 && (
          <p role="status" className="text-xs text-slate-600">
            Moved {batchQueued.toLocaleString()} {batchQueued === 1 ? 'match' : 'matches'} to Ready to apply. Save matches when you’re ready.
          </p>
        )}
        {changedMonths.length > 0 && (
          <section className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <h3 className="font-semibold text-slate-800">Estimated monthly card points after saving</h3>
            <p className="mt-1 text-xs text-slate-600">Net change {pointsDelta > 0 ? '+' : ''}{pointsDelta.toLocaleString()} SP</p>
            <table className="mt-2 w-full text-left tabular-nums">
              <thead><tr className="text-slate-600"><th scope="col">Month</th><th scope="col">Current SP</th><th scope="col">After SP</th></tr></thead>
              <tbody>
                {changedMonths.sort().map(date => <tr key={date} className="border-t border-slate-200">
                  <th scope="row" className="py-1 font-normal">{date.slice(0, 7)}</th>
                  <td>{(before.get(date) || 0).toLocaleString()}</td>
                  <td>{(after.get(date) || 0).toLocaleString()}</td>
                </tr>)}
              </tbody>
            </table>
          </section>
        )}
        {review.aligned > 0 && <p className="text-slate-600">{review.aligned.toLocaleString()} already aligned</p>}
        {[
          { label: 'Ready to apply', entries: readyEntries, readySection: true },
          { label: 'Needs decision', entries: needsDecision },
          { label: 'Statement transactions without a ledger match', entries: bankOnly, unmatched: true },
        ].filter(group => group.entries.length || group.unmatched).map(({ label, entries, unmatched, readySection }) => (
          <details key={label} ref={readySection ? readySectionRef : null} className="rounded-xl border border-slate-200 px-3 py-2">
            <summary className="cursor-pointer font-medium">{label} ({entries.length})</summary>
            <div className="mt-2 max-h-80 divide-y divide-slate-100 overflow-y-auto">
              {unmatched && !entries.length && <p className="py-2 text-slate-600">No unmatched statement transactions.</p>}
              {entries.map(({ key, row, activity, suggested, available }) => {
                const recentlyQueued = readySection && key === lastQueuedKey
                const sameName = activity?.notes === row.notes
                const trackerDate = activity?.postedDate || activity?.date
                const correction = activity && statementCorrection(row, activity)
                const trackerPicker = (
                  <StatementMatchSearch label={activity || suggested.length ? 'Find another ledger match' : 'Find a ledger match'}
                    source={row} entries={review.ledger} excludeId={activity?.id}
                    canMatch={candidate => available.includes(candidate) && !chosenIds.has(candidate.id)}
                    onMatch={candidate => choose(key, candidate.id)} disabled={saving} />
                )
                return (
                  <div key={key} ref={recentlyQueued ? queuedRowRef : null} tabIndex={recentlyQueued ? -1 : undefined}
                    className={`space-y-2 py-2.5 ${recentlyQueued ? 'rounded-lg bg-slate-50 px-2 focus:outline focus:outline-2 focus:outline-alaska-blue' : ''}`}>
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="break-words font-medium text-slate-800">{row.notes}</p>
                        <p className="text-xs text-slate-600">
                          {activity && trackerDate !== row.date ? `Posting date ${trackerDate} → ${row.date}` : row.date}
                          {correction && row.excludedFromCardPoints !== !!activity.excludedFromCardPoints && ' · Update points eligibility'}
                          {activity && !sameName && ` · Tracker: ${activity.notes || 'Card spend'}`}
                        </p>
                      </div>
                      <span className="shrink-0 font-medium tabular-nums">{money.format(row.amount)}</span>
                    </div>
                    {activity && <details className="text-xs text-slate-600">
                      <summary className="cursor-pointer text-alaska-blue">Edit match</summary>
                      <p className="mt-2">Tracker · {describeActivity(activity)}</p>
                      <div className="mt-2">{trackerPicker}</div>
                      <div className="mt-2 flex flex-wrap gap-3">
                        <button type="button" className="text-alaska-blue hover:underline" disabled={saving}
                          onClick={() => defer(key, activity.id)}>Leave for review</button>
                        <button type="button" className="text-alaska-blue hover:underline" disabled={saving}
                          onClick={() => reject(key, activity.id)}>Reject match</button>
                      </div>
                    </details>}
                    {!activity && suggested.length > 0 && (
                      <ul className="divide-y divide-slate-200 rounded-lg bg-slate-50 px-3">
                        {suggested.map(candidate => (
                          <li key={candidate.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                            <div className="min-w-0">
                              <p className="break-words text-xs font-medium text-slate-800">{candidate.notes || 'Card spend'}</p>
                              <p className="text-xs text-slate-600">{candidate.postedDate || candidate.date} · {money.format(candidate.amount)}</p>
                            </div>
                            <div className="flex gap-3 text-xs">
                              <button type="button" className="font-semibold text-alaska-blue hover:underline" disabled={saving}
                                onClick={() => choose(key, candidate.id)}>Match</button>
                              <button type="button" className="text-slate-600 hover:underline" disabled={saving}
                                onClick={() => reject(key, candidate.id)}>Reject</button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                    {!activity && trackerPicker}
                    {unmatched && !row.excludedFromCardPoints && !review.linksByRow.get(key).length && (
                      <label className="flex items-start gap-2">
                        <input type="checkbox" className="mt-1" disabled={saving} checked={!!selectedAdditions[key]}
                          onChange={event => setSelectedAdditions(current => ({ ...current, [key]: event.target.checked }))} />
                        Add to tracker
                      </label>
                    )}
                  </div>
                )
              })}
            </div>
          </details>
        ))}
        {duplicateCopies.length > 0 && (
          <details className="rounded-xl border border-slate-200 p-3">
            <summary className="cursor-pointer font-medium">Possible duplicate imports ({duplicateCopies.length})</summary>
            <p className="mt-2 text-xs text-slate-600">
              Every statement charge in these groups has a ledger match. Select the extra copies that belong to this card to exclude them from status points.
            </p>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
              <button type="button" disabled={saving || duplicateChanges.length === duplicateCopies.length}
                className="text-xs font-semibold text-alaska-blue hover:underline disabled:opacity-50"
                onClick={() => setDuplicateExclusions(Object.fromEntries(duplicateCopies.map(({ id }) => [id, true])))}>
                Stage all {duplicateCopies.length} copies
              </button>
              {duplicateChanges.length > 0 && <>
                <button type="button" disabled={saving} className="text-xs text-slate-600 hover:underline"
                  onClick={() => setDuplicateExclusions({})}>Clear staged copies</button>
                <span role="status" className="text-xs text-slate-600">{duplicateChanges.length} staged for exclusion</span>
              </>}
            </div>
            <ul className="mt-2 max-h-80 divide-y divide-slate-200 overflow-y-auto">
              {duplicateGroups.map(({ rows: statementRows, keeps, copies }) => (
                <li key={statementRows[0].statementMatchKey} className="space-y-1.5 py-3 text-xs">
                  {statementRows.map((row, index) => (
                    <div key={row.statementMatchKey}>
                      <p className="font-medium">Statement · {describeActivity(row)}</p>
                      <p className="text-slate-600">Keep · {describeActivity(keeps[index])}</p>
                    </div>
                  ))}
                  {copies.map(activity => (
                    <label key={activity.id} className="flex items-start gap-2 text-slate-700">
                      <input type="checkbox" disabled={saving} checked={!!duplicateExclusions[activity.id]}
                        onChange={event => setDuplicateExclusions(current => ({ ...current, [activity.id]: event.target.checked }))} />
                      <span>Exclude copy · {describeActivity(activity)}</span>
                    </label>
                  ))}
                </li>
              ))}
            </ul>
          </details>
        )}
        <details className="rounded-xl border border-slate-200 px-3 py-2">
          <summary className="cursor-pointer font-medium">Ledger transactions without a statement match ({otherUnmatched.length})</summary>
          <div className="mt-2 max-h-80 divide-y divide-slate-100 overflow-y-auto">
            {!otherUnmatched.length && <p className="py-2 text-slate-600">No other unmatched ledger transactions within the statement dates.</p>}
            {otherUnmatched.map(activity => {
              const statementOptions = openItems.filter(({ available }) => available.includes(activity))
              return (
                <div key={activity.id} className="space-y-2 py-2">
                  <p><strong>Tracker</strong> · {describeActivity(activity)}</p>
                  <StatementMatchSearch label="Find a statement match" source={activity} entries={review.statementRows}
                    canMatch={row => statementOptions.some(({ key }) => key === row.statementMatchKey)}
                    onMatch={row => choose(row.statementMatchKey, activity.id)} disabled={saving} />
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" disabled={saving || !!activity.plannedAs}
                      checked={!!exclusions[activity.id]}
                      onChange={event => setExclusions(current => ({ ...current, [activity.id]: event.target.checked }))} />
                    {accountKey && (activity.statementAccountKey === accountKey || activity.cardLast4 === statements[0].accountLast4)
                      ? 'Exclude from card status points'
                      : 'Confirm this is the statement card and exclude from card status points'}
                  </label>
                </div>
              )
            })}
          </div>
        </details>
        {lastQueued && (
          <div className="sticky bottom-0 z-10 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 shadow-md">
            <p role="status" className="min-w-0 text-xs text-slate-700">
              <strong className="font-semibold">Moved to Ready to apply.</strong> Save matches to apply it.
              <span className="block break-words text-slate-600">{lastQueued.row.notes} · {money.format(lastQueued.row.amount)}</span>
            </p>
            <button type="button" onClick={viewQueuedMatch}
              className="shrink-0 text-xs font-semibold text-alaska-blue hover:underline">View match</button>
          </div>
        )}
        {changeCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
            <div className="text-xs text-slate-600">
              <p>{transactionEdits ? `${transactionEdits} transaction ${transactionEdits === 1 ? 'edit' : 'edits'}` : 'Match links only'}
                {changedMonths.length === 0 && ' · No change to monthly points'}</p>
              {duplicateChanges.length > 0 && <p>{duplicateChanges.length} duplicate {duplicateChanges.length === 1 ? 'copy' : 'copies'} to exclude</p>}
              <p>Saving replaces the last review backup.</p>
              {changeCount > maxReviewWrites && <p role="alert">Save up to {maxReviewWrites} changes per review. Choose fewer statements.</p>}
            </div>
            <button type="button" disabled={saving || checkingPlaid || backup === undefined || changeCount > maxReviewWrites} onClick={apply}
              className="rounded-xl bg-alaska-blue px-4 py-2 font-semibold text-white disabled:opacity-40">
              {saving ? 'Saving…' : ready.length ? `Save ${ready.length} ${ready.length === 1 ? 'match' : 'matches'}${transactionEdits ? ' and apply edits' : ''}` : `Apply ${transactionEdits} ${transactionEdits === 1 ? 'edit' : 'edits'}`}
            </button>
          </div>
        )}
      </>}
      {backup && (
        <details className="border-t border-slate-200 pt-3 text-sm text-slate-600">
          <summary className="cursor-pointer">Last review backup · {backup.entries.length.toLocaleString()} transactions</summary>
          <div className="mt-2">
            {confirmRestoreId === backup.id ? (
              <div className="space-y-2">
                <p>Restore the fields changed by the last cleanup?</p>
                <div className="flex flex-wrap gap-3">
                  <button type="button" disabled={saving || checkingPlaid} onClick={restore} className="font-semibold text-alaska-blue hover:underline disabled:opacity-40">Confirm restore</button>
                  <button type="button" disabled={saving} onClick={() => setConfirmRestoreId(null)} className="text-slate-600 hover:underline">Cancel</button>
                </div>
              </div>
            ) : (
              <button type="button" disabled={saving} onClick={() => setConfirmRestoreId(backup.id)} className="font-semibold text-alaska-blue hover:underline">Restore last statement review</button>
            )}
          </div>
        </details>
      )}
    </div>
  )
}

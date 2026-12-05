import ReconciliationUpload from './ReconciliationUpload'
import { useMemo, useState } from 'react'
import { alaskaTicketNumber, identifyStatementRows, matchCardStatement, nearbyStatementEntry, parseCardStatement, sameStatementAmount, statementCorrection } from '../utils/cardStatement'
import { getCardMonths } from '../utils/calculations'
import { isStatementBillPayment, readBankOfAmericaStatement } from '../utils/bankOfAmericaStatement'

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

function describeActivity(activity) {
  return `${activity.postedDate || activity.date} · ${activity.notes || 'Card spend'} · ${money.format(activity.amount)}`
}

export default function CardStatementReview({ activities, year, backup, onApply, onRestore, onClose }) {
  const [rows, setRows] = useState([])
  const [statements, setStatements] = useState([])
  const [reading, setReading] = useState(false)
  const [choices, setChoices] = useState({})
  const [deferred, setDeferred] = useState({})
  const [rejected, setRejected] = useState({})
  const [exclusions, setExclusions] = useState({})
  const [selectedAdditions, setSelectedAdditions] = useState({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmRestoreId, setConfirmRestoreId] = useState(null)
  const accountKey = statements[0]?.accountKey
  const review = useMemo(() => {
    const ledger = activities.filter(activity => activity.type === 'card_spend' && activity.date
      && !activity.statementDuplicate
      && (!statements.length || !activity.cardLast4 || activity.cardLast4 === statements[0].accountLast4)
      && (!accountKey || !activity.statementAccountKey || accountKey === activity.statementAccountKey))
    const statementRows = identifyStatementRows(rows.filter(row => !isStatementBillPayment(row)), accountKey)
    const savedByKey = new Map()
    for (const activity of ledger) {
      if (!activity.statementMatchKey) continue
      const entries = savedByKey.get(activity.statementMatchKey) || []
      entries.push(activity)
      savedByKey.set(activity.statementMatchKey, entries)
    }
    const savedIds = new Set()
    const pending = statementRows.filter(row => {
      const entries = savedByKey.get(row.statementMatchKey) || []
      const activity = entries.length === 1 && entries[0]
      if (!activity || !sameStatementAmount(row, activity) || statementCorrection(row, activity)) return true
      savedIds.add(activity.id)
      return false
    })
    const pendingKeys = new Set(pending.map(row => row.statementMatchKey))
    const available = ledger.filter(({ id, statementMatchKey }) => !savedIds.has(id)
      && (!statementMatchKey || pendingKeys.has(statementMatchKey)))
    const items = matchCardStatement(pending, available).map(({ row, candidates, ticketMatch }) => ({
      row,
      strong: candidates,
      ticketMatch,
      candidates: ticketMatch ? candidates : [...candidates, ...available.filter(activity => {
        const statementTicket = alaskaTicketNumber(row.notes)
        const trackerTicket = activity.airlineTicketNumber || alaskaTicketNumber(activity.notes)
        return !candidates.includes(activity) && (activity.statementMatchKey === row.statementMatchKey
          || ((!statementTicket || !trackerTicket || statementTicket === trackerTicket)
            && nearbyStatementEntry(row, activity)))
      })],
    }))
    return { available, items, aligned: statementRows.length - pending.length }
  }, [rows, activities, accountKey, statements])

  const reserved = new Set(Object.values(choices).filter(Boolean))
  const candidateCount = new Map()
  for (const item of review.items) {
    for (const candidate of item.candidates) {
      if (rejected[item.row.statementMatchKey]?.includes(candidate.id)) continue
      candidateCount.set(candidate.id, (candidateCount.get(candidate.id) || 0) + 1)
    }
  }
  const items = review.items.map(({ row, strong, candidates, ticketMatch }) => {
    const key = row.statementMatchKey
    const blocked = rejected[key] || []
    const available = review.available.filter(activity => sameStatementAmount(row, activity)
      && (!activity.statementMatchKey || activity.statementMatchKey === key)
      && (!reserved.has(activity.id) || activity.id === choices[key]))
    const suggested = available.filter(activity => !blocked.includes(activity.id)
      && (candidates.includes(activity) || activity.id === deferred[key]))
    const candidate = strong.length === 1 && strong[0]
    const automatic = candidate && suggested.includes(candidate) && candidateCount.get(candidate.id) === 1
      && (ticketMatch || suggested.length === 1)
    const activity = choices[key] === undefined
      ? (automatic ? candidate : undefined)
      : available.find(({ id }) => id === choices[key])
    return { key, row, activity, suggested, available }
  })
  const chosenIds = new Set(items.flatMap(({ activity }) => activity ? [activity.id] : []))
  const ready = items.filter(({ activity }) => activity)
  const openItems = items.filter(({ activity }) => !activity).map(item => ({
    ...item, suggested: item.suggested.filter(({ id }) => !chosenIds.has(id)),
  }))
  const needsDecision = openItems.filter(({ suggested }) => suggested.length)
  const bankOnly = openItems.filter(({ suggested }) => !suggested.length)
  const pendingIds = new Set(needsDecision.flatMap(({ suggested }) => suggested.map(({ id }) => id)))
  const dates = rows.map(row => row.date).sort()
  const unmatchedTracker = review.available.filter(activity => {
    const date = activity.postedDate || activity.date
    return !activity.excludedFromCardPoints && !chosenIds.has(activity.id) && !pendingIds.has(activity.id)
      && (statements.length ? statements.some(statement => date >= statement.start && date <= statement.end
        && (!activity.cardLast4 || activity.cardLast4 === statement.accountLast4))
        : date >= dates[0] && date <= dates.at(-1))
  })
  const accountFields = accountKey ? { statementAccountKey: accountKey } : {}
  const stagedKeys = new Set(ready.map(({ key }) => key))
  const changes = [
    ...review.available.filter(({ id, statementMatchKey }) => stagedKeys.has(statementMatchKey)
      && !chosenIds.has(id)).map(activity => ({ activity, data: { statementMatchKey: null } })),
    ...ready.map(({ activity, row, key }) => ({
      activity, data: { ...statementCorrection(row, activity), statementMatchKey: key, ...accountFields },
    })),
    ...unmatchedTracker.filter(({ id, statementMatchKey }) => exclusions[id] && !stagedKeys.has(statementMatchKey)).map(activity => ({
      activity, data: { excludedFromCardPoints: true },
    })),
  ]
  const additions = bankOnly.filter(({ key }) => selectedAdditions[key])
    .map(({ row }) => ({
      data: { ...row, ...accountFields, type: 'card_spend', postedDate: row.date, source: 'bank_statement' },
    }))
  const changeCount = changes.length + additions.length
  const transactionEdits = ready.filter(({ row, activity }) => statementCorrection(row, activity)).length
    + changes.filter(({ data }) => data.excludedFromCardPoints === true && !data.statementMatchKey).length
    + additions.length
  const updates = new Map(changes.map(({ activity, data }) => [activity.id, data]))
  const before = new Map(getCardMonths(activities, year).map(month => [month.close, month.spendPoints]))
  const after = new Map(getCardMonths([
    ...activities.map(activity => ({ ...activity, ...updates.get(activity.id) })),
    ...additions.map(({ data }) => data),
  ], year)
    .map(month => [month.close, month.spendPoints]))
  const changedMonths = [...new Set([...before.keys(), ...after.keys()])].filter(date => (before.get(date) || 0) !== (after.get(date) || 0))

  function choose(key, id) {
    setChoices(current => ({ ...current, [key]: id }))
    setSelectedAdditions(current => ({ ...current, [key]: false }))
    if (id) {
      setRejected(current => ({ ...current, [key]: (current[key] || []).filter(candidate => candidate !== id) }))
      setExclusions(current => ({ ...current, [id]: false }))
    }
  }

  function defer(key, id) {
    setDeferred(current => ({ ...current, [key]: id }))
    choose(key, '')
  }

  function reject(key, id) {
    setRejected(current => ({ ...current, [key]: [...(current[key] || []), id] }))
    choose(key, '')
  }

  async function upload(files) {
    setRows([])
    setStatements([])
    setSelectedAdditions({})
    setChoices({})
    setDeferred({})
    setRejected({})
    setExclusions({})
    setError('')
    if (!files.length) return
    setReading(true)
    try {
      if (files.length === 1 && /\.csv$/i.test(files[0].name)) {
        setRows(parseCardStatement(await files[0].text()))
        return
      }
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
          description="Bank of America PDFs for one card, or one prepared CSV"
          busyLabel="Checking statement totals…"
          reading={reading}
          disabled={saving}
          accept=".pdf,.csv,application/pdf,text/csv"
          multiple
          onChange={event => {
            const files = Array.from(event.target.files)
            event.target.value = ''
            if (files.length) upload(files)
          }}
        />
      </div>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {rows.length > 0 && <>
        {changedMonths.length > 0 && (
          <section className="rounded-xl border border-slate-200 bg-slate-50 p-3">
            <h3 className="font-semibold text-slate-800">Estimated monthly card points after saving</h3>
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
          { label: 'Ready to apply', entries: ready },
          { label: 'Needs decision', entries: needsDecision },
          { label: 'Statement transactions without a ledger match', entries: bankOnly, unmatched: true },
        ].filter(group => group.entries.length || group.unmatched).map(({ label, entries, unmatched }) => (
          <details key={label} className="rounded-xl border border-slate-200 px-3 py-2">
            <summary className="cursor-pointer font-medium">{label} ({entries.length})</summary>
            <div className="mt-2 max-h-80 divide-y divide-slate-100 overflow-y-auto">
              {unmatched && !entries.length && <p className="py-2 text-slate-600">No unmatched statement transactions.</p>}
              {entries.map(({ key, row, activity, suggested, available }) => {
                const sameName = activity?.notes === row.notes
                const trackerDate = activity?.postedDate || activity?.date
                const correction = activity && statementCorrection(row, activity)
                const trackerOptions = available.filter(({ id }) => id === activity?.id
                  || (!chosenIds.has(id) && (activity || !suggested.some(candidate => candidate.id === id))))
                const trackerPicker = trackerOptions.length > (activity ? 1 : 0) && (
                  <select aria-label={`Tracker match for ${row.notes}, ${money.format(row.amount)}, posted ${row.date}`}
                    className="max-w-full rounded-lg border border-slate-200 p-1" value={activity?.id || ''}
                    disabled={saving} onChange={event => event.target.value ? choose(key, event.target.value) : defer(key, activity?.id)}>
                    <option value="">{activity ? 'Leave for review' : 'Choose a tracker match'}</option>
                    {trackerOptions.map(candidate => (
                      <option key={candidate.id} value={candidate.id}>{describeActivity(candidate)}{rejected[key]?.includes(candidate.id) ? ' · Rejected earlier' : ''}</option>
                    ))}
                  </select>
                )
                return (
                  <div key={key} className="space-y-2 py-2.5">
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
                      {trackerPicker && <div className="mt-2">{trackerPicker}</div>}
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
                    {!activity && (unmatched || trackerPicker) && (
                      <details className="text-xs">
                        <summary className="cursor-pointer font-medium text-alaska-blue">{unmatched ? 'Find a ledger match' : 'Find another ledger match'}</summary>
                        <div className="mt-2">{trackerPicker || <p className="text-slate-600">No available ledger entries with the same amount.</p>}</div>
                      </details>
                    )}
                    {unmatched && !row.excludedFromCardPoints && (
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
        <details className="rounded-xl border border-slate-200 px-3 py-2">
          <summary className="cursor-pointer font-medium">Ledger transactions without a statement match ({unmatchedTracker.length})</summary>
          <div className="mt-2 max-h-80 divide-y divide-slate-100 overflow-y-auto">
            {!unmatchedTracker.length && <p className="py-2 text-slate-600">No unmatched ledger transactions within the statement dates.</p>}
            {unmatchedTracker.map(activity => {
              const statementOptions = openItems.filter(({ available }) => available.includes(activity))
              return (
                <div key={activity.id} className="space-y-2 py-2">
                  <p><strong>Tracker</strong> · {describeActivity(activity)}</p>
                  <details className="text-xs">
                    <summary className="cursor-pointer font-medium text-alaska-blue">Find a statement match</summary>
                    <div className="mt-2">
                      {statementOptions.length ? <select aria-label={`Statement match for ${describeActivity(activity)}`} value=""
                          className="max-w-full rounded-lg border border-slate-200 p-1" disabled={saving}
                          onChange={event => choose(event.target.value, activity.id)}>
                          <option value="">Choose a statement match</option>
                          {statementOptions.map(({ key, row }) => (
                            <option key={key} value={key}>{row.date} · {row.notes} · {money.format(row.amount)}</option>
                          ))}
                      </select> : <p className="text-slate-600">No available statement transactions with the same amount.</p>}
                    </div>
                  </details>
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" disabled={saving || !!activity.plannedAs}
                      checked={!!exclusions[activity.id]}
                      onChange={event => setExclusions(current => ({ ...current, [activity.id]: event.target.checked }))} />
                    Exclude from card status points
                  </label>
                </div>
              )
            })}
          </div>
        </details>
        {changeCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-3">
            <div className="text-xs text-slate-600">
              <p>{transactionEdits ? `${transactionEdits} transaction ${transactionEdits === 1 ? 'edit' : 'edits'}` : 'Match links only'}
                {changedMonths.length === 0 && ' · No change to monthly points'}</p>
              <p>Saving replaces the last review backup.</p>
            </div>
            <button type="button" disabled={saving || backup === undefined} onClick={apply}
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
                  <button type="button" disabled={saving} onClick={restore} className="font-semibold text-alaska-blue hover:underline disabled:opacity-40">Confirm restore</button>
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

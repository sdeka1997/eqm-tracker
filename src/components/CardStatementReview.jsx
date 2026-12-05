import { useMemo, useState } from 'react'
import { matchCardStatement, parseCardStatement, statementCorrection } from '../utils/cardStatement'
import { getCardMonths } from '../utils/calculations'
import { readBankOfAmericaStatement } from '../utils/bankOfAmericaStatement'

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

export default function CardStatementReview({ activities, year, backup, onApply, onRestore, onClose }) {
  const [rows, setRows] = useState([])
  const [statements, setStatements] = useState([])
  const [reading, setReading] = useState(false)
  const [choices, setChoices] = useState({})
  const [duplicates, setDuplicates] = useState({})
  const [selectedAdditions, setSelectedAdditions] = useState({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [confirmRestoreId, setConfirmRestoreId] = useState(null)
  const matches = useMemo(() => matchCardStatement(rows, activities), [rows, activities])
  const counts = new Map()
  for (const { candidates } of matches) {
    for (const { id } of candidates) counts.set(id, (counts.get(id) || 0) + 1)
  }
  const selected = matches.map(({ candidates }, index) => {
    if (choices[index] !== undefined) return candidates.find(({ id }) => id === choices[index])
    return candidates.length === 1 && counts.get(candidates[0].id) === 1 ? candidates[0] : undefined
  })
  const chosenIds = new Set(selected.filter(Boolean).map(({ id }) => id))
  const changes = []
  const review = []
  let aligned = 0
  for (const [index, { row, candidates }] of matches.entries()) {
    if (matches[index].alignedGroup) {
      aligned++
      continue
    }
    const activity = selected[index]
    const correction = activity && statementCorrection(row, activity)
    if (correction) changes.push({ activity, data: correction })
    if (activity && !correction && candidates.length === 1) {
      aligned++
      continue
    }
    const extra = candidates.filter(candidate => activity && counts.get(candidate.id) === 1 && !chosenIds.has(candidate.id))
    for (const candidate of extra) {
      if (duplicates[candidate.id]) changes.push({
        activity: candidate, data: { statementDuplicate: true, excludedFromCardPoints: true },
      })
    }
    review.push({ index, row, candidates, activity, extra })
  }
  const bankOnly = review.filter(({ row, candidates }) => !row.excludedFromCardPoints && !candidates.length)
    .map(item => {
      const { row } = item
      const nearby = activities.filter(activity => activity.type === 'card_spend' && activity.date
        && Math.round(activity.amount * 100) === Math.round(row.amount * 100)
        && Math.abs(Date.parse(activity.date) - Date.parse(row.date)) <= 7 * 86400000)
      return { ...item, nearby }
    })
  const noNearby = bankOnly.filter(({ nearby }) => nearby.length === 0)
  const withNearby = bankOnly.filter(({ nearby }) => nearby.length > 0)
  const additions = noNearby.filter(({ index }) => selectedAdditions[index])
    .map(({ row }) => ({
      data: { ...row, type: 'card_spend', postedDate: row.date, source: 'bank_statement' },
    }))
  const changeCount = changes.length + additions.length
  const dates = rows.map(row => row.date).sort()
  const bankCandidateIds = new Set(matches.flatMap(({ candidates }) => candidates.map(({ id }) => id)))
  const unmatchedTracker = activities.filter(activity => activity.type === 'card_spend'
    && !activity.excludedFromCardPoints && (statements.length
      ? statements.some(statement => activity.date >= statement.start && activity.date <= statement.end)
      : activity.date >= dates[0] && activity.date <= dates.at(-1))
    && !bankCandidateIds.has(activity.id))
  const updates = new Map(changes.map(({ activity, data }) => [activity.id, data]))
  const before = new Map(getCardMonths(activities, year).map(month => [month.close, month.spendPoints]))
  const after = new Map(getCardMonths([
    ...activities.map(activity => ({ ...activity, ...updates.get(activity.id) })),
    ...additions.map(({ data }) => data),
  ], year)
    .map(month => [month.close, month.spendPoints]))
  const changedMonths = [...new Set([...before.keys(), ...after.keys()])].filter(date => (before.get(date) || 0) !== (after.get(date) || 0))

  async function upload(files) {
    setRows([])
    setStatements([])
    setSelectedAdditions({})
    setChoices({})
    setDuplicates({})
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
      {backup && (
        <section className="rounded-xl border border-slate-200 p-3 space-y-2">
          <p>Backup available for the last cleanup · {backup.entries.length.toLocaleString()} transactions</p>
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
        </section>
      )}
      <label className="block space-y-2 text-slate-700">
        <span className="block font-medium">Bank of America statements</span>
        <input type="file" accept=".pdf,.csv,application/pdf,text/csv" multiple disabled={reading || saving}
          onChange={event => upload(Array.from(event.target.files))} />
      </label>
      <p className="text-xs text-slate-600">Upload one or more PDFs for the same card, or one prepared CSV.</p>
      {reading && <p role="status" className="text-slate-600">Checking statement totals…</p>}
      {statements.length > 0 && (
        <details className="rounded-xl border border-slate-200 px-3 py-2 text-slate-700">
          <summary className="cursor-pointer font-medium">{statements.length} verified statement{statements.length === 1 ? '' : 's'} · Card ending in {statements[0].accountLast4}</summary>
          <ul className="mt-2 space-y-1">
            {statements.map(({ start, end }) => <li key={start}>{start} through {end}</li>)}
          </ul>
        </details>
      )}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {rows.length > 0 && <>
        <section className="rounded-xl border border-slate-200 bg-slate-50 p-4">
          <h3 className="font-semibold text-slate-800">Estimated card status points</h3>
          <p className="mt-1 text-slate-600">Your tracker now vs. after the proposed corrections.</p>
          {changedMonths.length ? (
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
          ) : <p className="mt-2">No change to monthly totals.</p>}
        </section>

        <p className="text-slate-600">{aligned.toLocaleString()} transactions already aligned. Posting-date edits within the same month generally leave that month’s points unchanged. A change to the balance carried forward can affect later months.</p>
        {[
          { label: 'Proposed corrections', items: review.filter(item => item.activity && statementCorrection(item.row, item.activity) && item.candidates.length === 1) },
          { label: 'Matches to review', items: review.filter(item => item.candidates.length && (item.candidates.length !== 1 || !item.activity)) },
        ].filter(group => group.items.length > 0).map(({ label, items }) => (
          <details key={label} className="rounded-xl border border-slate-200 px-3 py-2">
            <summary className="cursor-pointer font-medium">{label} ({items.length})</summary>
            {label === 'Matches to review' && <p className="mt-2 text-slate-600">Choose a tracker match when you recognize the charge. Leave uncertain matches for review.</p>}
            <div className="mt-2 max-h-80 divide-y divide-slate-100 overflow-y-auto">
              {items.map(({ index, row, candidates, activity, extra }) => (
            <div key={index} className="py-2 space-y-1">
              <p className="font-medium">{row.notes} · {money.format(row.amount)}</p>
              <p className="text-slate-600">
                {activity && activity.date !== row.date ? `Posting date: ${activity.date} → ${row.date}` : `Bank posted ${row.date}`}
                {row.excludedFromCardPoints && ' · Excluded from SP'}
              </p>
              {candidates.length > 0 && (
                <select
                  aria-label={`Tracker match for ${row.notes}, posted ${row.date}`}
                  className="max-w-full border border-slate-200 rounded-lg p-1"
                  value={activity?.id || ''}
                  disabled={saving}
                  onChange={event => {
                    setChoices(current => ({ ...current, [index]: event.target.value }))
                    setDuplicates({})
                  }}
                >
                  <option value="">Leave for review</option>
                  {candidates.map(candidate => <option key={candidate.id} value={candidate.id} disabled={chosenIds.has(candidate.id) && activity?.id !== candidate.id}>
                    {candidate.date} · {candidate.notes}
                  </option>)}
                </select>
              )}
              {extra.map(candidate => <label key={candidate.id} className="flex items-start gap-2 text-amber-800">
                <input type="checkbox" className="mt-1" checked={!!duplicates[candidate.id]} disabled={saving || !!candidate.plannedAs}
                  onChange={event => setDuplicates(current => ({ ...current, [candidate.id]: event.target.checked }))} />
                <span>Exclude duplicate · {candidate.date} · {candidate.notes}{candidate.plannedAs ? ' · Linked to a projection' : ''}</span>
              </label>)}
            </div>
              ))}
            </div>
          </details>
        ))}
        {noNearby.length > 0 && (
          <details open className="rounded-xl border border-slate-200 px-3 py-2">
            <summary className="cursor-pointer font-medium">No nearby tracker match ({noNearby.length})</summary>
            <p className="mt-2 text-slate-600">Select the charges or refunds you confirmed are missing.</p>
            <ul className="mt-2 max-h-80 divide-y divide-slate-100 overflow-y-auto">
              {noNearby.map(({ index, row }) => (
                <li key={index} className="py-2">
                  <label className="flex items-start gap-2">
                    <input type="checkbox" className="mt-1" disabled={saving}
                      checked={!!selectedAdditions[index]}
                      onChange={event => setSelectedAdditions(current => ({ ...current, [index]: event.target.checked }))}
                    />
                    <span>{row.date} · {row.notes} · {money.format(row.amount)}</span>
                  </label>
                </li>
              ))}
            </ul>
          </details>
        )}
        {withNearby.length > 0 && (
          <details className="rounded-xl border border-slate-200 px-3 py-2">
            <summary className="cursor-pointer font-medium">Possible existing tracker entries ({withNearby.length})</summary>
            <p className="mt-2 text-slate-600">The tracker has the same amount within seven days. These entries are left alone because adding them could duplicate a charge.</p>
            <ul className="mt-2 max-h-80 divide-y divide-slate-100 overflow-y-auto">
              {withNearby.map(({ index, row, nearby }) => (
                <li key={index} className="py-2">
                  <p>{row.date} · {row.notes} · {money.format(row.amount)}</p>
                  <ul className="mt-1 space-y-0.5 text-slate-600">
                    {nearby.map(activity => <li key={activity.id}>Tracker · {activity.date} · {activity.notes || 'Card spend'}</li>)}
                  </ul>
                </li>
              ))}
            </ul>
          </details>
        )}
        {!!unmatchedTracker.length && (
          <details className="text-slate-700">
            <summary className="cursor-pointer">{unmatchedTracker.length} tracker transactions with no suggested bank match</summary>
            <ul className="mt-2 max-h-48 overflow-auto space-y-1">
              {unmatchedTracker.map(activity => <li key={activity.id}>{activity.date} · {activity.notes || 'Card spend'} · {money.format(activity.amount)}</li>)}
            </ul>
          </details>
        )}
        {changeCount > 0 && <p className="text-slate-600">Apply saves the corrections and creates a backup. Each new cleanup replaces the previous backup.</p>}
        <button type="button" disabled={!changeCount || saving || backup === undefined} onClick={apply}
          className="rounded-xl bg-alaska-blue px-4 py-2 text-white disabled:opacity-40">
          {saving ? 'Applying…' : `Apply ${changeCount} changes`}
        </button>
      </>}
    </div>
  )
}

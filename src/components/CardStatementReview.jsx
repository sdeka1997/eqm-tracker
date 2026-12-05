import { useMemo, useState } from 'react'
import { matchCardStatement, parseCardStatement, statementCorrection } from '../utils/cardStatement'
import { getCardMonths } from '../utils/calculations'

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

export default function CardStatementReview({ activities, year, onApply, onClose }) {
  const [rows, setRows] = useState([])
  const [choices, setChoices] = useState({})
  const [duplicates, setDuplicates] = useState({})
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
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
  const dates = rows.map(row => row.date).sort()
  const bankCandidateIds = new Set(matches.flatMap(({ candidates }) => candidates.map(({ id }) => id)))
  const unmatchedTracker = activities.filter(activity => activity.type === 'card_spend'
    && !activity.excludedFromCardPoints && activity.date >= dates[0] && activity.date <= dates.at(-1)
    && !bankCandidateIds.has(activity.id))
  const updates = new Map(changes.map(({ activity, data }) => [activity.id, data]))
  const before = new Map(getCardMonths(activities, year).map(month => [month.close, month.spendPoints]))
  const after = new Map(getCardMonths(activities.map(activity => ({ ...activity, ...updates.get(activity.id) })), year)
    .map(month => [month.close, month.spendPoints]))
  const changedMonths = [...new Set([...before.keys(), ...after.keys()])].filter(date => (before.get(date) || 0) !== (after.get(date) || 0))

  async function upload(file) {
    setRows([])
    setChoices({})
    setDuplicates({})
    setError('')
    if (!file) return
    try {
      setRows(parseCardStatement(await file.text()))
    } catch (error) {
      setError(error.message)
    }
  }

  async function apply() {
    setSaving(true)
    setError('')
    try {
      await onApply(changes)
      onClose()
    } catch (error) {
      setError(error.message)
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4 text-sm">
      <label className="block space-y-2 text-slate-700">
        <span className="block font-medium">Bank statement CSV</span>
        <input type="file" accept=".csv,text/csv" disabled={saving} onChange={event => upload(event.target.files[0])} />
      </label>
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {rows.length > 0 && <>
        <p>{aligned.toLocaleString()} already aligned · {matches.filter(({ row, candidates }) => !row.excludedFromCardPoints && !candidates.length).length.toLocaleString()} bank entries with no suggested tracker match</p>
        <p className="text-slate-600">Confirm posting dates and spending eligibility below. Review repeated charges against the statement before marking a duplicate.</p>
        <div className="divide-y divide-slate-100 max-h-80 overflow-y-auto border border-slate-200 rounded-xl px-3">
          {review.filter(({ row, candidates }) => !row.excludedFromCardPoints || candidates.length).map(({ index, row, candidates, activity, extra }) => (
            <div key={index} className="py-2 space-y-1">
              <p className="font-medium">{row.notes} · {money.format(row.amount)}</p>
              <p className="text-slate-600">Bank posted {row.date}{row.excludedFromCardPoints ? ' · Excluded from SP' : ''}</p>
              {candidates.length === 0 ? <p className="text-amber-700">No suggested tracker match</p> : (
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
        {!!unmatchedTracker.length && (
          <details className="text-slate-700">
            <summary className="cursor-pointer">{unmatchedTracker.length} tracker transactions with no suggested bank match</summary>
            <ul className="mt-2 max-h-48 overflow-auto space-y-1">
              {unmatchedTracker.map(activity => <li key={activity.id}>{activity.date} · {activity.notes || 'Card spend'} · {money.format(activity.amount)}</li>)}
            </ul>
          </details>
        )}
        {changedMonths.length > 0 && (
          <ul className="space-y-1 text-slate-700" aria-label="Estimated status points after corrections">
            {changedMonths.sort().map(date => <li key={date}>{date.slice(0, 7)} · {before.get(date) || 0} → {after.get(date) || 0} SP</li>)}
          </ul>
        )}
        <button type="button" disabled={!changes.length || saving} onClick={apply}
          className="rounded-xl bg-alaska-blue px-4 py-2 text-white disabled:opacity-40">
          {saving ? 'Applying…' : `Apply ${changes.length} changes`}
        </button>
      </>}
    </div>
  )
}

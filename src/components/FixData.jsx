import { useState } from 'react'
import { getCardMonths } from '../utils/calculations'
import { activeStatementLedger, confirmedCardFields, coveredByStatement, knownAssignmentCards, maxCardAssignments,
  statementPeriodType } from '../utils/statementCoverage'

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

export default function FixData({ records, entries, year, verifiedCard, backup, onSave, onUndo, onBack, onIdentifyCard }) {
  const [chosenCard, setChosenCard] = useState(null)
  const [selected, setSelected] = useState(new Set())
  const [saving, setSaving] = useState(false)
  const [confirmUndo, setConfirmUndo] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const periods = records.filter(record => record.type === statementPeriodType)
  const cards = knownAssignmentCards(records, verifiedCard)
  const target = cards.find(card => card.last4 === chosenCard) || (cards.length === 1 ? cards[0] : verifiedCard)
  const last4 = target?.last4
  const eligible = target ? entries.filter(entry => !entry.cardLast4 || entry.cardLast4 === last4) : []
  const bulkEntries = eligible.slice(0, maxCardAssignments)
  const assignments = eligible.filter(entry => selected.has(entry.id))
  const allChecked = bulkEntries.length > 0 && bulkEntries.every(entry => selected.has(entry.id))
  const fields = target ? confirmedCardFields(target) : {}
  const affected = assignments.filter(entry => coveredByStatement({ ...entry, ...fields }, periods)).length
  const points = ledger => getCardMonths(activeStatementLedger(ledger), year).reduce((total, month) => total + month.spendPoints, 0)
  const pointsBefore = affected ? points(records) : 0
  const assignmentIds = new Set(assignments.map(entry => entry.id))
  const pointsAfter = affected ? points(records.map(record => assignmentIds.has(record.id) ? { ...record, ...fields } : record)) : 0

  async function apply(undo = false) {
    setSaving(true)
    setNotice('')
    setError('')
    try {
      if (undo) {
        await onUndo(backup.id)
        setNotice('Restored the previous card assignments.')
      } else {
        await onSave(assignments, target, periods.map(period => period.id))
        setNotice(`Assigned ${assignments.length} ${assignments.length === 1 ? 'entry' : 'entries'} to card ${last4}.`)
      }
      setSelected(new Set())
      setConfirmUndo(false)
    } catch (error) {
      setError(error.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4 text-sm">
      {onBack && (
        <button type="button" disabled={saving} onClick={onBack} className="text-xs font-semibold text-alaska-blue hover:underline">
          ← Back to statement import
        </button>
      )}
      {notice && <p role="status" className="text-emerald-700">{notice}</p>}
      {error && <p role="alert" className="text-red-700">{error}</p>}
      {entries.length ? (
        <section className="space-y-3" aria-label="Assign older bank imports to a card">
          <div>
            <h3 className="font-semibold text-slate-800">{entries.length} older {entries.length === 1 ? 'import needs' : 'imports need'} a card assignment</h3>
            <p className="mt-1 text-xs text-slate-600">Select the entries that belong to the card so future statements can replace them.</p>
          </div>
          {cards.length === 1 && <p className="rounded-lg bg-slate-50 px-3 py-2 font-medium text-slate-800">Card ending in {last4}</p>}
          {cards.length > 1 && (
            <label className="block w-fit text-xs font-medium text-slate-700">
              Assign to card
              <select value={last4 || ''} disabled={saving} onChange={event => { setChosenCard(event.target.value); setSelected(new Set()) }}
                className="mt-1 block rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm">
                <option value="" disabled>Choose a card</option>
                {cards.map(card => <option key={card.last4} value={card.last4}>Card ending in {card.last4}</option>)}
              </select>
            </label>
          )}
          {cards.length === 0 && (
            <p className="text-xs text-slate-600">
              Upload a bank statement to identify the card.{' '}
              {onIdentifyCard && <button type="button" onClick={onIdentifyCard} className="font-semibold text-alaska-blue hover:underline">Choose statements</button>}
            </p>
          )}
          {eligible.length > 0 && (
            <>
              <label className="flex items-start gap-2 font-medium text-slate-800">
                <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" disabled={saving} checked={allChecked}
                  ref={input => { if (input) input.indeterminate = assignments.length > 0 && !allChecked }}
                  onChange={event => setSelected(new Set(event.target.checked ? bulkEntries.map(({ id }) => id) : []))} />
                <span>{eligible.length === 1 ? 'Select this entry'
                  : eligible.length > maxCardAssignments ? `Select the first ${maxCardAssignments} entries` : `Select all ${eligible.length} entries`}</span>
              </label>
              <details className="text-xs text-slate-600">
                <summary className="cursor-pointer py-1">Review individual entries · {assignments.length} of {eligible.length} selected</summary>
                <ul className="mt-2 max-h-64 divide-y divide-slate-100 overflow-auto">
                  {eligible.map(entry => (
                    <li key={entry.id} className="py-2">
                      <label className="flex items-start justify-between gap-3">
                        <span className="flex min-w-0 items-start gap-2">
                          <input type="checkbox" className="mt-0.5" disabled={saving} checked={selected.has(entry.id)} onChange={event => {
                            const checked = event.target.checked
                            setSelected(current => {
                              const next = new Set(current)
                              if (checked) next.add(entry.id)
                              else next.delete(entry.id)
                              return next
                            })
                          }} />
                          <span>{entry.postedDate || entry.date} · {entry.notes || 'Bank transaction'}</span>
                        </span>
                        <span className="shrink-0 tabular-nums">{currency.format(entry.amount)}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </details>
            </>
          )}
          {affected > 0 && (
            <p role="status" className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700">
              {affected} {affected === 1 ? 'entry is' : 'entries are'} covered by saved statements and will stop counting.
              {' '}Estimated {year} card spend points · {pointsBefore.toLocaleString()} SP → {pointsAfter.toLocaleString()} SP
            </p>
          )}
          {assignments.length > maxCardAssignments && <p className="text-xs text-slate-600">Save up to {maxCardAssignments} assignments at a time.</p>}
          {target && (
            <div className="flex justify-end">
              <button type="button" disabled={saving || confirmUndo || backup === undefined || !assignments.length || assignments.length > maxCardAssignments}
                onClick={() => apply()} className="rounded-lg bg-alaska-blue px-4 py-2 font-semibold text-white disabled:opacity-40">
                {saving ? 'Saving…' : assignments.length ? `Assign ${assignments.length} ${assignments.length === 1 ? 'entry' : 'entries'} to ${last4}` : 'Assign selected entries'}
              </button>
            </div>
          )}
        </section>
      ) : <p className="text-slate-600">All older imports in this review have a card assignment.</p>}
      {backup && (confirmUndo ? (
        <div className="space-y-2 text-xs text-slate-600">
          <p>Restore the card details from before the last assignment?</p>
          <button type="button" disabled={saving} onClick={() => apply(true)} className="mr-3 font-semibold text-alaska-blue">Confirm undo</button>
          <button type="button" disabled={saving} onClick={() => setConfirmUndo(false)}>Cancel</button>
        </div>
      ) : <button type="button" disabled={saving} onClick={() => setConfirmUndo(true)} className="text-xs text-alaska-blue hover:underline">Undo last card assignment</button>)}
    </div>
  )
}

import { useState } from 'react'
import { getCardMonths } from '../utils/calculations'
import { activeStatementLedger, confirmedCardFields, coveredByStatement, maxCardAssignments,
  statementPeriodType } from '../utils/statementCoverage'

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

export default function FixData({ records, entries, year, verifiedCard, backup, onSave, onUndo, onBack }) {
  const [last4, setLast4] = useState(verifiedCard?.last4 || '')
  const [selected, setSelected] = useState(new Set())
  const [saving, setSaving] = useState(false)
  const [confirmUndo, setConfirmUndo] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const periods = records.filter(record => record.type === statementPeriodType)
  const savedCard = periods.find(period => period.accountLast4 === last4)
  const target = last4 === verifiedCard?.last4 ? verifiedCard : { last4, accountKey: savedCard?.accountKey }
  const validCard = /^\d{4}$/.test(last4)
  const eligible = entries.filter(entry => !entry.cardLast4 || entry.cardLast4 === last4)
  const bulkEntries = eligible.slice(0, maxCardAssignments)
  const assignments = eligible.filter(entry => selected.has(entry.id))
  const allChecked = bulkEntries.length > 0 && bulkEntries.every(entry => selected.has(entry.id))
  const fields = confirmedCardFields(target)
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
        <section className="space-y-3 rounded-xl border border-slate-200 p-3" aria-label="Assign older bank imports to a card">
          <h3 className="font-semibold text-slate-800">{entries.length} older {entries.length === 1 ? 'import needs' : 'imports need'} a card assignment</h3>
          <p className="text-xs text-slate-600">Choose a card and select its entries. This updates their saved card details for future statement imports.</p>
          <label className="block w-fit text-xs text-slate-700">
            Card’s last four digits
            <input value={last4} type="text" inputMode="numeric" autoComplete="off" maxLength={4} disabled={saving}
              onChange={event => { setLast4(event.target.value.replace(/\D/g, '')); setSelected(new Set()) }}
              className="mt-1 block w-28 rounded-lg border border-slate-200 bg-white px-3 py-1.5 tabular-nums" />
          </label>
          {eligible.length > 0 && (
            <>
              <label className="flex items-start gap-2 font-medium text-slate-800">
                <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" disabled={saving || !validCard} checked={allChecked}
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
                          <input type="checkbox" className="mt-0.5" disabled={saving || !validCard} checked={selected.has(entry.id)} onChange={event => {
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
          <button type="button" disabled={saving || confirmUndo || backup === undefined || !validCard || !assignments.length || assignments.length > maxCardAssignments}
            onClick={() => apply()} className="rounded-lg bg-alaska-blue px-4 py-2 font-semibold text-white disabled:opacity-40">
            {saving ? 'Saving…' : `Assign ${assignments.length || 'selected'} ${assignments.length === 1 ? 'entry' : 'entries'} to ${validCard ? last4 : 'card'}`}
          </button>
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

import { useState } from 'react'
import { cardSpendReviewItems } from '../utils/alaskaReconciliation'
import { getToday } from '../utils/calculations'
import { isStatementBacked } from '../utils/statementCoverage'

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

export default function ReviewCardSpend({ row, activities, onCorrectDate, onImportStatements }) {
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(null)
  const [date, setDate] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const review = row.result !== 'Match' && row.result !== 'N/A'
  const { month, nearby } = open && review ? cardSpendReviewItems(activities, row.date)
    : { month: row.cardMonth?.items || [], nearby: [] }

  async function saveDate(event) {
    event.preventDefault()
    setSaving(true)
    setError('')
    try {
      await onCorrectDate(editing, date)
      setEditing(null)
      setNotice('Posting date saved.')
    } catch (error) {
      setError(error.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <details className="mt-2 text-xs text-slate-600" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className={`cursor-pointer ${review ? 'font-semibold text-alaska-blue' : ''}`}>
        {review ? 'Review transactions' : 'Transactions'}{row.cardMonth && ` · ${currency.format(row.cardMonth.postedSpend)} net`}
      </summary>
      {open && (
        <div className="mt-2 space-y-2">
          {row.result === 'No Alaska credit in CSV' && <p>Check a newer export if Alaska has since posted the credit.</p>}
          {review && (
            <p>Compare posting dates with your bank statement.
              {onImportStatements && <> <button type="button" onClick={onImportStatements}
                className="font-semibold text-alaska-blue hover:underline">Import bank statements</button></>}
            </p>
          )}
          {notice && <p role="status" className="text-emerald-700">{notice}</p>}
          {month.length === 0 && <p>No card transactions recorded in this month.</p>}
          {[{ label: '', items: month }, { label: 'Near this month’s cutoff', items: nearby }].map(({ label, items }) => items.length > 0 && (
            <div key={label}>
              {label && <p className="font-medium text-slate-700">{label}</p>}
              <ul className="divide-y divide-slate-100">
                {items.map(charge => {
                  const statementBacked = isStatementBacked(charge)
                  return (
                    <li key={charge.id} className="py-1.5">
                      <div className="flex justify-between gap-3">
                        <span className="min-w-0 break-words">{charge.date} · {charge.notes || 'Card transaction'}
                          {charge.excludedFromCardPoints && ' · Excluded from SP'}
                          {review && statementBacked && ' · Statement date'}
                        </span>
                        <span className="shrink-0 tabular-nums">{currency.format(charge.amount ?? 0)}</span>
                      </div>
                      {editing?.id === charge.id ? (
                        <form onSubmit={saveDate} className="mt-2 flex flex-wrap items-end gap-2">
                          <label>
                            Posting date shown by your bank
                            <input type="date" required max={getToday()} value={date} disabled={saving} onChange={event => setDate(event.target.value)}
                              className="mt-1 block rounded-lg border border-slate-200 bg-white px-2 py-1" />
                          </label>
                          <button type="submit" disabled={saving || !date || date === editing.date}
                            className="rounded-lg bg-alaska-blue px-2 py-1.5 font-semibold text-white disabled:opacity-40">
                            {saving ? 'Saving…' : 'Save posting date'}
                          </button>
                          <button type="button" disabled={saving} onClick={() => { setEditing(null); setError('') }}
                            className="px-2 py-1.5 hover:underline">Cancel</button>
                          {error && <p role="alert" className="w-full text-red-700">{error}</p>}
                        </form>
                      ) : review && !statementBacked && onCorrectDate && (
                        <button type="button" disabled={saving} onClick={() => {
                          setEditing(charge)
                          setDate(charge.date)
                          setError('')
                          setNotice('')
                        }} className="mt-1 font-medium text-alaska-blue hover:underline">Correct posting date</button>
                      )}
                    </li>
                  )
                })}
              </ul>
            </div>
          ))}
          {row.cardMonth && <p>Balance carried forward {currency.format(row.cardMonth.carry)}</p>}
        </div>
      )}
    </details>
  )
}

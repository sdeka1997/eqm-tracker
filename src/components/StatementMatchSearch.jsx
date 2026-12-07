import { useState } from 'react'

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const pageSize = 10

export default function StatementMatchSearch({ label, source, entries, excludeId, canMatch, onMatch, disabled }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(pageSize)
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  const results = open ? entries.filter(entry => !excludeId || entry.id !== excludeId).map(entry => {
    const date = entry.postedDate || entry.date
    const amount = money.format(entry.amount)
    const description = entry.notes || 'Card spend'
    const searchable = [description, entry.plaidOriginalDescription, entry.plaidName, date, entry.purchaseDate,
      amount, entry.amount.toFixed(2), entry.airlineTicketNumber].filter(Boolean).join(' ').toLowerCase()
    return { entry, date, amount, description, searchable, selectable: canMatch(entry) }
  }).filter(({ searchable }) => terms.every(term => searchable.includes(term)))
    .sort((a, b) => Number(b.selectable) - Number(a.selectable)
      || Math.abs(Date.parse(a.date) - Date.parse(source.date)) - Math.abs(Date.parse(b.date) - Date.parse(source.date))) : []

  return (
    <details className="text-xs" onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium text-alaska-blue">{label}</summary>
      {open && (
        <div className="mt-2 space-y-2 rounded-lg border border-slate-200 p-2.5">
          <input type="search" aria-label={label} placeholder="Search merchant, date, amount, or ticket"
            className="w-full rounded-md border border-slate-200 bg-white px-2.5 py-1.5 text-slate-800"
            value={query} onChange={event => { setQuery(event.target.value); setLimit(pageSize) }} />
          {results.length ? (
            <ul className="divide-y divide-slate-200">
              {results.slice(0, limit).map(({ entry, date, amount, description, selectable }) => (
                <li key={entry.id || entry.statementMatchKey} className="flex items-center justify-between gap-3 py-2">
                  <div className="min-w-0">
                    <p className="break-words font-medium text-slate-800">{description}</p>
                    <p className="text-slate-600">{date} · {amount}</p>
                  </div>
                  {selectable ? (
                    <button type="button" className="shrink-0 font-semibold text-alaska-blue hover:underline"
                      disabled={disabled} onClick={() => onMatch(entry)}>Match</button>
                  ) : <span className="shrink-0 text-slate-600">{Math.round(entry.amount * 100) === Math.round(source.amount * 100) ? 'Unavailable' : 'Different amount'}</span>}
                </li>
              ))}
            </ul>
          ) : <p role="status" className="text-slate-600">No transactions found.</p>}
          {results.length > limit && (
            <button type="button" className="font-medium text-alaska-blue hover:underline"
              onClick={() => setLimit(current => current + pageSize)}>Show more ({results.length - limit})</button>
          )}
        </div>
      )}
    </details>
  )
}

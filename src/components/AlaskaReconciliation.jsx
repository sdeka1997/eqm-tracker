import { useState } from 'react'
import { compareAlaskaActivity, parseAlaskaActivity } from '../utils/alaskaReconciliation'

function PointComparison({ alaska, tracker }) {
  const difference = tracker == null || alaska == null ? null : tracker - alaska
  return (
    <p className="mt-1 text-xs text-slate-500">
      Alaska {alaska == null ? '—' : alaska.toLocaleString()} SP · Tracker {tracker == null ? '—' : tracker.toLocaleString()} SP
      {difference !== null && difference !== 0 && (
        <span className="ml-1 font-medium text-amber-700">· {difference > 0 ? '+' : ''}{difference.toLocaleString()} SP in tracker</span>
      )}
    </p>
  )
}

export default function AlaskaReconciliation({ activities, closingDay }) {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const [statementMatches, setStatementMatches] = useState({})

  async function readFile(event) {
    const file = event.target.files[0]
    if (!file) return
    event.target.value = ''
    setReport(null)
    setError('')
    setStatementMatches({})
    setReading(true)
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('Choose an Alaska CSV smaller than 5 MB.')
      const parsed = parseAlaskaActivity(await file.text())
      setReport(parsed)
    } catch (err) {
      setError(err.message || 'The CSV could not be read.')
    } finally {
      setReading(false)
    }
  }

  const comparison = report ? compareAlaskaActivity(report, activities, { closingDay, statementMatches }) : null

  return (
    <div className="space-y-4">
      <label className="block space-y-2 text-sm text-slate-700">
        <span className="block">Upload your Alaska Points Activity CSV</span>
        <input type="file" accept=".csv,text/csv" onChange={readFile} disabled={reading}
          className="block w-full text-xs file:mr-3 file:rounded-full file:border-0 file:bg-slate-100 file:px-3 file:py-2 file:font-semibold file:text-slate-700" />
      </label>
      <p className="text-xs text-slate-500">The file is read in this browser. The comparison uses the dates present in your export.</p>
      {reading && <p role="status" className="text-sm text-slate-500">Reading activity…</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {comparison && (
        <div className="space-y-4">
          <div className="rounded-xl bg-slate-50 p-3">
            <div className="text-sm font-semibold text-slate-800">{report.start} to {report.end}</div>
            <p className="mt-1 text-xs text-slate-500">
              {comparison.totals.alaska.toLocaleString()} Alaska SP in this file
            </p>
            {comparison.totals.compared > 0 && (
              <p className="mt-1 text-xs text-slate-700">
                {comparison.totals.compared} compared · Tracker difference {comparison.totals.difference > 0 ? '+' : ''}{comparison.totals.difference.toLocaleString()} SP
              </p>
            )}
            {comparison.totals.unresolved > 0 && (
              <p className="mt-1 text-xs text-amber-800">
                {comparison.totals.unresolved} Alaska entries still unresolved · {comparison.totals.unresolvedPoints.toLocaleString()} SP
              </p>
            )}
          </div>
          {comparison.rows.length === 0 && <p className="text-sm text-slate-600">No activity in this export could be compared.</p>}
          {comparison.rows.length > 0 && (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100">
              {comparison.rows.map(row => {
                const statements = comparison.statements.filter(item => item.close <= row.date)
                return (
                  <li key={row.id} className="p-3">
                    <div className="flex items-baseline justify-between gap-3">
                      <span className="min-w-0 break-words text-sm font-medium text-slate-800">{row.label}</span>
                      <span className={`shrink-0 text-xs font-semibold ${row.result === 'Match' ? 'text-emerald-700' : 'text-amber-700'}`}>{row.result}</span>
                    </div>
                    <p className="text-xs text-slate-500">{row.date} · {row.status}</p>
                    <PointComparison alaska={row.points} tracker={row.trackerPoints} />
                    {row.kind === 'card' && (
                      <label className="mt-2 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                        Tracker statement
                        <select
                          className="rounded-lg border border-slate-200 px-2 py-1"
                          value={row.statementClose}
                          onChange={e => setStatementMatches(matches => ({ ...matches, [row.id]: e.target.value }))}
                        >
                          <option value="">Select a statement</option>
                          {statements.map(item => (
                            <option key={item.close} value={item.close} disabled={Object.entries(statementMatches).some(([id, close]) => id !== String(row.id) && close === item.close)}>
                              {item.close} · {item.points.toLocaleString()} SP
                            </option>
                          ))}
                        </select>
                        {statements.length === 0 && <span>No eligible closed tracker statements.</span>}
                      </label>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
          {comparison.trackerOnly.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-slate-800">Tracker flights without an exact match</h3>
              <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-100">
                {comparison.trackerOnly.map(flight => (
                  <li key={flight.id} className="p-3">
                    <p className="text-sm text-slate-800">{flight.flightNumber} · {flight.origin} → {flight.destination}</p>
                    <p className="text-xs text-slate-500">{flight.date}</p>
                    <PointComparison tracker={flight.statusPoints} />
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

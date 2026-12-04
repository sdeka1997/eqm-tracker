import { useState } from 'react'
import { compareAlaskaActivity, parseAlaskaActivity } from '../utils/alaskaReconciliation'
import { summarizeCardCycle } from '../utils/calculations'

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

function SpendEstimate({ label, estimate, alaska }) {
  const delta = estimate ? estimate.points - alaska : null
  return (
    <div>
      <dt className="font-medium text-slate-700">{label}</dt>
      <dd className="text-slate-600">
        {estimate ? <>{estimate.points.toLocaleString()} SP · {delta === 0
          ? 'Matches Alaska'
          : `${Math.abs(delta).toLocaleString()} SP ${delta > 0 ? 'more' : 'fewer'} than Alaska`}</> : 'No tracker charges for this period'}
      </dd>
    </div>
  )
}

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

function SpendExperiment({ label, estimate, alaska }) {
  const [excluded, setExcluded] = useState(() => new Set())
  const included = estimate.charges.filter(charge => !excluded.has(charge.id))
  const { spend, points } = summarizeCardCycle(included, estimate.close)
  const delta = points - alaska

  function toggleCharge(id) {
    setExcluded(previous => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return (
    <fieldset className="min-w-0 rounded-lg border border-slate-200 px-3 pb-2">
      <legend className="px-1 text-xs font-semibold text-slate-800">{label}</legend>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs">
        <p aria-live="polite" className="text-slate-700">
          {currency.format(spend)} · {points.toLocaleString()} SP · {delta === 0
            ? 'Matches Alaska'
            : `${Math.abs(delta).toLocaleString()} SP ${delta > 0 ? 'more' : 'fewer'} than Alaska`}
        </p>
        {included.length !== estimate.charges.length && (
          <button type="button" onClick={() => setExcluded(new Set())} className="font-medium text-alaska-blue hover:underline">Reset</button>
        )}
      </div>
      <ul className="divide-y divide-slate-100">
        {estimate.charges.map(charge => (
          <li key={charge.id}>
            <label className="flex cursor-pointer items-center gap-2 py-2 text-xs text-slate-700">
              <input type="checkbox" checked={!excluded.has(charge.id)} onChange={() => toggleCharge(charge.id)} className="h-4 w-4 shrink-0 accent-alaska-blue" />
              <span className="min-w-0 flex-1 break-words">
                {charge.notes || 'Card transaction'}
                <span className="block text-slate-500">{charge.date}</span>
              </span>
              <span className="shrink-0 tabular-nums">{currency.format(charge.amount || 0)}</span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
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

  const cardRows = comparison?.rows.filter(row => row.kind === 'card') || []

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
            <h3 className="mb-1 font-semibold text-slate-800">Reconciliation findings</h3>
            <div className="text-sm font-semibold text-slate-800">{report.start} to {report.end}</div>
            <p className="mt-1 text-xs text-slate-500">
              {comparison.totals.alaska.toLocaleString()} Alaska SP in this file
            </p>
            {comparison.totals.compared > 0 && (
              <p className="mt-1 text-xs text-slate-700">
                {comparison.totals.compared} compared · {comparison.rows.filter(row => row.result === 'Points differ').length} with different points.
                {' '}{comparison.totals.difference === 0
                  ? 'No net point difference across matches.'
                  : `Tracker has ${Math.abs(comparison.totals.difference).toLocaleString()} SP ${comparison.totals.difference > 0 ? 'more' : 'fewer'} across matches.`}
              </p>
            )}
            {comparison.totals.compared === 0 && (
              <p className="mt-1 text-xs text-slate-700">No confirmed matches in this export.</p>
            )}
            {comparison.trackerOnly.length > 0 && (
              <p className="mt-1 text-xs text-slate-700">{comparison.trackerOnly.length} tracker flights without an exact CSV match.</p>
            )}
            {comparison.totals.unresolved > 0 && (
              <p className="mt-1 text-xs text-amber-800">
                {comparison.totals.unresolved} Alaska entries still unresolved · {comparison.totals.unresolvedPoints.toLocaleString()} SP
              </p>
            )}
          </div>
          {cardRows.length > 0 && (
            <section aria-label="Card spend comparison">
              <h3 className="text-sm font-semibold text-slate-800">Card spend comparison</h3>
              <p className="mt-1 text-xs text-slate-500">A month-end Alaska credit is compared with two tracker estimates for the same month. These estimates are separate from confirmed matches.</p>
              <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-100">
                {cardRows.map(row => (
                  <li key={row.id} className="p-3">
                    {row.spendComparison?.statement || row.spendComparison?.calendar ? (
                      <>
                        <details className="mt-2">
                          <summary className="cursor-pointer text-sm font-medium text-slate-800">
                            {row.date} · {row.points.toLocaleString()} Alaska SP
                          </summary>
                          <p className="mt-3 text-xs text-slate-500">Uncheck transactions to test their impact. Each period is adjusted independently for this report.</p>
                          <div className="mt-2 grid items-start gap-2 sm:grid-cols-2">
                            {row.spendComparison.statement && <SpendExperiment key={row.spendComparison.statement.close} label="Statement cycle transactions" estimate={row.spendComparison.statement} alaska={row.points} />}
                            {row.spendComparison.calendar && <SpendExperiment label="Calendar month transactions" estimate={row.spendComparison.calendar} alaska={row.points} />}
                          </div>
                        </details>
                        <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2">
                          <SpendEstimate label={`Statement cycle${row.spendComparison.statement ? ` · closes ${row.spendComparison.statement.close}` : ''}`} estimate={row.spendComparison.statement} alaska={row.points} />
                          <SpendEstimate label="Calendar month" estimate={row.spendComparison.calendar} alaska={row.points} />
                        </dl>
                      </>
                    ) : (
                      <>
                        <h4 className="text-sm font-medium text-slate-800">{row.date} · {row.points.toLocaleString()} Alaska SP</h4>
                        <p className="mt-1 text-xs text-slate-500">No automatic comparison for this credit.</p>
                      </>
                    )}
                    {row.trackerPoints !== null && <PointComparison alaska={row.points} tracker={row.trackerPoints} />}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {comparison.rows.length === 0 && <p className="text-sm text-slate-600">No activity in this export could be compared.</p>}
          {comparison.rows.some(row => row.kind !== 'card') && (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100">
              {comparison.rows.filter(row => row.kind !== 'card').map(row => (
                <li key={row.id} className="p-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 break-words text-sm font-medium text-slate-800">{row.label}</span>
                    <span className={`shrink-0 text-xs font-semibold ${row.result === 'Match' ? 'text-emerald-700' : 'text-amber-700'}`}>{row.result}</span>
                  </div>
                  <p className="text-xs text-slate-500">{row.date} · {row.status}</p>
                  <PointComparison alaska={row.points} tracker={row.trackerPoints} />
                </li>
              ))}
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
          {cardRows.length > 0 && (
            <details className="rounded-xl border border-slate-200 p-3">
              <summary className="cursor-pointer text-sm font-semibold text-slate-800">Review card credits (optional)</summary>
              <p className="mt-2 text-xs text-slate-600">Alaska lists credit dates. Select a tracker statement if you know which period a credit covers.</p>
              <ul className="mt-2 divide-y divide-slate-100">
                {cardRows.map(row => {
                  const statements = comparison.statements.filter(item => item.close <= row.date)
                  return (
                    <li key={row.id} className="py-2">
                      <label className="flex flex-wrap items-center gap-2 text-xs text-slate-700">
                        {row.date} · {row.points.toLocaleString()} Alaska SP
                        <select
                          className="rounded-lg border border-slate-200 px-2 py-1"
                          value={row.statementClose}
                          onChange={e => setStatementMatches(matches => ({ ...matches, [row.id]: e.target.value }))}
                          disabled={statements.length === 0}
                        >
                          <option value="">{statements.length ? 'Select tracker statement' : 'No eligible statements'}</option>
                          {statements.map(item => (
                            <option key={item.close} value={item.close} disabled={Object.entries(statementMatches).some(([id, close]) => id !== String(row.id) && close === item.close)}>
                              {item.close} · {item.points.toLocaleString()} SP
                            </option>
                          ))}
                        </select>
                      </label>
                    </li>
                  )
                })}
              </ul>
            </details>
          )}
        </div>
      )}
    </div>
  )
}

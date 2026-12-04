import { useState } from 'react'
import { calculateSpendRules, compareAlaskaActivity, getAdjustedCarry, getSpendAssignments, parseAlaskaActivity, scoreSpendRules, spendRules, toggleSpendAssignment } from '../utils/alaskaReconciliation'
import { getStatementClose, summarizeCardCycle } from '../utils/calculations'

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

function SpendEstimate({ label, points, alaska }) {
  const delta = points - alaska
  return (
    <dl className="mt-2 text-xs">
      <dt className="font-medium text-slate-700">{label}</dt>
      <dd className="text-slate-600">
        {points.toLocaleString()} SP · {delta === 0
          ? 'Matches Alaska'
          : `${Math.abs(delta).toLocaleString()} SP ${delta > 0 ? 'more' : 'fewer'} than Alaska`}
      </dd>
    </dl>
  )
}

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

function SpendExperiment({ label, estimateLabel, estimate, date, alaska, rule, owners, carryIn, onToggle }) {
  const inPeriod = new Set(estimate.charges.map(charge => charge.id))
  const transactions = [...estimate.charges, ...estimate.nearby].sort((a, b) => b.date.localeCompare(a.date))
  const isSelected = charge => owners.get(charge.id) === estimate.close
  const included = transactions.filter(isSelected)
  const { spend } = summarizeCardCycle(included, estimate.close)
  const rulePoints = calculateSpendRules(included, carryIn).points
  const points = rulePoints[rule]
  const delta = points - alaska

  return (
    <>
      <details>
        <summary className="cursor-pointer text-sm font-medium text-slate-800">
          {date} · {alaska.toLocaleString()} Alaska SP
        </summary>
        <p className="my-2 text-xs text-slate-500">To move a transaction, uncheck it in its current period first.</p>
        <fieldset className="min-w-0 rounded-lg border border-slate-200 px-3 pb-2">
          <legend className="px-1 text-xs font-semibold text-slate-800">{label}</legend>
          <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs">
            <p aria-live="polite" className="text-slate-700">
              {included.length} of {transactions.length} included · {currency.format(spend)} · {points.toLocaleString()} SP · {delta === 0
                ? 'Matches Alaska'
                : `${Math.abs(delta).toLocaleString()} SP ${delta > 0 ? 'more' : 'fewer'} than Alaska`}
            </p>
          </div>
          <details className="mb-2 text-xs text-slate-600">
            <summary className="cursor-pointer py-1 font-medium">Rounding estimates for selected transactions</summary>
            <dl className="space-y-1 py-1">
              {spendRules.map(rule => (
                <div key={rule.id} className="flex justify-between gap-2">
                  <dt>{rule.label}</dt>
                  <dd className="shrink-0 tabular-nums">{rulePoints[rule.id].toLocaleString()} SP{rulePoints[rule.id] === alaska ? ' · Exact' : ''}</dd>
                </div>
              ))}
            </dl>
          </details>
          <ul className="divide-y divide-slate-100">
            {transactions.map(charge => {
              const isIncluded = isSelected(charge)
              const owner = owners.get(charge.id)
              const assignedElsewhere = owner != null && !isIncluded
              const amount = charge.amount || 0
              const toggledSpend = isIncluded ? spend - amount : spend + amount
              const toggledPoints = calculateSpendRules([{ amount: toggledSpend }], carryIn).points[rule]
              const impact = rule === 'transactionNearest' || rule === 'transactionDown'
                ? calculateSpendRules([charge]).points[rule]
                : (toggledPoints - points) * (isIncluded ? -1 : 1)

              return (
                <li key={charge.id}>
                  <label className="flex cursor-pointer items-center gap-2 py-2 text-xs text-slate-700">
                    <input type="checkbox" checked={isIncluded} disabled={assignedElsewhere} onChange={() => onToggle(charge.id, estimate.close)} className="h-4 w-4 shrink-0 accent-alaska-blue" />
                    <span className="min-w-0 flex-1 break-words">
                      {charge.notes || 'Card transaction'}
                      <span className="block text-slate-500">{charge.date}{!inPeriod.has(charge.id) && ' · Outside period'}
                      {assignedElsewhere && ` · Counted in period ending ${owner}`}
                      {owner == null && <span className="font-medium text-amber-700"> · Unassigned</span>}
                    </span>
                    </span>
                    <span className="shrink-0 whitespace-nowrap text-right tabular-nums">
                      <span className="block font-medium">{currency.format(amount)}</span>
                      <span className="block text-slate-500">{impact > 0 ? '+' : ''}{impact.toLocaleString()} SP</span>
                    </span>
                  </label>
                </li>
              )
            })}
          </ul>
        </fieldset>
      </details>
      <SpendEstimate label={estimateLabel} points={points} alaska={alaska} />
    </>
  )
}

const spendPeriods = [
  { id: 'statement', label: 'Statement cycle' },
  { id: 'calendar', label: 'Calendar month' },
]

export default function AlaskaReconciliation({ activities, closingDay, year }) {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [reading, setReading] = useState(false)
  const [spendPeriod, setSpendPeriod] = useState('statement')
  const [spendRule, setSpendRule] = useState('periodNearest')
  const [assignmentOverrides, setAssignmentOverrides] = useState({})

  async function readFile(event) {
    const file = event.target.files[0]
    if (!file) return
    event.target.value = ''
    setReport(null)
    setAssignmentOverrides({})
    setError('')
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

  const yearStart = `${year}-01-01`
  const yearEnd = `${year}-12-31`
  const scopedReport = report && report.start <= yearEnd && report.end >= yearStart ? {
    start: report.start < yearStart ? yearStart : report.start,
    end: report.end > yearEnd ? yearEnd : report.end,
    rows: report.rows.filter(row => row.date.startsWith(`${year}-`)),
  } : null
  const comparison = scopedReport ? compareAlaskaActivity(scopedReport, activities, { closingDay }) : null
  const cardRows = comparison?.rows.filter(row => row.kind === 'card') || []
  const score = scoreSpendRules(cardRows)
  const assignments = Object.fromEntries(spendPeriods.map(({ id }) => {
    const { owners: defaults, transactions } = getSpendAssignments(cardRows, id)
    const overrides = assignmentOverrides[id] ?? new Map()
    const owners = new Map([...defaults, ...overrides])
    const carryAdjustments = new Map()
    for (const [transactionId, destination] of overrides) {
      const charge = transactions.get(transactionId)
      if (!charge) continue
      const original = getStatementClose(charge.date, id === 'statement' ? closingDay : null)
      const cents = Math.round((charge.amount || 0) * 100)
      carryAdjustments.set(original, (carryAdjustments.get(original) || 0) - cents)
      if (destination) {
        carryAdjustments.set(destination, (carryAdjustments.get(destination) || 0) + cents)
      }
    }
    return { [id]: { defaults, owners, transactions, carryAdjustments } }
  }))
  const activeAssignments = assignments[spendPeriod]
  const unassigned = [...activeAssignments.transactions.values()].filter(charge =>
    activeAssignments.owners.get(charge.id) == null)

  function toggleAssignment(period, transactionId, close) {
    setAssignmentOverrides(previous => ({
      ...previous,
      [period]: toggleSpendAssignment(previous[period] ?? new Map(), assignments[period].defaults, transactionId, close),
    }))
  }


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
      {report && !scopedReport && <p className="text-sm text-slate-600">This file has no activity in {year}. Change the dashboard year to compare a different year.</p>}
      {comparison && (
        <div className="space-y-4">
          <div className="rounded-xl bg-slate-50 p-3">
            <h3 className="mb-1 font-semibold text-slate-800">Reconciliation findings</h3>
            <div className="text-sm font-semibold text-slate-800">{scopedReport.start} to {scopedReport.end}</div>
            <p className="mt-1 text-xs text-slate-500">
              {comparison.totals.alaska.toLocaleString()} Alaska SP in this file for {year}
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
              <p className="mt-1 text-xs text-slate-700">No confirmed flight or anniversary-bonus matches.</p>
            )}
            {comparison.trackerOnly.length > 0 && (
              <p className="mt-1 text-xs text-slate-700">{comparison.trackerOnly.length} tracker flights without an exact CSV match.</p>
            )}
            {comparison.totals.unresolved > 0 && (
              <p className="mt-1 text-xs text-amber-800">
                {comparison.totals.unresolved} other Alaska entries unresolved · {comparison.totals.unresolvedPoints.toLocaleString()} SP
              </p>
            )}
          </div>
          {cardRows.length > 0 && (
            <section aria-label="Card spend comparison">
              <h3 className="text-sm font-semibold text-slate-800">Card spend comparison</h3>
              {score.count > 0 && (
                <div className="mt-2 rounded-lg border border-slate-200 p-3">
                  <h4 className="text-sm font-semibold text-slate-800">Which rule fits Alaska?</h4>
                  <p className="mt-1 text-xs text-slate-500">Exact matches out of {score.count} months with positive Alaska credits and tracker charges in both periods. Scores use the original transactions. Carry starts at zero in January.</p>
                  <table className="mt-2 w-full text-left text-xs text-slate-700">
                    <thead><tr><th scope="col" className="py-1">Rule</th><th scope="col">Statement</th><th scope="col">Calendar</th></tr></thead>
                    <tbody className="divide-y divide-slate-100">
                      {score.rules.map(rule => (
                        <tr key={rule.id}>
                          <th scope="row" className="py-1 font-medium">{rule.label}</th>
                          <td>{rule.scores.statement.matches} / {score.count} <span className="block text-slate-500">{rule.scores.statement.error.toLocaleString()} SP off</span></td>
                          <td>{rule.scores.calendar.matches} / {score.count} <span className="block text-slate-500">{rule.scores.calendar.error.toLocaleString()} SP off</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div role="group" aria-label="Card spend period" className="mt-2 grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1">
                {spendPeriods.map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={spendPeriod === id}
                    onClick={() => setSpendPeriod(id)}
                    className={`rounded-md px-2 py-2 text-xs font-semibold focus-visible:ring-2 focus-visible:ring-alaska-blue ${spendPeriod === id ? 'bg-white text-alaska-navy shadow-sm' : 'text-slate-600 hover:bg-slate-200'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <label className="mt-2 flex flex-wrap items-center gap-2 text-xs font-medium text-slate-700">
                Rounding rule
                <select
                  value={spendRule}
                  onChange={event => setSpendRule(event.target.value)}
                  className="rounded-md border border-slate-200 bg-white px-2 py-1.5 focus-visible:ring-2 focus-visible:ring-alaska-blue"
                >
                  {spendRules.map(rule => <option key={rule.id} value={rule.id}>{rule.label}</option>)}
                </select>
              </label>
              <div className="mt-3 flex flex-wrap items-start justify-between gap-2 text-xs">
                <details>
                  <summary className="cursor-pointer font-medium text-slate-700">{unassigned.length} unassigned transactions</summary>
                  {unassigned.length ? (
                    <ul className="mt-1 space-y-1">
                      {unassigned.map(charge => (
                        <li key={charge.id} className="break-words text-slate-600">{charge.date} · {charge.notes || 'Card transaction'} · {currency.format(charge.amount || 0)}</li>
                      ))}
                    </ul>
                  ) : <p className="mt-1 text-slate-600">All transactions shown in this view are assigned.</p>}
                </details>
                {assignmentOverrides[spendPeriod]?.size > 0 && (
                  <button type="button" onClick={() => setAssignmentOverrides(previous => ({ ...previous, [spendPeriod]: new Map() }))} className="font-medium text-alaska-blue hover:underline">
                    Reset this view
                  </button>
                )}
              </div>
              <p className="mt-2 text-xs text-slate-500">Open a month to see which transactions could explain the gap.</p>
              <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-100">
                {cardRows.map(row => (
                  <li key={row.id} className="p-3">
                    {row.spendComparison?.statement || row.spendComparison?.calendar ? (
                      spendPeriods.map(({ id, label }) => {
                        const estimate = row.spendComparison[id]
                        return (
                          <div key={id} hidden={spendPeriod !== id}>
                            {estimate ? (
                              <SpendExperiment
                                key={estimate.close}
                                label={`${label} transactions`}
                                estimateLabel={id === 'statement' ? `Closes ${estimate.close}` : 'Tracker estimate'}
                                estimate={estimate}
                                date={row.date}
                                alaska={row.points}
                                rule={spendRule}
                                owners={assignments[id].owners}
                                carryIn={getAdjustedCarry(estimate, assignments[id].carryAdjustments)}
                                onToggle={(transactionId, close) => toggleAssignment(id, transactionId, close)}
                              />
                            ) : (
                              <>
                                <h4 className="text-sm font-medium text-slate-800">{row.date} · {row.points.toLocaleString()} Alaska SP</h4>
                                <p className="mt-1 text-xs text-slate-500">No tracker charges for this period.</p>
                              </>
                            )}
                          </div>
                        )
                      })
                    ) : (
                      <>
                        <h4 className="text-sm font-medium text-slate-800">{row.date} · {row.points.toLocaleString()} Alaska SP</h4>
                        <p className="mt-1 text-xs text-slate-500">No automatic comparison for this credit.</p>
                      </>
                    )}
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
        </div>
      )}
    </div>
  )
}

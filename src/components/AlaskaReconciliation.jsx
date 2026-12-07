import ImportInstructions from './ImportInstructions'
import FileUpload from './FileUpload'
import ReviewCardSpend from './ReviewCardSpend'
import { useState } from 'react'
import { compareAlaskaActivity, compareStatusTotals, parseAlaskaActivity } from '../utils/alaskaReconciliation'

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

const pointGroups = { flights: 'Flights', card: 'Card spend', bonus: 'Card bonuses', misc: 'Miscellaneous' }

function PlaidEstimate({ estimate }) {
  return (
    <div className="flex justify-between gap-3 text-slate-600">
      <dt>Includes Plaid spend after {estimate.statementCutoff || 'each card’s last saved statement'}</dt>
      <dd className="shrink-0 tabular-nums">{estimate.points.toLocaleString()} SP</dd>
    </div>
  )
}

function StatusTotals({ report, comparison }) {
  const { end, cardEnd, groups, totals, plaidCompared, plaidLater } = comparison
  const visibleGroups = groups.filter(row => row.group !== 'bonus' || row.alaska !== 0 || row.current !== 0)
  const later = visibleGroups.filter(({ after }) => after !== 0)
  return (
    <section className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm" aria-label="Compare status point totals">
      <h3 className="font-semibold text-slate-800">Status point totals</h3>
      <p className="text-xs text-slate-600">CSV activity {report.start} to {end}. Card spend is compared through the latest monthly credit.</p>
      <table className="w-full text-right text-xs tabular-nums">
        <thead className="text-slate-600">
          <tr><th scope="col" className="text-left">Category</th><th scope="col">Alaska</th><th scope="col">Tracker</th><th scope="col">Gap</th></tr>
        </thead>
        <tbody>
          {[...visibleGroups, totals].map(row => {
            const missingCardCredit = row.group === 'card' && !cardEnd
            return (
              <tr key={row.group || 'total'} className={`border-t border-slate-200 ${row.group ? '' : 'font-semibold'}`}>
                <th scope="row" className="py-1.5 text-left font-medium">
                  {row.group ? pointGroups[row.group] : 'Total compared'}
                  {row.group === 'card' && (
                    <span className="block font-normal text-slate-600">{cardEnd ? `Through ${cardEnd}` : 'No monthly credit in CSV'}</span>
                  )}
                </th>
                <td className="pl-2">{missingCardCredit ? '—' : row.alaska.toLocaleString()}</td>
                <td className="pl-2">{missingCardCredit ? '—' : row.tracker.toLocaleString()}</td>
                <td className="pl-2">{missingCardCredit ? '—' : `${row.difference > 0 ? '+' : ''}${row.difference.toLocaleString()}`}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {plaidCompared && plaidCompared.points !== 0 && (
        <dl className="text-xs"><PlaidEstimate estimate={plaidCompared} /></dl>
      )}
      {(later.length > 0 || plaidLater.points !== 0) && (
        <div className="space-y-1 rounded-lg bg-slate-50 p-2.5 text-xs text-slate-700">
          <p className="font-medium text-slate-800">Tracker estimates beyond the comparison</p>
          <dl className="space-y-1">
            {later.map(({ group, after }) => (
              <div key={group} className="flex justify-between gap-3">
                <dt>{pointGroups[group]}{group === 'card' && !cardEnd ? '' : ` after ${group === 'card' ? cardEnd : end}`}</dt>
                <dd className="shrink-0 tabular-nums">{after.toLocaleString()} SP</dd>
              </div>
            ))}
            {plaidLater.points !== 0 && <div className="border-t border-slate-200 pt-1"><PlaidEstimate estimate={plaidLater} /></div>}
          </dl>
        </div>
      )}
      {totals.before !== 0 && (
        <p className="text-xs text-slate-600">Tracker before the CSV period · {totals.before.toLocaleString()} SP</p>
      )}
      <p className="text-xs font-medium text-slate-800">Dashboard estimate · {totals.current.toLocaleString()} SP</p>
    </section>
  )
}

function OtherFlightPicker({ row, flights, value, disabled, onChange }) {
  const [date, setDate] = useState(row.date)
  const options = flights.filter(flight => flight.date === date)
  return (
    <details className="mt-2 text-xs text-slate-600">
      <summary className="cursor-pointer font-medium text-alaska-blue">Choose another flight</summary>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="space-y-1">
          <span className="block">Tracker flight date</span>
          <input type="date" value={date} disabled={disabled}
            onChange={event => setDate(event.target.value)} className="block rounded-lg border border-slate-200 px-2 py-1" />
        </label>
        <label className="min-w-0 flex-1 space-y-1">
          <span className="block">Tracker flight</span>
          <select value={options.some(flight => flight.id === value) ? value : ''} disabled={disabled}
            onChange={event => onChange(event.target.value)} className="block w-full rounded-lg border border-slate-200 px-2 py-1">
            <option value="">{options.length ? 'Select a flight' : 'No available flights on this date'}</option>
            {options.map(flight => (
              <option key={flight.id} value={flight.id}>
                {flight.flightNumber || 'Flight'} · {flight.origin} → {flight.destination} · {(flight.statusPoints ?? 0).toLocaleString()} SP
              </option>
            ))}
          </select>
        </label>
        {value && <button type="button" disabled={disabled} onClick={() => onChange('')} className="pb-1 text-alaska-blue hover:underline">Clear choice</button>}
      </div>
    </details>
  )
}

export default function AlaskaReconciliation({ activities, statementPeriods, year, demo, backup, onApply, onRestore, onCorrectDate, onImportStatements }) {
  const [report, setReport] = useState(null)
  const [error, setError] = useState('')
  const [reading, setReading] = useState(null)
  const [selected, setSelected] = useState({})
  const [manualChoices, setManualChoices] = useState({})
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [restoreId, setRestoreId] = useState(null)
  async function readFile([file]) {
    setReport(null)
    setSelected({})
    setManualChoices({})
    setNotice('')
    setError('')
    setReading(report ? 'replacement' : 'initial')
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('Choose an Alaska CSV smaller than 5 MB.')
      const parsed = parseAlaskaActivity(await file.text())
      setReport({ ...parsed, fileName: file.name })
    } catch (err) {
      setError(err.message || 'The CSV could not be read.')
    } finally {
      setReading(null)
    }
  }

  const yearStart = `${year}-01-01`
  const yearEnd = `${year}-12-31`
  const scopedReport = report && report.start <= yearEnd && report.end >= yearStart ? {
    start: report.start < yearStart ? yearStart : report.start,
    end: report.end > yearEnd ? yearEnd : report.end,
    rows: report.rows.filter(row => row.date.startsWith(`${year}-`)),
  } : null
  const comparison = scopedReport ? compareAlaskaActivity(scopedReport, activities) : null
  const statusTotals = scopedReport ? compareStatusTotals(scopedReport, activities, year, undefined, statementPeriods) : null

  const available = comparison?.manualFlightOptions || []
  const actionRows = (comparison?.rows || []).filter(row => row.change || row.canChooseFlight && available.length)
    .map(row => {
      const chosen = row.canChooseFlight ? available.find(flight => flight.id === manualChoices[row.id]) : undefined
      const change = chosen ? { activity: chosen, data: { statusPoints: row.points, alaskaFlightKey: row.key } } : row.change
      return { ...row, chosen, change }
    })
  const selectedRows = actionRows.filter(row => row.change && selected[row.id])
  const selectedFlightIds = selectedRows.flatMap(row => row.change.activity ? [row.change.activity.id] : [])
  const duplicateSelection = new Set(selectedFlightIds).size !== selectedFlightIds.length
  const difference = selectedRows.reduce((total, row) => total + row.points - (row.change.activity?.statusPoints ?? 0), 0)

  async function save(restore = false) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      if (restore) await onRestore(restoreId)
      else await onApply(selectedRows.map(row => row.change), backup?.id ?? null)
      setSelected({})
      setManualChoices({})
      setRestoreId(null)
      setNotice(restore ? 'Last Alaska CSV changes restored.' : demo ? 'Selected changes applied to the demo.' : 'Selected changes saved with a backup.')
    } catch (error) {
      setError(error.message)
    } finally {
      setSaving(false)
    }
  }

  const compactUpload = Boolean(report) || reading === 'replacement'
  return (
    <div className="space-y-4" data-wide-review={comparison || reading === 'replacement' ? '' : undefined}>
      {!compactUpload && (
        <ImportInstructions title="What this does">
          <p>Compare the tracker’s estimates with the status points Alaska credited.</p>
          <ol className="list-decimal space-y-1 pl-4">
            <li>Open <a href="https://www.alaskaair.com/atmosrewards/account/activity" target="_blank" rel="noreferrer"
              className="font-medium text-alaska-blue hover:underline">Alaska Points Activity</a> and choose a date range.</li>
            <li>Select <strong>Export to Excel</strong>, then upload the downloaded CSV here.</li>
          </ol>
        </ImportInstructions>
      )}
      <div className={compactUpload ? 'flex items-center gap-2' : undefined}>
        {compactUpload && <span className="min-w-0 flex-1 truncate text-xs text-slate-600" title={report?.fileName}>{report?.fileName}</span>}
        <FileUpload
          label={compactUpload ? 'Change CSV' : 'Choose Alaska CSV'}
          dropLabel="Drop CSV here or click to browse"
          description="Alaska Points Activity CSV"
          busyLabel="Reading activity…"
          reading={Boolean(reading)}
          disabled={saving}
          compact={compactUpload}
          accept=".csv,text/csv"
          onFiles={readFile}
        />
      </div>
      {notice && <p role="status" className="text-sm text-emerald-700">{notice}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {report && !scopedReport && <p className="text-sm text-slate-600">This file has no activity in {year}. Change the dashboard year to compare a different year.</p>}
      {comparison && (
        <div className="space-y-4">
          {statusTotals && <StatusTotals report={scopedReport} comparison={statusTotals} />}
          <div className="rounded-xl bg-slate-50 p-3">
            <h3 className="mb-1 font-semibold text-slate-800">Reconciliation findings</h3>
            {comparison.totals.compared > 0 && (
              <p className="mt-1 text-xs text-slate-700">
                {comparison.totals.compared} compared · {comparison.rows.filter(row => row.result === 'Points differ').length} with different points.
                {' '}{comparison.totals.difference === 0
                  ? 'No net point difference across matches.'
                  : `Tracker has ${Math.abs(comparison.totals.difference).toLocaleString()} SP ${comparison.totals.difference > 0 ? 'more' : 'fewer'} across matches.`}
              </p>
            )}
            {comparison.totals.compared === 0 && (
              <p className="mt-1 text-xs text-slate-700">No comparable credits in this export.</p>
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
          {onApply && actionRows.length > 0 && (
            <section className="rounded-xl border border-slate-200 p-3 text-sm">
              <h3 className="font-semibold text-slate-800">Apply Alaska credits</h3>
              <p className="mt-1 text-slate-600">Select the flight corrections and missing partner credits you recognize.{' '}
                {demo ? 'Demo changes reset when you reload. The tracker flights shown here are sample data.' : 'Each update saves a backup and replaces the previous Alaska CSV backup.'}</p>
              <ul className="mt-2 divide-y divide-slate-100">
                {actionRows.map(row => (
                  <li key={row.id} className="py-2">
                    <label className="flex items-start gap-2">
                      <input type="checkbox" className="mt-1" checked={!!selected[row.id]} disabled={saving || !row.change}
                        onChange={event => setSelected(current => ({ ...current, [row.id]: event.target.checked }))} />
                      <span>
                        <span className="block font-medium">{row.date} · {row.label}</span>
                        <span className="text-xs text-slate-600">{row.chosen
                          ? `Selected: ${row.chosen.date} · ${row.chosen.flightNumber || 'Flight'} · ${row.chosen.origin} → ${row.chosen.destination} · ${(row.chosen.statusPoints ?? 0).toLocaleString()} → ${row.points.toLocaleString()} SP`
                          : row.suggestedFlight
                          ? `Suggested: ${row.suggestedFlight.flightNumber} · Same date and route · ${(row.suggestedFlight.statusPoints ?? 0).toLocaleString()} → ${row.points.toLocaleString()} SP`
                          : row.kind === 'flight'
                          ? row.change ? `Flight SP: ${row.trackerPoints.toLocaleString()} → ${row.points.toLocaleString()}` : `${row.points.toLocaleString()} Alaska SP · Choose a tracker flight`
                          : `Add ${row.points.toLocaleString()} miscellaneous SP`}</span>
                      </span>
                    </label>
                    {row.canChooseFlight && available.length > 0 && (
                      <OtherFlightPicker row={row} value={row.chosen?.id} disabled={saving}
                        flights={available.filter(flight => flight.id === row.chosen?.id ||
                          !selectedRows.some(other => other.id !== row.id && other.change.activity?.id === flight.id))}
                        onChange={id => {
                          setManualChoices(current => ({ ...current, [row.id]: id }))
                          setSelected(current => ({ ...current, [row.id]: !!id }))
                        }} />
                    )}
                  </li>
                ))}
              </ul>
              {duplicateSelection && <p role="alert" className="mb-2 text-xs text-red-700">Choose each tracker flight only once.</p>}
              <button type="button" disabled={saving || duplicateSelection || !selectedRows.length || backup === undefined} onClick={() => save()}
                className="rounded-xl bg-alaska-blue px-4 py-2 text-white disabled:opacity-40">
                {saving ? 'Saving…' : `Apply ${selectedRows.length} changes · ${difference >= 0 ? '+' : ''}${difference.toLocaleString()} SP`}
              </button>
            </section>
          )}
          {comparison.cardRows.length > 0 && (
            <section aria-label="Card spend comparison">
              <h3 className="text-sm font-semibold text-slate-800">Card spend comparison</h3>
              <p className="mt-1 text-xs text-slate-500">Uses the tracker’s saved posting dates. Unused spend and refunds carry into the next month.</p>
              <ul className="mt-2 divide-y divide-slate-100 rounded-xl border border-slate-100">
                {comparison.cardRows.map(row => (
                  <li key={row.id} className="p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span className="text-sm font-medium text-slate-800">{row.date}</span>
                      <span className={`text-xs font-semibold ${row.result === 'Match' ? 'text-emerald-700'
                        : ['N/A', 'No Alaska credit in CSV'].includes(row.result) ? 'text-slate-600' : 'text-amber-700'}`}>
                        {row.result === 'No Alaska credit in CSV' && statusTotals?.cardEnd && row.date > statusTotals.cardEnd
                          ? 'Pending' : row.result}
                      </span>
                    </div>
                    <PointComparison alaska={row.points} tracker={row.trackerPoints} />
                    {(row.cardMonth || row.result !== 'Match') && (
                      <ReviewCardSpend row={row} activities={activities} onCorrectDate={onCorrectDate} onImportStatements={onImportStatements} />
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {comparison.rows.length === 0 && comparison.cardRows.length === 0 && <p className="text-sm text-slate-600">No activity in this export could be compared.</p>}
          {comparison.rows.some(row => row.kind !== 'card') && (
            <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100">
              {comparison.rows.filter(row => row.kind !== 'card').map(row => (
                <li key={row.id} className="p-3">
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="min-w-0 break-words text-sm font-medium text-slate-800">{row.label}</span>
                    <span className={`shrink-0 text-xs font-semibold ${row.result === 'Match' ? 'text-emerald-700' : 'text-amber-700'}`}>{row.result}</span>
                  </div>
                  <p className="text-xs text-slate-500">{row.date} · {row.status}{row.trackerDate && row.trackerDate !== row.date && ` · Tracker date ${row.trackerDate}`}</p>
                  <PointComparison alaska={row.points} tracker={row.trackerPoints} />
                </li>
              ))}
            </ul>
          )}
          {comparison.trackerOnly.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold text-slate-800">Tracker flights without a confirmed match</h3>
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
      {backup && onApply && (
        <details className="border-t border-slate-200 pt-3 text-sm text-slate-600">
          <summary className="cursor-pointer">Last review backup · {backup.entries.length.toLocaleString()} changes</summary>
          <div className="mt-2">
            {restoreId === backup.id ? (
              <div className="space-y-2">
                <p>Restore the {backup.entries.length} changes from the last Alaska CSV update?</p>
                <button type="button" disabled={saving} onClick={() => save(true)} className="mr-3 font-semibold text-alaska-blue hover:underline">Confirm restore</button>
                <button type="button" disabled={saving} onClick={() => setRestoreId(null)} className="text-slate-600 hover:underline">Cancel</button>
              </div>
            ) : <button type="button" disabled={saving} onClick={() => setRestoreId(backup.id)} className="font-semibold text-alaska-blue hover:underline">Restore last Alaska CSV update</button>}
          </div>
        </details>
      )}
    </div>
  )
}

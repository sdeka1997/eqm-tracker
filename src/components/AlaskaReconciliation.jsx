import FlightBonusAudit from './FlightBonusAudit'
import ImportInstructions from './ImportInstructions'
import FileUpload from './FileUpload'
import ReviewCardSpend from './ReviewCardSpend'
import { Children, useState } from 'react'
import { alaskaFlightCorrection, compareAlaskaActivity, compareStatusTotals, isFlightBonusCredit } from '../utils/alaskaReconciliation'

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
const reviewList = new Intl.ListFormat('en-US')
const csvDates = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
const uploadTime = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' })

function countLabel(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`
}

function PlaidEstimate({ estimate }) {
  return (
    <div className="flex justify-between gap-3 text-slate-600">
      <dt>Includes Plaid spend after {estimate.statementCutoff || 'each card’s last saved statement'}</dt>
      <dd className="shrink-0 tabular-nums">{estimate.points.toLocaleString()} SP</dd>
    </div>
  )
}

function StatusTotals({ comparison }) {
  const { end, cardEnd, groups, totals, plaidCompared, plaidLater, uncovered } = comparison
  const visibleGroups = groups.filter(row => row.group !== 'bonus' || row.alaska !== 0 || row.current !== 0)
  const later = visibleGroups.filter(({ after }) => after !== 0)
  const uncoveredPoints = Object.values(uncovered).reduce((sum, points) => sum + points, 0)
  return (
    <section className="space-y-2 rounded-xl border border-slate-200 p-3 text-sm" aria-label="Compare status point totals">
      <h3 className="font-semibold text-slate-800">Status point totals</h3>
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
      <p className="text-xs font-medium text-slate-800">Dashboard estimate · {totals.current.toLocaleString()} SP</p>
      {(later.length > 0 || plaidLater.points !== 0 || totals.before !== 0 || uncoveredPoints !== 0) && (
        <details className="text-xs text-slate-600">
          <summary className="cursor-pointer font-medium">Tracker estimate breakdown</summary>
          <dl className="mt-2 space-y-1 rounded-lg bg-slate-50 p-2.5">
            {totals.before !== 0 && (
              <div className="flex justify-between gap-3">
                <dt>Tracker before the CSV period</dt>
                <dd className="shrink-0 tabular-nums">{totals.before.toLocaleString()} SP</dd>
              </div>
            )}
            {uncoveredPoints !== 0 && (
              <div className="flex justify-between gap-3">
                <dt>Tracker between saved date ranges</dt>
                <dd className="shrink-0 tabular-nums">{uncoveredPoints.toLocaleString()} SP</dd>
              </div>
            )}
            {later.map(({ group, after }) => (
              <div key={group} className="flex justify-between gap-3">
                <dt>{pointGroups[group]}{group === 'card' && !cardEnd ? '' : ` after ${group === 'card' ? cardEnd : end}`}</dt>
                <dd className="shrink-0 tabular-nums">{after.toLocaleString()} SP</dd>
              </div>
            ))}
            {plaidLater.points !== 0 && <div className="border-t border-slate-200 pt-1"><PlaidEstimate estimate={plaidLater} /></div>}
          </dl>
        </details>
      )}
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

function ReviewSection({ title, status, children }) {
  const hasContent = Children.toArray(children).length > 0
  const heading = (
    <span className="flex min-w-0 flex-1 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <span className="text-sm font-semibold text-slate-800">{title}</span>
      <span className="text-xs text-slate-600">{status}</span>
    </span>
  )
  return (
    <section aria-label={title} className="rounded-xl border border-slate-200">
      {hasContent ? (
        <details className="group">
          <summary className="flex cursor-pointer list-none items-center gap-2 rounded-xl p-3 focus-visible:outline-alaska-blue [&::-webkit-details-marker]:hidden">
            <span aria-hidden="true" className="shrink-0 text-xs text-slate-500 group-open:rotate-90">▸</span>
            {heading}
          </summary>
          <div className="space-y-2 border-t border-slate-100 px-3 py-2">{children}</div>
        </details>
      ) : <div className="flex p-3">{heading}</div>}
    </section>
  )
}

function ReviewGroup({ title, children }) {
  return <section aria-label={title} className="space-y-2 rounded-xl border border-slate-200 p-3">
    <h4 className="text-sm font-semibold text-slate-800">{title}</h4>
    {children}
  </section>
}

function MatchedActivity({ rows, label, collapsed }) {
  const list = <ul className="divide-y divide-slate-100">{rows.map(row => <ActivityRow key={row.id} row={row} />)}</ul>
  return collapsed ? (
    <details className="text-xs text-slate-600">
      <summary className="cursor-pointer font-medium">{label} · {rows.length}</summary>
      {list}
    </details>
  ) : list
}

function ActivityRow({ row, children }) {
  return (
    <li className="min-w-0 break-words py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-medium text-slate-800">{row.label}</p>
        <p className="text-xs text-slate-500">{row.date}{row.status && ` · ${row.status}`}{row.trackerDate && row.trackerDate !== row.date && ` · Tracker date ${row.trackerDate}`}</p>
      </div>
      <PointComparison alaska={row.points} tracker={row.trackerPoints} />
      {children}
    </li>
  )
}

function FlightCreditLabel({ row }) {
  const flight = row.chosen || row.suggestedFlight
  if (!flight) return <>Update flight to {row.points.toLocaleString()} SP</>
  return (
    <>
      {row.chosen ? 'Match to' : 'Suggested match'} {flight.flightNumber || 'flight'} · {flight.date} · {flight.origin} → {flight.destination}
      {' · '}{(flight.statusPoints ?? 0).toLocaleString()} → {row.points.toLocaleString()} SP
    </>
  )
}

function CardMonthRows({ rows, pending, activities, onCorrectDate, onImportStatements }) {
  return (
    <ul className="divide-y divide-slate-100">
      {rows.map(row => (
        <li key={row.id} className="py-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-sm font-medium text-slate-800">{row.date}</p>
            <p className={`text-xs font-semibold ${row.result === 'Match' ? 'text-emerald-700' : 'text-slate-600'}`}>
              {pending ? 'Pending' : row.result === 'Alaska only' ? 'Review Alaska credit' : row.result}
            </p>
          </div>
          <PointComparison alaska={row.points} tracker={row.trackerPoints} />
          {(row.cardMonth || row.result !== 'Match') && (
            <ReviewCardSpend row={row} activities={activities} onCorrectDate={onCorrectDate} onImportStatements={onImportStatements} />
          )}
        </li>
      ))}
    </ul>
  )
}

function OverlapReview({ report, disabled, onResolve }) {
  const rowsById = new Map(report.rows.map(row => [row.id, row]))
  const actionStyle = 'text-xs font-medium text-alaska-blue hover:underline disabled:opacity-40'
  return (
    <ReviewGroup title="Overlapping activity">
      <p className="text-xs text-slate-600">These uploaded credits might already exist in your audit. The saved credits count until you decide.</p>
      <ul className="divide-y divide-slate-100">
        {report.conflicts.map(conflict => (
          <li key={conflict.id} className="space-y-2 py-2 text-xs text-slate-600">
            <p className="font-medium text-slate-800">{conflict.incoming.date} · {conflict.incoming.label}</p>
            <p>Uploaded credit · {conflict.incoming.points.toLocaleString()} SP</p>
            {conflict.candidates.map(id => rowsById.get(id)).filter(Boolean).map(row => (
              <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-slate-50 px-2 py-1.5">
                <span>Saved · {row.points.toLocaleString()} SP{row.rewardPoints?.[2] && ` · ${Number(row.rewardPoints[2]).toLocaleString()} rewards points`}</span>
                <button type="button" className={actionStyle} disabled={disabled} onClick={() => onResolve(conflict, row.id, row)}>
                  Replace this saved credit
                </button>
              </div>
            ))}
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              <button type="button" className={actionStyle} disabled={disabled} onClick={() => onResolve(conflict, 'add')}>Add as a separate credit</button>
              <button type="button" className={actionStyle} disabled={disabled} onClick={() => onResolve(conflict, 'keep')}>Keep saved activity</button>
            </div>
          </li>
        ))}
      </ul>
    </ReviewGroup>
  )
}

function SavedCSVs({ files, error, onRetry, removal, busy, reading, onChoose, onCancel, onRemove, onLink }) {
  return (
    <details className="rounded-xl border border-slate-200 px-3 py-2.5 text-xs text-slate-600">
      <summary className="cursor-pointer font-medium text-slate-800">
        Saved CSVs{files && ` · ${files.length}`}
      </summary>
      {error ? (
        <p className="mt-2">Couldn’t load the upload list.{' '}
          <button type="button" onClick={onRetry} className="font-medium text-alaska-blue hover:underline">Retry</button>
        </p>
      ) : files.length ? (
        <>
          <p className="mt-2">Dates run from the first to the last activity in each CSV.</p>
          <ul className="mt-1 divide-y divide-slate-100">
            {[...files].sort((a, b) => (b.uploadedAt ?? 0) - (a.uploadedAt ?? 0)).map(file => (
              <li key={file.id} className="space-y-2 py-2">
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1 space-y-1">
                    <p className="break-words font-medium text-slate-800">{file.fileName}</p>
                    <div className="flex flex-wrap justify-between gap-x-3 gap-y-1">
                      <span>{csvDates.formatRange(new Date(file.start), new Date(file.end))}</span>
                      {file.uploadedAt != null && <span>Uploaded {uploadTime.format(file.uploadedAt)}</span>}
                    </div>
                    {!file.removable && (
                      <div className="flex flex-wrap items-center justify-between gap-x-3">
                        <p>Link the original file to enable removal.</p>
                        <FileUpload compact label="Link original CSV" accept=".csv,text/csv" busyLabel="Checking original CSV…"
                          reading={reading === file.id} disabled={busy || Boolean(removal)} onFiles={files => onLink(files, file.id)} />
                      </div>
                    )}
                  </div>
                  {file.removable && (
                    <button type="button" disabled={busy || Boolean(removal) || file.uploadedAt == null} onClick={() => onChoose(file)}
                      aria-label={`Remove ${file.fileName}`} title="Remove CSV"
                      className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-lg text-slate-500 hover:bg-slate-50 hover:text-red-600 disabled:opacity-40">×</button>
                  )}
                </div>
                {removal?.id === file.id && (
                  <div className="space-y-2 rounded-lg bg-slate-50 p-2">
                    <p>Remove this CSV and the activity it alone supplied to the audit?</p>
                    <div className="flex flex-wrap gap-3">
                      <button type="button" disabled={busy} onClick={onCancel} className="font-medium hover:underline disabled:opacity-40">Cancel</button>
                      <button type="button" disabled={busy} onClick={onRemove} className="font-semibold text-red-700 hover:underline disabled:opacity-40">
                        {busy ? 'Removing…' : 'Remove CSV'}
                      </button>
                    </div>
                  </div>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : <p className="mt-2">This audit has saved activity from before filenames were recorded. Re-upload a CSV to list it here.</p>}
    </details>
  )
}

export default function AlaskaReconciliation({ audit, activities, statementPeriods, year, demo, backup, onApply, onRestore, onCorrectDate, onImportStatements, onLinkFlightBonus, onClose }) {
  const { report, files, historyError, error: loadError, loading, retry, importExport, removeExport, resolveOverlap } = audit
  const [error, setError] = useState('')
  const [reading, setReading] = useState(null)
  const [selected, setSelected] = useState({})
  const [manualChoices, setManualChoices] = useState({})
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [restoreId, setRestoreId] = useState(null)
  const [pendingRemoval, setPendingRemoval] = useState(null)
  const removal = files?.some(file => file.id === pendingRemoval?.id && file.uploadedAt === pendingRemoval.uploadedAt) ? pendingRemoval : null
  async function readFile([file], earlierFileId) {
    setNotice('')
    setError('')
    setReading(earlierFileId || true)
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error('Choose an Alaska CSV smaller than 5 MB.')
      const { added, updated, years, duplicate, linked } = await importExport(await file.text(), file.name, earlierFileId)
      if (linked) {
        setNotice('CSV linked. Use × next to the filename to remove it.')
        return
      }
      if (duplicate) {
        setNotice(years.includes(year) ? 'This CSV is already saved.' : `This CSV is already saved. Select ${reviewList.format(years.map(String))} on the dashboard to see its audit.`)
        return
      }
      setSelected({})
      setManualChoices({})
      const counts = [added ? `${added} added` : '', updated ? `${updated} updated` : ''].filter(Boolean).join(' · ')
      const savedYears = reviewList.format(years.map(String))
      setNotice(`CSV saved to ${savedYears}${counts ? ` · ${counts}` : ''}.${years.includes(year) ? '' : ` Select ${savedYears} on the dashboard to see its audit.`}`)
    } catch (err) {
      setError(err.message || 'The CSV could not be read.')
    } finally {
      setReading(null)
    }
  }

  async function removeCSV() {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await removeExport(removal)
      setPendingRemoval(null)
      setSelected({})
      setManualChoices({})
      setNotice('CSV removed from the audit.')
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  async function reviewOverlap(conflict, choice, expectedRow) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await resolveOverlap(conflict, choice, expectedRow)
      setNotice('Overlap resolved.')
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const comparison = report ? compareAlaskaActivity(report, activities) : null
  const statusTotals = report ? compareStatusTotals(report, activities, year, undefined, statementPeriods) : null

  const available = comparison?.manualFlightOptions || []
  const reviewRows = (comparison?.rows || []).filter(row => row.result !== 'Match' && row.kind !== 'card').map(row => {
    const chosen = row.canChooseFlight ? available.find(flight => flight.id === manualChoices[row.id]) : undefined
    const change = chosen ? alaskaFlightCorrection(chosen, row) : row.change
    return { ...row, chosen, change }
  })
  const actionRows = reviewRows.filter(row => !isFlightBonusCredit(row)).filter(row => row.change || row.canChooseFlight && available.length)
  const selectedRows = actionRows.filter(row => row.change && selected[row.id] === row.points)
  const selectedFlightIds = selectedRows.flatMap(row => row.change.activity ? [row.change.activity.id] : [])
  const duplicateSelection = new Set(selectedFlightIds).size !== selectedFlightIds.length
  const difference = selectedRows.reduce((total, row) => total + row.points - (row.change.activity?.statusPoints ?? 0), 0)

  const flightRows = reviewRows.filter(row => row.kind === 'flight')
  const associatedFlights = new Set(flightRows.flatMap(row => [row.suggestedFlight?.id, row.chosen?.id]))
  const trackerOnly = (comparison?.trackerOnly || []).filter(flight => !associatedFlights.has(flight.id))
  const flightBonusRows = (comparison?.rows || []).filter(isFlightBonusCredit)
  const missingFlightBonuses = activities.filter(item => item.type === 'misc' && item.linkedFlightId
    && activities.some(flight => flight.type === 'flight' && flight.id === item.linkedFlightId)
    && report && item.date >= report.start && item.date <= report.end
    && (!report.ranges || report.ranges.some(range => item.date >= range.start && item.date <= range.end))
    && !(comparison?.rows || []).some(row => row.trackerActivityId === item.id))
  const flightCount = flightRows.length + trackerOnly.length + missingFlightBonuses.length
    + flightBonusRows.filter(row => !row.linkedFlightId || row.result !== 'Match').length
  const miscRows = reviewRows.filter(row => row.kind === 'other' && !isFlightBonusCredit(row))
  const bonusRows = reviewRows.filter(row => row.kind === 'bonus')
  const cardRows = comparison?.cardRows || []
  const isPending = row => row.result === 'No Alaska credit in CSV' && statusTotals?.cardEnd && row.date > statusTotals.cardEnd
  const pendingMonths = cardRows.filter(isPending)
  const cardReviewRows = cardRows.filter(row => !['Match', 'N/A'].includes(row.result) && !isPending(row))
  const cardMonthCount = new Set(cardReviewRows.map(row => row.date.slice(0, 7))).size
  const reviewCounts = [
    [flightCount, trackerOnly.length ? 'flight entry' : 'flight', trackerOnly.length ? 'flight entries' : 'flights'],
    [miscRows.length, 'miscellaneous credit'],
    [cardMonthCount, 'card month'], [pendingMonths.length, 'pending card month'], [bonusRows.length, 'card bonus', 'card bonuses'],
    [report?.conflicts.length || 0, 'overlap'],
  ].filter(([count]) => count > 0).map(args => countLabel(...args))
  const matches = comparison?.rows.filter(row => row.result === 'Match' && row.kind !== 'card') || []
  const matchedFlights = matches.filter(row => row.kind === 'flight')
  const matchedMisc = matches.filter(row => row.kind === 'other' && !isFlightBonusCredit(row))
  const matchedBonuses = matches.filter(row => row.kind === 'bonus')
  const comparedMonths = cardRows.filter(row => ['Match', 'N/A'].includes(row.result))
  const totalsDiffer = statusTotals?.groups.some(group => group.difference !== 0)
  const reviewTitle = reviewCounts.length ? `${reviewList.format(reviewCounts)} to review`
    : totalsDiffer ? 'Status point totals differ' : comparison?.totals.compared ? 'Nothing to fix' : 'No credits to compare'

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

  const compactUpload = Boolean(report)
  const busy = saving || reading
  return (
    <div className="space-y-4" data-wide-review={comparison ? '' : undefined}>
      {loading && <p role="status" className="text-sm text-slate-600">Loading saved audit…</p>}
      {loadError && (
        <p role="alert" className="text-sm text-red-700">
          Couldn’t load the saved audit.{' '}
          <button type="button" onClick={retry} className="font-medium text-alaska-blue hover:underline">Retry</button>
        </p>
      )}
      {!compactUpload && !loading && !loadError && (
        <ImportInstructions title="What this does">
          <p>Build your audit by uploading Alaska Points Activity CSVs for any part of the year. The tracker saves the credits you’ve already uploaded.</p>
          <ol className="list-decimal space-y-1 pl-4">
            <li>Open <a href="https://www.alaskaair.com/atmosrewards/account/activity" target="_blank" rel="noreferrer"
              className="font-medium text-alaska-blue hover:underline">Alaska Points Activity</a> and choose a date range.</li>
            <li>Select <strong>Export to Excel</strong>, then upload the downloaded CSV here.</li>
          </ol>
        </ImportInstructions>
      )}
      {!loading && !loadError && <div className={compactUpload ? 'flex items-center gap-2' : undefined}>
        {compactUpload && <span className="min-w-0 flex-1 text-xs text-slate-600">{year} audit</span>}
        <FileUpload
          label={compactUpload ? 'Add Alaska CSV' : 'Choose Alaska CSV'}
          dropLabel="Drop CSV here or click to browse"
          description="Alaska Points Activity CSV"
          busyLabel="Saving Alaska activity…"
          reading={reading === true}
          disabled={Boolean(saving || removal || typeof reading === 'string')}
          compact={compactUpload}
          accept=".csv,text/csv"
          onFiles={readFile}
        />
      </div>}
      {notice && <p role="status" className="text-sm text-emerald-700">{notice}</p>}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {(report || files?.length > 0) && (files || historyError) && (
        <SavedCSVs files={files} error={historyError} onRetry={retry} removal={removal} busy={busy} reading={reading} onLink={readFile}
          onChoose={file => { setPendingRemoval(file); setError(''); setNotice('') }}
          onCancel={() => setPendingRemoval(null)} onRemove={removeCSV} />
      )}
      {comparison && (
        <div className="space-y-4">
          <section aria-label="Needs review" className="space-y-3 rounded-xl bg-slate-50 p-3">
            <h3 className="font-semibold text-slate-800">Needs review</h3>
            <p className="text-sm text-slate-600" role="status">{reviewTitle}</p>
            {statusTotals && (
              <p className="text-xs text-slate-600">
                Saved activity {report.start} to {statusTotals.end}.
                {statusTotals.cardEnd ? ` Latest card credit ${statusTotals.cardEnd}.` : ' No monthly card credits saved.'}
              </p>
            )}
            {statusTotals?.totals.after > 0 && (
              <p className="text-xs text-slate-600">The dashboard includes {statusTotals.totals.after.toLocaleString()} SP beyond the comparison dates.</p>
            )}
            {report.ranges.length > 1 && (
              <details className="text-xs text-slate-600">
                <summary className="cursor-pointer font-medium">{report.ranges.length} saved date ranges</summary>
                <p className="mt-1">The comparison skips dates between these ranges.</p>
                <ul className="mt-1 space-y-0.5">
                  {report.ranges.map(({ start, end }) => <li key={start}>{start}{start !== end && ` to ${end}`}</li>)}
                </ul>
              </details>
            )}
            {report.conflicts.length > 0 && <OverlapReview report={report} disabled={busy} onResolve={reviewOverlap} />}
            {flightCount > 0 && <ReviewGroup title="Flights to review">
            {flightRows.length > 0 && (
              <>
                <p className="text-xs text-slate-600">Select points corrections and matches you recognize. If a flight is missing from the tracker, add it in Flights.</p>
                <ul className="divide-y divide-slate-100">
                  {flightRows.map(row => (
                    <ActivityRow key={row.id} row={row}>
                      {onApply && row.change && (
                        <label className="mt-2 flex items-start gap-2 text-sm text-slate-700">
                          <input type="checkbox" className="mt-1" checked={selected[row.id] === row.points} disabled={busy}
                            onChange={event => setSelected(current => ({ ...current, [row.id]: event.target.checked ? row.points : null }))} />
                          <span><FlightCreditLabel row={row} /></span>
                        </label>
                      )}
                      {onApply && row.canChooseFlight && available.length > 0 && (
                        <OtherFlightPicker row={row} value={row.chosen?.id} disabled={busy}
                          flights={available.filter(flight => flight.id === row.chosen?.id ||
                            !selectedRows.some(other => other.id !== row.id && other.change.activity?.id === flight.id))}
                          onChange={id => {
                            setManualChoices(current => ({ ...current, [row.id]: id }))
                            setSelected(current => ({ ...current, [row.id]: id ? row.points : null }))
                          }} />
                      )}
                      {!row.change && (!row.canChooseFlight || !available.length) && (
                        <p className="mt-1 text-xs text-slate-600">Check the flight in your Alaska activity and tracker.</p>
                      )}
                    </ActivityRow>
                  ))}
                </ul>
              </>
            )}
            {trackerOnly.length > 0 && (
              <div className="text-xs text-slate-600">
                <h4 className="font-medium text-slate-800">{countLabel(trackerOnly.length, 'tracker flight')} without a CSV match</h4>
                <p className="mt-2">Check Alaska Points Activity for these flights. If they posted after this export, upload a newer CSV.</p>
                <ul className="mt-1 divide-y divide-slate-100">
                  {trackerOnly.map(flight => (
                    <ActivityRow key={flight.id} row={{
                      label: `${flight.flightNumber || 'Flight'} · ${flight.origin} → ${flight.destination}`,
                      date: flight.date, trackerPoints: flight.statusPoints,
                    }} />
                  ))}
                </ul>
              </div>
            )}
            <FlightBonusAudit baseRows={(comparison?.rows || []).filter(row => row.kind === 'flight')}
              bonusRows={flightBonusRows} missingBonuses={missingFlightBonuses} activities={activities} onLink={onLinkFlightBonus} mode="review" />
            </ReviewGroup>}
            {miscRows.length > 0 && <ReviewGroup title="Miscellaneous to review">
            {miscRows.length > 0 && (
              <>
                {miscRows.some(row => row.change) && <p className="text-xs text-slate-600">Select the partner credits you want to add or update.</p>}
                <ul className="divide-y divide-slate-100">
                  {miscRows.map(row => (
                    <ActivityRow key={row.id} row={row}>
                      {onApply && row.change ? (
                        <label className="mt-2 flex items-start gap-2 text-sm text-slate-700">
                          <input type="checkbox" className="mt-1" checked={selected[row.id] === row.points} disabled={busy}
                            onChange={event => setSelected(current => ({ ...current, [row.id]: event.target.checked ? row.points : null }))} />
                          <span>{row.change.activity ? 'Update credit to' : 'Add'} {row.points.toLocaleString()} miscellaneous SP</span>
                        </label>
                      ) : (
                        <p className="mt-1 text-xs text-slate-600">{row.possibleDuplicate
                          ? 'Possible duplicate. Check Miscellaneous for an existing entry.'
                          : 'Check this credit in Alaska Points Activity before adding it to Miscellaneous.'}</p>
                      )}
                    </ActivityRow>
                  ))}
                </ul>
              </>
            )}
            </ReviewGroup>}
            {(cardReviewRows.length > 0 || pendingMonths.length > 0 || bonusRows.length > 0) && <ReviewGroup title="Card spend to review">
            {cardReviewRows.length > 0 && (
              <>
                <p className="text-xs text-slate-600">Compare flagged months with your bank statements. You can import a missing statement or correct a posting date using the date shown by your bank.</p>
                <CardMonthRows rows={cardReviewRows} activities={activities} onCorrectDate={onCorrectDate} onImportStatements={onImportStatements} />
              </>
            )}
            {pendingMonths.length > 0 && (
              <div className="text-xs text-slate-600">
                <h4 className="font-medium text-slate-800">Pending · {countLabel(pendingMonths.length, 'month')}</h4>
                <p className="mt-2">These months are past the latest saved card credit. Upload a newer CSV once Alaska posts the credits.</p>
                <CardMonthRows rows={pendingMonths} pending activities={activities} onCorrectDate={onCorrectDate} onImportStatements={onImportStatements} />
              </div>
            )}
            {bonusRows.length > 0 && (
              <div className="space-y-1 border-t border-slate-100 pt-2">
                <h4 className="text-xs font-semibold text-slate-800">Card bonuses</h4>
                <p className="text-xs text-slate-600">Check these anniversary credits against your entries in Card Spend.</p>
                <ul className="divide-y divide-slate-100">{bonusRows.map(row => <ActivityRow key={row.id} row={row} />)}</ul>
              </div>
            )}
            </ReviewGroup>}
          {onApply && actionRows.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg bg-slate-50 p-3">
              <div className="text-xs text-slate-600" aria-live="polite">
                <p>{selectedRows.length ? `${countLabel(selectedRows.length, 'change')} selected · ${difference >= 0 ? '+' : ''}${difference.toLocaleString()} SP` : 'Select flight or miscellaneous changes to apply.'}</p>
                {selectedRows.length > 0 && (demo || backup) && (
                  <p>{demo ? 'Demo changes reset on reload.' : 'Applying replaces the previous Alaska CSV backup.'}</p>
                )}
                {duplicateSelection && <p className="text-red-700" role="alert">Choose each tracker flight only once.</p>}
              </div>
              <button type="button" disabled={busy || duplicateSelection || !selectedRows.length || backup === undefined} onClick={() => save()}
                className="rounded-lg bg-alaska-blue px-3 py-2 text-sm font-medium text-white disabled:opacity-40">
                {saving ? 'Saving…' : 'Apply selected changes'}
              </button>
            </div>
          )}

          </section>
          {statusTotals && <StatusTotals comparison={statusTotals} />}

          <ReviewSection title="Flights" status={matchedFlights.length ? 'Confirmed flight comparisons' : 'No confirmed flights'}>
            <FlightBonusAudit baseRows={(comparison?.rows || []).filter(row => row.kind === 'flight')}
              bonusRows={flightBonusRows} missingBonuses={missingFlightBonuses} activities={activities} mode="confirmed" />
          </ReviewSection>
          <ReviewSection title="Miscellaneous" status={`${matchedMisc.length} confirmed credits`}>
            {matchedMisc.length > 0 && <MatchedActivity rows={matchedMisc} label="Confirmed credits" />}
          </ReviewSection>
          <ReviewSection title="Card Spend" status={`${comparedMonths.length} confirmed months · ${matchedBonuses.length} confirmed bonuses`}>
            {comparedMonths.length > 0 && <CardMonthRows rows={comparedMonths} activities={activities} />}
            {matchedBonuses.length > 0 && <MatchedActivity rows={matchedBonuses} label="Confirmed card bonuses" />}
          </ReviewSection>
          {onClose && reviewCounts.length === 0 && (
            <div className="flex justify-end">
              <button type="button" onClick={onClose} className="rounded-lg bg-alaska-blue px-4 py-2 text-sm font-medium text-white">Done</button>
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
                <button type="button" disabled={busy} onClick={() => save(true)} className="mr-3 font-semibold text-alaska-blue hover:underline">Confirm restore</button>
                <button type="button" disabled={saving} onClick={() => setRestoreId(null)} className="text-slate-600 hover:underline">Cancel</button>
              </div>
            ) : <button type="button" disabled={saving} onClick={() => setRestoreId(backup.id)} className="font-semibold text-alaska-blue hover:underline">Restore last Alaska CSV update</button>}
          </div>
        </details>
      )}
    </div>
  )
}

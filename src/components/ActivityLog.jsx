import { useState } from 'react'
import { planFlightBonuses } from '../utils/flightBonuses'
import FlightPointsBreakdown from './FlightPointsBreakdown'
import { calculateFlightPoints, canUseCreditedMiles, countsTowardStatus, FARE_OPTIONS, formatMonth, getToday, groupByMonth, isFlight, isManualFlight, isManualFlightOverdue, isProjectionAwaitingMatch, projectionSnapshot, rankFlightSuggestions } from '../utils/calculations'
import MatchPicker, { dayGapLabel, FlagNote } from './MatchPicker'
import FlightFields from './FlightFields'
import Modal from './Modal'
import { useEscapeClose } from '../hooks/useEscapeClose'
import ModalFooter from './ModalFooter'
import { useUndoDelete } from '../hooks/useUndoDelete'
import UndoToasts from './UndoToasts'

function displayMiles(flight, earningMethod, alaskaCredited) {
  return alaskaCredited && canUseCreditedMiles(flight, earningMethod) ? flight.statusPoints : flight.distanceMiles
}

function FlightEditModal({ flight, earningMethod, alaskaCreditKey, bonusActivities, verifiedActivityIds, renderExtra, onSave, onMarkFlown, onDelete, onClose }) {
  useEscapeClose(onClose)
  const [original] = useState(flight)
  const [originalBonuses] = useState(bonusActivities)
  const [bonusDrafts, setBonusDrafts] = useState(() => bonusActivities.filter(item => item.linkedFlightId === flight.id))
  const [showPoints, setShowPoints] = useState(false)
  const [milesDraft, setMilesDraft] = useState(null)
  const [bookingType, setBookingType] = useState(flight.bookingType || '')
  const [fareOption, setFareOption] = useState(flight.fareOption || '')
  const [pnr, setPnr] = useState(flight.confirmationNumber || '')
  const [flightNumber, setFlightNumber] = useState(flight.flightNumber || '')
  const [editingField, setEditingField] = useState(null)
  const [date, setDate] = useState(flight.date || '')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const alaskaCredited = Boolean(alaskaCreditKey)
  const fareOpts = FARE_OPTIONS[bookingType] || []
  const selectedFare = fareOpts.find(o => o.value === fareOption) || fareOpts[0]
  const distanceMiles = milesDraft === null ? flight.distanceMiles || 0 : Number(milesDraft)
  const changedMiles = distanceMiles !== (flight.distanceMiles || 0)
  const changedFare = bookingType !== (flight.bookingType || '') || fareOption !== (flight.fareOption || '')
  const validMiles = milesDraft === null || (/^\d+$/.test(milesDraft) && Number.isSafeInteger(distanceMiles))
  const savedManual = flight.statusPointsSource === 'manual'
  const updateEstimate = !alaskaCredited && (changedMiles || (!savedManual && (flight.statusPoints == null || changedFare)))
  const livePoints = updateEstimate && validMiles
    ? calculateFlightPoints({ earningMethod, distanceMiles, ticketPrice: flight.ticketPrice, bookingType, fareOption })
    : flight.statusPoints ?? 0
  const hasCreditedMiles = alaskaCredited && canUseCreditedMiles(flight, earningMethod)
  const parsedDate = new Date(date)
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(+parsedDate) && parsedDate.toISOString().slice(0, 10) === date
  let bonusError = ''
  try { planFlightBonuses(flight.id, bonusDrafts, originalBonuses) } catch (error) { bonusError = error.message }
  const saveDisabled = !bookingType || !validMiles || !validDate || !!bonusError || saving

  function flightUpdates() {
    const number = flightNumber.toUpperCase().trim() || null
    return {
      ...(changedMiles && { distanceMiles }),
      bookingType,
      fareOption,
      fareLabel: selectedFare?.label || '',
      multiplier: selectedFare?.multiplier ?? 1,
      ...(updateEstimate && { statusPoints: livePoints, ...(savedManual && { statusPointsSource: null }) }),
      confirmationNumber: pnr || null,
      flightNumber: number,
      ...(date !== flight.date && { date }),
      ...(alaskaCreditKey && !flight.alaskaFlightKey && (date !== flight.date || number !== flight.flightNumber) && { alaskaFlightKey: alaskaCreditKey }),
    }
  }

  async function submit(save) {
    if (saveDisabled) return
    setSaving(true)
    setSaveError('')
    try {
      await save(flightUpdates(), original, bonusDrafts, originalBonuses)
    } catch (error) {
      setSaveError(error.message)
    } finally {
      setSaving(false)
    }
  }

  const inlineEdit = {
    autoFocus: true,
    onBlur: () => setEditingField(null),
    onKeyDown: event => {
      if (!['Enter', 'Escape'].includes(event.key)) return
      event.stopPropagation()
      if (event.key === 'Enter' && event.currentTarget.type === 'date') return
      setEditingField(null)
    },
  }
  const inlineInputClass = 'border-b border-alaska-blue outline-none bg-transparent text-slate-600'
  const inlineButtonClass = 'cursor-pointer hover:text-alaska-blue hover:underline underline-offset-2'

  return (
    <Modal onClose={onClose} className="max-h-[90dvh] overflow-y-auto">
        <div className="p-5 border-b border-slate-100 flex items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold text-slate-800">{flight.origin} → {flight.destination}</h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {editingField === 'date' ? (
                <input {...inlineEdit} aria-label="Flight date" type="date" value={date}
                  onChange={event => setDate(event.target.value)} className={inlineInputClass} />
              ) : (
                <button type="button" aria-label="Edit flight date" className={inlineButtonClass} onClick={() => setEditingField('date')}>
                  {date || 'Add date'}
                </button>
              )}
              {' · '}
              {editingField === 'flightNumber' ? (
                <input
                  {...inlineEdit}
                  aria-label="Flight number"
                  value={flightNumber}
                  onChange={e => setFlightNumber(e.target.value.toUpperCase())}
                  className={`${inlineInputClass} font-mono w-20`}
                />
              ) : (
                <button type="button" aria-label="Edit flight number"
                  onClick={() => setEditingField('flightNumber')}
                  className={`${inlineButtonClass} font-mono`}
                >
                  {flightNumber || 'add flight #'}
                </button>
              )}
              {' · '}
              {hasCreditedMiles ? (
                <span title="Alaska credited miles">{flight.statusPoints.toLocaleString()} mi</span>
              ) : editingField === 'miles' ? (
                <>
                  <input {...inlineEdit} aria-label="Flight miles" aria-invalid={!validMiles} inputMode="numeric"
                    value={milesDraft ?? String(distanceMiles)} onChange={event => setMilesDraft(event.target.value)}
                    className={`${inlineInputClass} w-14`} />{' mi'}
                </>
              ) : (
                <button type="button" aria-label="Edit flight miles" className={inlineButtonClass} onClick={() => setEditingField('miles')}>
                  {validMiles && distanceMiles > 0 ? `${distanceMiles.toLocaleString()} mi` : 'Add miles'}
                </button>
              )}
            </p>
          </div>
          <div className="shrink-0 text-right">
            <button type="button" aria-label="Edit status points and bonuses" aria-expanded={showPoints}
              onClick={() => setShowPoints(value => !value)} className="text-xl font-black text-alaska-blue hover:underline underline-offset-4">
              +{(livePoints + bonusDrafts.reduce((sum, item) => sum + (Number(item.statusPoints) || 0), 0)).toLocaleString()}
            </button>
            <div className="text-xs text-slate-400">{savedManual && !updateEstimate && !alaskaCredited ? 'Manual SP' : 'SP'}</div>
          </div>
        </div>
        <div className="p-5 space-y-3">
          {showPoints && <FlightPointsBreakdown flightId={flight.id} date={date} basePoints={livePoints}
            drafts={bonusDrafts} onChange={setBonusDrafts} originals={originalBonuses} verifiedIds={verifiedActivityIds} />}
          <FlightFields
            hideDistance
            bookingType={bookingType} onBookingTypeChange={setBookingType}
            fareOption={fareOption} onFareOptionChange={setFareOption}
            {...(isManualFlight(flight) ? {} : { pnr, onPnrChange: setPnr })}
          />
          {!validDate && <p role="alert" className="text-xs text-red-700">Enter a valid flight date.</p>}
          {!validMiles && <p role="alert" className="text-xs text-red-700">Enter a whole number of miles, zero or higher.</p>}
          {bonusError && <p role="alert" className="text-xs text-red-700">{bonusError}</p>}
          {saveError && <p role="alert" className="text-xs text-red-700">{saveError}</p>}
          {renderExtra?.({ date })}
          {onMarkFlown && date && isManualFlightOverdue({ ...flight, date }) && (
            <div className="space-y-2 border-t border-slate-100 pt-3">
              <p className="text-xs text-slate-600">Confirm the flight details and SP above to count this flight in your estimate.</p>
              <button type="button" onClick={() => submit(onMarkFlown)} disabled={saveDisabled}
                className="rounded-lg border border-alaska-blue px-3 py-1.5 text-sm font-semibold text-alaska-blue disabled:opacity-40">
                {saving ? 'Saving…' : 'Mark as flown'}
              </button>
            </div>
          )}
        </div>
        <ModalFooter onDelete={saving ? undefined : onDelete} onCancel={onClose} onSave={() => submit(onSave)} saveDisabled={saveDisabled} />
    </Modal>
  )
}

export default function ActivityLog({ activities, earningMethod, creditedFlightKeys, verifiedActivityIds, bonusActivities = [], onSaveFlight, onAdd, onDelete, onUpdate, onCancellationResolved }) {
  const currentMonth = new Date().toISOString().slice(0, 7)
  const today = getToday()
  const [expanded, setExpanded] = useState(() => new Set(['__default__']))
  const [editing, setEditing] = useState(null)
  const { requestDelete, undo, queue: undoQueue, pendingIds, deleteError } = useUndoDelete(onDelete, activities)
  const deleteFlight = f => requestDelete(f.id, `${f.origin} → ${f.destination}`)

  const flights = activities.filter(a => isFlight(a) && !pendingIds.has(a.id))

  if (flights.length === 0) {
    return (
      <>
      <UndoToasts queue={undoQueue} onUndo={undo} error={deleteError} />
      <div className="text-center py-12 text-slate-400">
        <div className="text-4xl mb-3">✈️</div>
        <p className="font-medium">No flights yet</p>
        <p className="text-sm">Add a flight or import from Flighty to get started</p>
      </div>
      </>
    )
  }

  const byMonth = groupByMonth(flights)
  const months = Object.keys(byMonth).sort((a, b) => b.localeCompare(a))

  const editingFlight = flights.find(f => f.id === editing)
  const alaskaCreditKey = flight => flight.alaskaFlightKey || creditedFlightKeys?.get(flight.id)

  // Same projection system as card spend: a manual flight's edit screen lets you
  // pick the synced flight it became. Matching removes the manual flight and
  // keeps a snapshot on the synced one so it can be unmatched.
  async function matchManual(manual, synced) {
    await onUpdate(synced.id, { plannedAs: projectionSnapshot(manual) })
    await onDelete(manual.id)
    setEditing(null)
  }

  function renderMatchSection(manual, { date }) {
    const synced = flights.filter(f => f.importedFrom && !f.plannedAs)
    return (
      <>
        {isManualFlightOverdue(manual) && (
          <FlagNote>
            The date has passed with no booking found.
          </FlagNote>
        )}
        <MatchPicker
          label="Already booked? Pick the real flight:"
          suggestions={rankFlightSuggestions({ ...manual, date }, synced)}
          describe={f => ({
            title: `${f.origin} → ${f.destination}${f.flightNumber ? ` · ${f.flightNumber}` : ''}`,
            subtitle: [f.date, dayGapLabel(f.date, date)].filter(Boolean).join(' · '),
            right: `+${(f.statusPoints || 0).toLocaleString()} SP`,
          })}
          onMatch={f => matchManual(manual, f)}
          emptyText={`No synced ${manual.origin} → ${manual.destination} flights yet.`}
        />
      </>
    )
  }

  function renderMatchedBanner(flight) {
    const p = flight.plannedAs
    return (
      <div className="flex items-center justify-between gap-3 text-xs bg-green-50 rounded-lg px-3 py-2">
        <span className="text-green-700 min-w-0">
          ✓ Matched to your manual <span className="font-medium">{p.origin} → {p.destination}</span>
          <span className="text-green-600/70"> · {p.date}</span>
        </span>
        <button
          onClick={async () => {
            await onAdd(p.manuallyFlown ? { ...p, manuallyFlown: false, alaskaFlightKey: null } : p)
            await onUpdate(flight.id, { plannedAs: null })
            setEditing(null)
          }}
          className="shrink-0 text-alaska-blue hover:underline font-medium"
        >
          Unmatch
        </button>
      </div>
    )
  }

  return (
    <>
      {editingFlight && (
        <FlightEditModal
          key={editingFlight.id}
          flight={editingFlight}
          earningMethod={earningMethod}
          alaskaCreditKey={alaskaCreditKey(editingFlight)}
          bonusActivities={bonusActivities} verifiedActivityIds={verifiedActivityIds}
          renderExtra={isManualFlight(editingFlight)
            ? ({ date }) => renderMatchSection(editingFlight, { date })
            : editingFlight.plannedAs ? () => renderMatchedBanner(editingFlight) : undefined}
          onSave={async (updates, original, drafts, originals) => { await onSaveFlight(original, updates, drafts, originals); setEditing(null) }}
          onMarkFlown={isManualFlight(editingFlight) ? async (updates, original, drafts, originals) => {
            const alreadyLogged = flights.some(f => f.id !== editingFlight.id && !isManualFlight(f)
              && f.date === (updates.date ?? editingFlight.date) && f.origin === editingFlight.origin && f.destination === editingFlight.destination
              && (!f.flightNumber || !updates.flightNumber
                || f.flightNumber.replace(/\s/g, '').toUpperCase() === updates.flightNumber.replace(/\s/g, '').toUpperCase()))
            if (alreadyLogged) throw new Error('A flight with these details is already in your log. Match the projection to it instead.')
            await onSaveFlight(original, { ...updates, manuallyFlown: true, countsTowardStatus: true }, drafts, originals)
            setEditing(null)
          } : undefined}
          onDelete={() => { deleteFlight(editingFlight); setEditing(null) }}
          onClose={() => setEditing(null)}
        />
      )}
      <UndoToasts queue={undoQueue} onUndo={undo} error={deleteError} />
      <div className="space-y-2">
        {months.map(month => {
          const items = byMonth[month]
          const monthSP = items.reduce((sum, f) => sum + (countsTowardStatus(f, today) ? (f.statusPoints || 0) : 0), 0)
            + bonusActivities.filter(item => items.some(f => f.id === item.linkedFlightId)).reduce((sum, item) => sum + (item.statusPoints || 0), 0)
          const overdueCount = items.filter(f => isManualFlightOverdue(f)).length
          const cancellationCount = items.filter(f => f.possibleCancellation).length
          const isDefault = expanded.has('__default__')
          const isOpen = isDefault ? month >= currentMonth : expanded.has(month)

          function toggleMonth() {
            setExpanded(prev => {
              const next = new Set(prev)
              if (next.has('__default__')) {
                next.delete('__default__')
                months.forEach(m => { if (m >= currentMonth) next.add(m) })
              }
              next.has(month) ? next.delete(month) : next.add(month)
              return next
            })
          }

          return (
            <div key={month} className="border border-slate-100 rounded-xl overflow-hidden">
              <button
                type="button"
                aria-expanded={isOpen}
                onClick={toggleMonth}
                className="w-full flex items-center justify-between gap-2 px-4 py-3 hover:bg-slate-50 transition-colors text-left"
              >
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="text-sm font-semibold text-slate-800">{formatMonth(month)}</span>
                  <span className="text-xs text-slate-400">{items.length} flight{items.length !== 1 ? 's' : ''}</span>
                  {overdueCount > 0 && (
                    <span className="text-xs font-medium text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full">{overdueCount} overdue</span>
                  )}
                  {cancellationCount > 0 && !isOpen && (
                    <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700">
                      {cancellationCount} {cancellationCount === 1 ? 'cancellation' : 'cancellations'} to review
                    </span>
                  )}
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="text-sm font-bold text-alaska-blue">+{monthSP.toLocaleString()} SP</span>
                  <span className="text-slate-300 text-xs">{isOpen ? '▲' : '▼'}</span>
                </div>
              </button>

              {isOpen && (
                <div className="border-t border-slate-100 divide-y divide-slate-50">
                  {items.map(a => {
                    const isManual = isManualFlight(a)
                    const isOverdue = isManualFlightOverdue(a)
                    const isCounted = countsTowardStatus(a, today)
                    const canToggleCounting = !isManual || a.date > today
                    const linkedBonuses = bonusActivities.filter(item => item.linkedFlightId === a.id)
                    const bonusSP = linkedBonuses.reduce((sum, item) => sum + (item.statusPoints || 0), 0)
                    const flightTotal = (a.statusPoints || 0) + bonusSP
                    const miles = displayMiles(a, earningMethod, alaskaCreditKey(a))

                    return (
                    <div
                      key={a.id}
                      data-flight-key={`${a.date}|${a.origin}|${a.destination}`}
                      onClick={() => setEditing(a.id)}
                      title="Click to edit this flight"
                      className={`cursor-pointer group transition-colors ${
                        isCounted ? 'hover:bg-slate-50' : 'bg-slate-100/70 hover:bg-slate-100'
                      }${a.possibleCancellation ? ' pb-2.5' : ''}`}
                    >
                      <div className="flex items-center gap-3 px-4 py-2.5">
                        {!canToggleCounting ? (
                          <span
                            className="text-base p-1 opacity-60"
                            title="Added by hand: a projected flight, not booked yet"
                          >
                            🗓️
                          </span>
                        ) : (
                        <button
                          type="button"
                          onClick={e => { e.stopPropagation(); onUpdate(a.id, { countsTowardStatus: !isCounted }) }}
                          aria-pressed={!isCounted}
                          className={`text-base rounded-full p-1 transition-colors ${
                            isCounted ? 'hover:bg-slate-100' : 'bg-slate-200 opacity-60 hover:opacity-100'
                          }`}
                          title={isCounted ? 'Stop counting this flight' : 'Count this flight'}
                        >
                          {isManual ? '🗓️' : '✈️'}
                        </button>
                        )}
                        <div className="flex-1 min-w-0">
                          <div className="text-xs font-semibold text-slate-800">
                            {a.origin} → {a.destination}
                            {a.flightNumber && <span className="ml-1.5 font-normal text-slate-400">{a.flightNumber}</span>}
                            {a.confirmationNumber && <span className="ml-1.5 font-normal text-slate-300">· {a.confirmationNumber}</span>}
                          </div>
                          <div className="text-xs text-slate-400">
                            {a.date}
                            {verifiedActivityIds?.has(a.id) && bonusActivities.filter(item => item.linkedFlightId === a.id).every(item => verifiedActivityIds.has(item.id)) && <span className="ml-1.5 text-alaska-blue" role="img" aria-label="Verified by Alaska activity" title="Flight and any linked bonuses verified by Alaska activity">✓</span>}
                            {miles > 0 && ` · ${miles.toLocaleString()} mi`}
                            {a.manuallyFlown && <span> · Marked as flown</span>}
                            {isOverdue && <span className="ml-1.5 font-medium text-amber-600">· Overdue</span>}
                            {a.plannedAs && <span className="ml-1.5 text-green-600" title={`Matched to your manual ${a.plannedAs.origin} → ${a.plannedAs.destination} (${a.plannedAs.date})`}>✓</span>}
                            {isManual && isProjectionAwaitingMatch(a) && <span className="ml-1.5 font-medium text-amber-600">· Awaiting match</span>}
                            {!isCounted && (a.countsTowardStatus === false || !isManual) && <span className="ml-1.5 font-medium">· Not counting</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <div className="text-right">
                            {isManual ? (
                              <div className={`text-xs font-bold border border-dashed rounded px-1.5 py-0.5 ${isCounted ? 'text-alaska-blue border-alaska-blue/40' : 'text-slate-400 border-slate-300 line-through'}`}>
                                +{flightTotal.toLocaleString()} SP
                              </div>
                            ) : (
                              <>
                                <div className={`text-xs font-bold ${isCounted ? 'text-alaska-blue' : 'text-slate-400'}`}>+{flightTotal.toLocaleString()}</div>
                                <div className="text-xs text-slate-400">SP</div>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                      {a.possibleCancellation && (
                        <div
                          onClick={e => e.stopPropagation()}
                          className="mx-4 flex items-center justify-between bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5"
                        >
                          <span className="text-xs text-amber-700">⚠ Possibly cancelled</span>
                          <div className="flex items-center gap-3 ml-3 shrink-0">
                            <button
                              onClick={e => { e.stopPropagation(); deleteFlight(a); onCancellationResolved?.() }}
                              className="text-xs text-red-500 hover:text-red-700 font-medium"
                            >
                              Delete
                            </button>
                            <button
                              onClick={e => { e.stopPropagation(); onUpdate(a.id, { possibleCancellation: false }); onCancellationResolved?.() }}
                              className="text-xs text-amber-600 hover:text-amber-800 font-medium"
                            >
                              Dismiss
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                    )
                  })}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}

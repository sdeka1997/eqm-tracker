import { useState } from 'react'

function CreditStatus({ row, label }) {
  const verified = row?.result === 'Match' && row.status?.toLowerCase() === 'credited'
  return <div className="flex flex-wrap justify-between gap-2 text-xs text-slate-600">
    <span>{label} {verified && <span className="text-alaska-blue" title="Verified by Alaska activity">✓</span>}</span>
    <span>{row ? `Alaska ${row.points.toLocaleString()} · Tracker ${row.trackerPoints?.toLocaleString() ?? '—'} SP` : 'No base credit in saved CSV'}{row && !verified && ` · ${row.result}`}</span>
  </div>
}

function BonusLink({ row, flights, activities, onLink }) {
  const [flightId, setFlightId] = useState(row.linkedFlightId || '')
  const [existingId, setExistingId] = useState(row.trackerActivityId || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const candidates = activities.filter(item => item.type === 'misc'
    && item.statusPoints === row.points && Math.abs(Date.parse(item.date) - Date.parse(row.date)) <= 2 * 86400000)
  const needsExisting = !row.trackerActivityId && row.possibleDuplicate
  async function save(id) {
    setBusy(true)
    setError('')
    try { await onLink(row, id, existingId) } catch (error) { setError(error.message) } finally { setBusy(false) }
  }
  return <div className="space-y-2 pt-1">
    {needsExisting && <label className="block text-xs text-slate-600">Use existing bonus credit
      <select aria-label={`Existing credit for ${row.label}`} value={existingId} disabled={busy} onChange={event => {
          setExistingId(event.target.value)
          const existing = candidates.find(item => item.id === event.target.value)
          if (existing?.linkedFlightId) setFlightId(existing.linkedFlightId)
        }}
        className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-800">
        <option value="">Choose the existing credit to avoid a duplicate…</option>
        {candidates.map(item => <option key={item.id} value={item.id}>{item.date} · {item.description} · {item.statusPoints} SP</option>)}
      </select>
    </label>}
    <div className="flex flex-wrap gap-2">
      <select aria-label={`Flight for ${row.label}`} value={flightId} disabled={busy} onChange={event => setFlightId(event.target.value)}
        className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-800">
        <option value="">Choose flight…</option>
        {[...flights].sort((a, b) => Math.abs(Date.parse(a.date) - Date.parse(row.date)) - Math.abs(Date.parse(b.date) - Date.parse(row.date)))
          .map(flight => <option key={flight.id} value={flight.id}>{flight.date} · {flight.flightNumber || 'Flight'} · {flight.origin} → {flight.destination}</option>)}
      </select>
      <button type="button" disabled={busy || !flightId || needsExisting && !existingId}
        onClick={() => save(flightId)} className="rounded-lg bg-alaska-blue px-3 py-1.5 text-xs font-medium text-white disabled:opacity-40">
        {busy ? 'Saving…' : row.linkedFlightId ? 'Save bonus link' : 'Link to flight'}
      </button>
      {row.linkedFlightId && <button type="button" disabled={busy} onClick={() => save(null)} className="text-xs text-alaska-blue hover:underline">Unlink bonus</button>}
    </div>
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
  </div>
}

export default function FlightBonusAudit({ baseRows, bonusRows, missingBonuses, activities, onLink, mode = 'review' }) {
  const flights = activities.filter(item => item.type === 'flight')
  const ids = new Set([...baseRows.filter(row => row.result === 'Match').map(row => row.trackerFlightId),
    ...bonusRows.map(row => row.linkedFlightId), ...missingBonuses.map(item => item.linkedFlightId)].filter(Boolean))
  const unlinked = bonusRows.filter(row => !row.linkedFlightId)
  const renderGroup = id => {
      const flight = flights.find(item => item.id === id)
      if (!flight) return null
      const base = baseRows.find(row => row.trackerFlightId === id)
      const bonuses = bonusRows.filter(row => row.linkedFlightId === id)
      const ledgerBonuses = activities.filter(item => item.type === 'misc' && item.linkedFlightId === id)
      const missingCredits = ledgerBonuses.filter(item => !bonuses.some(row => row.trackerActivityId === item.id))
      return <div key={id} className="space-y-2 rounded-xl border border-slate-200 p-3">
        <p className="text-sm font-semibold text-slate-800">{flight.flightNumber || 'Flight'} · {flight.origin} → {flight.destination}<span className="ml-2 text-xs font-normal text-slate-500">{flight.date}</span></p>
        <CreditStatus row={base} label="Base SP" />
        {bonuses.map(row => <div key={row.id} className="space-y-1 border-t border-slate-100 pt-2">
          <CreditStatus row={row} label={row.label} />
          {mode !== 'confirmed' && onLink && <BonusLink row={row} flights={flights} activities={activities} onLink={onLink} />}
        </div>)}
        {missingCredits.map(item => <div key={item.id} className="text-xs text-amber-700">{item.description} · {item.statusPoints.toLocaleString()} SP · No matching credit in saved CSV</div>)}
        <p className="border-t border-slate-100 pt-2 text-right text-sm font-semibold text-slate-800">Total · {((flight.statusPoints || 0) + ledgerBonuses.reduce((sum, item) => sum + (item.statusPoints || 0), 0)).toLocaleString()} SP</p>
      </div>
  }
  const needsReview = id => {
    const base = baseRows.find(row => row.trackerFlightId === id)
    const bonuses = bonusRows.filter(row => row.linkedFlightId === id)
    return !base || base.result !== 'Match' || bonuses.some(row => row.result !== 'Match')
      || activities.some(item => item.type === 'misc' && item.linkedFlightId === id
        && !bonuses.some(row => row.trackerActivityId === item.id))
  }
  const attention = [...ids].filter(needsReview)
  const matched = [...ids].filter(id => !needsReview(id))
  return <div className="space-y-3">
    {mode === 'review' && unlinked.length > 0 && <div className="space-y-2">
      <p className="text-sm font-medium text-slate-800">Flight bonuses to link</p>
      <p className="text-xs text-slate-600">Choose the flight for each saved Alaska bonus. Existing credits move to Flights without changing your total; missing credits are added once.</p>
      {unlinked.map(row => <div key={row.id} className="space-y-2 rounded-xl border border-amber-200 p-3">
        <CreditStatus row={row} label={row.label} />
        <p className="text-xs text-slate-500">{row.date} · {row.points.toLocaleString()} bonus SP</p>
        {mode !== 'confirmed' && onLink && <BonusLink row={row} flights={flights} activities={activities} onLink={onLink} />}
      </div>)}
    </div>}
    {mode === 'review' ? attention.map(renderGroup) : matched.map(renderGroup)}
  </div>
}

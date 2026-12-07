import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { collection, query, where, onSnapshot, doc, getDoc, setDoc, getDocs, deleteDoc, writeBatch, runTransaction } from 'firebase/firestore'
import { db } from '../firebase'
import { useActivities } from '../hooks/useActivities'
import AppearanceToggle from './AppearanceToggle'
import TierProgress from './TierProgress'
import StatusPointAmounts from './StatusPointAmounts'
import CardStatementReview from './CardStatementReview'
import StatementImport from './StatementImport'
import FixData from './FixData'
import AlaskaReconciliation from './AlaskaReconciliation'
import FlightSetupModal from './FlightSetupModal'
import ActivityLog from './ActivityLog'
import FlightForm from './FlightForm'
import CardSpendForm from './CardSpendForm'
import GmailSync from './GmailSync'
import FlightyImport from './FlightyImport'
import PlaidSync from './PlaidSync'
import CardSpendSection from './CardSpendSection'
import MiscSection from './MiscSection'
import ReviewQueue from './ReviewQueue'
import { usePending } from '../hooks/usePending'
import { getCurrentTier, getNextTier, EARNING_METHODS, CURRENT_YEAR, projectionSnapshot, isFlight, isManualFlight } from '../utils/calculations'
import { archivedPlannedPurchases, statementPeriodType, unassignedBankImports } from '../utils/statementCoverage'
import DemoCardSync from './DemoCardSync'
import DemoGmailScan from './DemoGmailScan'
import DemoTour from './DemoTour'
import { gmailReplacement } from '../utils/gmailReview'

const EARNING_METHOD_KEY = 'atmos_earning_method'

export default function Dashboard({ user, calendarToken, onSignOut, onRefreshGmailToken }) {
  // Demo mode runs on in-memory sample data: no Firestore, Gmail or Plaid.
  const demo = !!user.isDemo
  // Every entry into the demo starts from fresh sample data, so it gets the tour too.
  const [tourOpen, setTourOpen] = useState(demo)
  const [tourEvents, setTourEvents] = useState({ confirmed: 0, gmailImported: 0, cancellationResolved: 0, cardSynced: 0 })
  // Flights the tour points at: the one just confirmed, and the one the demo Gmail scan flagged.
  const [lastConfirmed, setLastConfirmed] = useState(null)
  const [flaggedFlight, setFlaggedFlight] = useState(null)
  const [lastCardSync, setLastCardSync] = useState(null)
  const bumpTourEvent = (name) => setTourEvents(e => ({ ...e, [name]: e[name] + 1 }))

  const closeTour = () => setTourOpen(false)
  const [year, setYear] = useState(CURRENT_YEAR)
  const [showLivePoints, setShowLivePoints] = useState(true)
  const [modal, setModal] = useState(null)
  const [returnToAlaska, setReturnToAlaska] = useState(false)
  const [showProfileMenu, setShowProfileMenu] = useState(false)
  const [confirmDeleteAccount, setConfirmDeleteAccount] = useState(false)
  const [deletingAccount, setDeletingAccount] = useState(false)
  const profileMenuRef = useRef(null)
  const reviewQueueRef = useRef(null)
  const [earningMethod, setEarningMethod] = useState(
    () => localStorage.getItem(EARNING_METHOD_KEY) || 'distance'
  )
  const { activities, allActivities, records, cardMonths, statusBreakdown, loading, error, retryActivities, earnedPoints,
    livePoints, plannedPoints, totalPoints, addActivity, removeActivity, updateActivity, updateStatementProjection, loadPlaidLedger, importPlaidActivity,
    applyCorrections, restoreCorrections, saveStatementImport, undoStatementImport, saveCardAssignments, undoCardAssignments,
    correctCardPostingDate, unlinkArchivedCardProjection } = useActivities(user.uid, year)
  const unassignedImports = useMemo(() => unassignedBankImports(records), [records])
  const statementPeriods = useMemo(() => records.filter(record => record.type === statementPeriodType), [records])
  const archivedPurchases = useMemo(() => archivedPlannedPurchases(records)
    .filter(entry => entry.date?.startsWith(`${year}-`)), [records, year])

  const { pending, addPending, dismissPending } = usePending(user.uid)

  const prevPendingLengthRef = useRef(pending.length)
  useEffect(() => {
    if (prevPendingLengthRef.current === 0 && pending.length > 0) {
      reviewQueueRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
    prevPendingLengthRef.current = pending.length
  }, [pending.length])

  const [lastPoll, setLastPoll] = useState(null)
  useEffect(() => {
    if (demo) return
    getDoc(doc(db, 'users', user.uid)).then(snap => {
      if (snap.exists()) setLastPoll(snap.data().gmailLastPoll || null)
    })
  }, [user.uid])

  async function handlePollComplete(isoString) {
    setLastPoll(isoString)
    await setDoc(doc(db, 'users', user.uid), { gmailLastPoll: isoString }, { merge: true })
  }

  useEffect(() => {
    if (!showProfileMenu) return
    function handleClick(e) {
      if (profileMenuRef.current && !profileMenuRef.current.contains(e.target)) {
        setShowProfileMenu(false)
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [showProfileMenu])

  async function handleDeleteAccount() {
    setDeletingAccount(true)
    try {
      async function deleteCollection(path) {
        const snap = await getDocs(collection(db, path))
        if (snap.empty) return
        const batch = writeBatch(db)
        snap.docs.forEach(d => batch.delete(d.ref))
        await batch.commit()
      }
      await deleteCollection(`users/${user.uid}/activities`)
      await deleteCollection(`users/${user.uid}/pending`)
      await deleteDoc(doc(db, 'users', user.uid))
      localStorage.clear()
      onSignOut()
    } finally {
      setDeletingAccount(false)
    }
  }

  // Watch card connection state
  useEffect(() => {
    if (demo) return
    return onSnapshot(doc(db, 'users', user.uid), snap => {
      setPlaidConnected(!!snap.data()?.plaid?.accessToken)
      setStatementBackup(snap.data()?.cardStatementBackup ?? null)
      setStatementImportBackup(snap.data()?.statementImportBackup ?? null)
      setCardAssignmentBackup(snap.data()?.cardAssignmentBackup ?? null)
      setAlaskaBackup(snap.data()?.alaskaActivityBackup ?? null)
    })
  }, [user.uid])

  // Watch Plaid connection state
  const [plaidConnected, setPlaidConnected] = useState(false)
  const [statementBackup, setStatementBackup] = useState(undefined)
  const [statementImportBackup, setStatementImportBackup] = useState(undefined)
  const [cardAssignmentBackup, setCardAssignmentBackup] = useState(undefined)
  const [alaskaBackup, setAlaskaBackup] = useState(undefined)

  const cardCharges = allActivities.filter(a => a.type === 'card_spend')
  // Track all imported Flighty IDs across all years for deduplication
  const [allFlightyIds, setAllFlightyIds] = useState(new Set())
  useEffect(() => {
    if (demo) return
    const q = query(
      collection(db, 'users', user.uid, 'activities'),
      where('importedFrom', '==', 'flighty_csv'),
    )
    return onSnapshot(q, snap => {
      setAllFlightyIds(new Set(snap.docs.map(d => d.data().flightyId).filter(Boolean)))
    })
  }, [user.uid])

  // Track all confirmed Gmail activities for deduplication
  const [allGmailFlightKeys, setAllGmailFlightKeys] = useState(new Set())
  useEffect(() => {
    if (demo) return
    const q = query(
      collection(db, 'users', user.uid, 'activities'),
      where('importedFrom', '==', 'gmail_sync'),
    )
    return onSnapshot(q, snap => {
      setAllGmailFlightKeys(new Set(
        snap.docs.map(d => d.data()).filter(d => d.flightNumber && d.date).map(d => `${d.flightNumber}|${d.date}`)
      ))
    })
  }, [user.uid])

  // Track all confirmed activities by PNR across all years and sources (PNR → array, supports multi-leg).
  // Indexed by every code in confirmationNumbers so codeshare alternate PNRs also match.
  const [allActivitiesByPNR, setAllActivitiesByPNR] = useState(new Map())
  useEffect(() => {
    if (demo) return
    return onSnapshot(collection(db, 'users', user.uid, 'activities'), snap => {
      const byPNR = new Map()
      snap.docs.forEach(d => {
        const data = d.data()
        // Manual flights are projections, not bookings: leave them out so a
        // booking email with the same code still comes through for review and
        // gets flagged as a match, instead of being skipped as already confirmed.
        if (isManualFlight(data) || data.manuallyFlown) return
        const act = { ...data, id: d.id }
        const codes = new Set([
          data.confirmationNumber,
          ...(Array.isArray(data.confirmationNumbers) ? data.confirmationNumbers : []),
        ].filter(Boolean))
        codes.forEach(code => {
          const existing = byPNR.get(code) || []
          byPNR.set(code, [...existing, act])
        })
      })
      setAllActivitiesByPNR(byPNR)
    })
  }, [user.uid])

  // Segment map passed into Gmail sync for reminder detection and cancellation flagging
  const existingSegmentsByPNR = useMemo(() => {
    const map = new Map()
    allActivitiesByPNR.forEach((acts, pnr) => {
      map.set(pnr, acts.map(a => ({ origin: a.origin, destination: a.destination, date: a.date, flightNumber: a.flightNumber })))
    })
    return map
  }, [allActivitiesByPNR])

  const handleCancellation = useCallback(async (confirmationNumber) => {
    const acts = allActivitiesByPNR.get(confirmationNumber)
    if (acts) {
      for (const act of acts) await updateActivity(act.id, { possibleCancellation: true })
      return true
    }
    return false
  }, [allActivitiesByPNR, updateActivity])

  const displayedPoints = showLivePoints ? livePoints : earnedPoints
  const togglePointsLabel = showLivePoints ? 'Show statement-backed status points' : 'Show live status points'
  const currentTier = getCurrentTier(displayedPoints)

  useEffect(() => {
    if (!['reconciliation', 'card-review', 'statement-fix', 'card-csv-review'].includes(modal)) setReturnToAlaska(false)
    if (!modal) return
    const handler = (e) => { if (e.key === 'Escape') setModal(null) }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [modal])

  function handleEarningMethodChange(method) {
    setEarningMethod(method)
    localStorage.setItem(EARNING_METHOD_KEY, method)
  }

  async function handleConfirmPending({ replaceManualId, gmailReplacement: replacement, relatedGmailBooking, ...confirmed }) {
    // The review card's "Replace your manual flight" box was ticked: match them,
    // the same as picking this flight from the manual flight's edit screen.
    const manual = !replacement && replaceManualId && allActivities.find(a => a.id === replaceManualId)
    if (!replacement && replaceManualId && !manual) throw new Error('The flight changed. Open the review card again.')
    const data = { ...projectionSnapshot(confirmed), year: confirmed.year || year }
    if (replacement) {
      const target = doc(db, 'users', user.uid, 'activities', replacement.id)
      const pendingRef = doc(db, 'users', user.uid, 'pending', confirmed.id)
      await runTransaction(db, async transaction => {
        const [flight, queued] = await Promise.all([transaction.get(target), transaction.get(pendingRef)])
        const saved = flight.data()
        if (!queued.exists() || !saved || saved.alaskaFlightKey || saved.possibleCancellation
          || Object.entries(replacement).some(([field, expected]) => field !== 'id' && (saved[field] ?? null) !== expected)) {
          throw new Error('The saved flight changed. Review the itinerary again before replacing it.')
        }
        transaction.update(target, data)
        transaction.delete(pendingRef)
      })
    } else if (manual) {
      await updateActivity(manual.id, {
        ...data,
        ...(manual.alaskaFlightKey ? { statusPoints: manual.statusPoints } : {}),
        plannedAs: projectionSnapshot(manual),
        manuallyFlown: false,
      })
    } else {
      await addActivity(data)
    }
    if (!replacement) await dismissPending(confirmed.id)
    setLastConfirmed(confirmed)
    bumpTourEvent('confirmed')
  }


  return (
    <div className="min-h-screen bg-slate-100">
      {/* Header */}
      <header className="tracker-header bg-alaska-navy text-white">
        <div className="max-w-6xl mx-auto px-3 sm:px-4 py-4 flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-3">
            <span className="hidden text-xl sm:inline">✈️</span>
            <div className="min-w-0">
              <h1 className="font-bold text-lg leading-tight">Atmos Tracker</h1>
              <p className="hidden text-xs text-blue-200 leading-tight sm:block">Alaska Airlines Status Points</p>
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <select
              value={year}
              onChange={e => setYear(parseInt(e.target.value))}
              className="bg-white/10 border border-white/20 text-white text-sm rounded-lg px-2 py-1.5 focus:outline-none"
            >
              {[CURRENT_YEAR + 1, CURRENT_YEAR, CURRENT_YEAR - 1].map(y => (
                <option key={y} value={y} className="text-slate-800 bg-white">{y}</option>
              ))}
            </select>
            <AppearanceToggle />
            <div className="relative" ref={profileMenuRef}>
              <button
                type="button"
                aria-label="Profile"
                aria-expanded={showProfileMenu}
                className="relative flex h-8 w-8 items-center justify-center overflow-hidden rounded-full border-2 border-white/30 bg-white/20 text-sm font-bold"
                onClick={() => setShowProfileMenu(open => !open)}
              >
                <span aria-hidden="true">{user.displayName?.[0]?.toUpperCase() || '?'}</span>
                {user.photoURL && (
                  <img src={user.photoURL} alt="" className="absolute inset-0 h-full w-full object-cover"
                    onError={event => { event.currentTarget.hidden = true }} />
                )}
              </button>
              {showProfileMenu && (
                <div className="absolute right-0 top-10 bg-white rounded-xl shadow-lg border border-slate-100 py-1 w-44 z-50">
                  <div className="px-3 py-2 border-b border-slate-100">
                    <div className="text-xs font-medium text-slate-700 truncate">{user.displayName}</div>
                    <div className="text-xs text-slate-400 truncate">{user.email}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => { setShowProfileMenu(false); setModal('reconcile') }}
                    className="w-full text-left px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 transition-colors"
                  >
                    Reconcile activity
                  </button>
                  {!demo && unassignedImports.length > 0 && (
                    <button type="button" onClick={() => { setShowProfileMenu(false); setModal('fix-data') }}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm text-slate-600 transition-colors hover:bg-slate-50">
                      <span aria-hidden="true" className="text-amber-700">⚠</span>
                      Fix data
                    </button>
                  )}
                  <button
                    onClick={() => { setShowProfileMenu(false); onSignOut() }}
                    className="w-full text-left px-3 py-2 text-sm text-slate-600 hover:bg-slate-50 transition-colors"
                  >
                    {demo ? 'Exit demo' : 'Sign out'}
                  </button>
                  {!demo && (
                    <button
                      onClick={() => { setShowProfileMenu(false); setConfirmDeleteAccount(true) }}
                      className="w-full text-left px-3 py-2 text-sm text-red-500 hover:bg-red-50 transition-colors"
                    >
                      Delete account
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </header>

      {demo && (
        <div className="bg-amber-50 border-b border-amber-200">
          <div className="max-w-6xl mx-auto px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-sm">
            <p className="text-amber-800">
              <span className="font-semibold">Demo mode</span> — sample data, changes aren't saved. Add, edit, or confirm anything you like.
            </p>
            <div className="flex items-center gap-3">
              {!tourOpen && (
                <button
                  onClick={() => { setLastConfirmed(null); setFlaggedFlight(null); setLastCardSync(null); setTourOpen(true) }}
                  className="text-amber-700 hover:underline"
                >
                  Take the tour
                </button>
              )}
              <button onClick={onSignOut} className="text-amber-700 hover:underline">Exit demo</button>
            </div>
          </div>
        </div>
      )}

      <div className="max-w-6xl mx-auto px-4 py-6">
        {loading ? (
          <div role="status" aria-busy="true">
            <span className="sr-only">Loading activities</span>
            <div aria-hidden="true" className="grid gap-6 lg:grid-cols-5">
              {[
                [{ label: 'Status Points', height: 'h-36' }, { label: 'Flights', height: 'h-24' }],
                [{ label: 'Card Spend', height: 'h-24' }, { label: 'Miscellaneous', height: 'h-14' }],
              ].map((column, index) => (
                <div key={column[0].label} className={index === 0 ? 'space-y-6 lg:col-span-3' : 'space-y-6 lg:col-span-2'}>
                  {column.map(({ label, height }) => (
                    <div key={label} className="rounded-2xl border border-slate-100 bg-white p-5 shadow-sm">
                      <p className="font-semibold text-slate-800">{label}</p>
                      <div className={`mt-3 rounded-xl bg-slate-50 motion-safe:animate-pulse ${height}`} />
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </div>
        ) : error ? (
          <div role="alert" className="space-y-2 rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-700">
            <h2 className="font-semibold text-slate-800">Couldn’t load activities</h2>
            <p>{error}</p>
            <button type="button" onClick={retryActivities}
              className="rounded-lg border border-alaska-blue px-3 py-1.5 font-semibold text-alaska-blue hover:underline">
              Retry
            </button>
          </div>
        ) : (
        <div className="lg:grid lg:grid-cols-5 lg:gap-6 flex flex-col gap-6">

          {/* ── Left column (3/5) ── */}
          <div className="lg:col-span-3 flex flex-col gap-6">

            {/* Status summary + tier progress */}
            <div data-tour="points" className="bg-white rounded-2xl shadow-sm border border-slate-100 p-5 space-y-4">
              <div className="flex items-start justify-between">
                <div>
                  <button type="button" onClick={() => setShowLivePoints(value => !value)}
                    title={togglePointsLabel} aria-label={`${displayedPoints.toLocaleString()} SP. ${togglePointsLabel}`}
                    aria-describedby="dashboard-points-basis"
                    className="group rounded-lg text-left text-4xl font-black text-alaska-navy hover:text-alaska-blue focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-alaska-blue">
                    {displayedPoints.toLocaleString()} <span className="text-xl">SP</span>
                    <span aria-hidden="true" className="ml-2 align-middle text-lg text-slate-500 group-hover:text-alaska-blue">⇄</span>
                  </button>
                  <div className="mt-0.5 text-sm text-slate-500">
                    <span id="dashboard-points-basis" aria-live="polite">
                      {showLivePoints ? 'Live estimate' : 'Statement-backed estimate'} for {year}
                    </span>
                    {plannedPoints !== 0 && (
                      <span className="ml-1 text-slate-400">· {totalPoints.toLocaleString()} SP with planned</span>
                    )}
                  </div>
                </div>
                <div className="text-right">
                  {currentTier ? (
                    <div>
                      <div className="font-bold text-slate-800">{currentTier.name}</div>
                      <div className="text-xs text-slate-500">Estimated tier</div>
                    </div>
                  ) : (
                    <div className="font-medium text-slate-400 text-sm">No tier yet</div>
                  )}
                </div>
              </div>
              <TierProgress earnedPoints={earnedPoints} livePoints={livePoints} plannedPoints={plannedPoints} displayedPoints={displayedPoints} />
              {(() => {
                const rows = [
                  { label: 'Flights', ...statusBreakdown.flights },
                  { label: 'Card Spend', ...statusBreakdown.card, earned: statusBreakdown.card.earned - statusBreakdown.card.live },
                  { label: 'Miscellaneous', ...statusBreakdown.misc },
                ].filter(r => r.earned !== 0 || r.live || r.planned !== 0)

                if (rows.length === 0) return null
                return (
                  <div className="border-t border-slate-100 pt-3 space-y-1.5">
                    {rows.map(r => (
                      <div key={r.label} className="flex items-center justify-between gap-2 text-xs">
                        <span className="text-slate-400">{r.label}</span>
                        <StatusPointAmounts earned={r.earned} live={r.live} planned={r.planned} />
                      </div>
                    ))}
                  </div>
                )
              })()}
            </div>


            {/* Review queue — mobile only (desktop renders in right column) */}
            {pending.length > 0 && (
              <div className="lg:hidden" ref={reviewQueueRef} data-tour="queue">
                <ReviewQueue
                  pending={pending}
                  activities={allActivities}
                  earningMethod={earningMethod}
                  onConfirm={handleConfirmPending}
                  onSkip={dismissPending}
                  allowDiscard={!demo}
                />
              </div>
            )}

            {/* Flights */}
            <div data-tour="flights" className="bg-white rounded-2xl shadow-sm border border-slate-100 p-5">
              <div className="mb-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <h2 className="font-semibold text-slate-800">Flights</h2>
                    <button onClick={() => setModal('flight')} className="text-xs text-alaska-blue hover:underline font-medium">+ Add</button>
                  </div>
                  {activities.filter(a => isFlight(a)).length > 0 && (
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={() => setModal('flighty')}
                        className="text-xs border border-slate-200 text-slate-500 hover:border-alaska-teal hover:text-alaska-teal px-2.5 py-0.5 rounded-full transition-colors"
                      >
                        ✈ Flighty
                      </button>
                      <button
                        data-tour="gmail"
                        onClick={() => setModal('calendar')}
                        className="text-xs border border-slate-200 text-slate-500 hover:border-alaska-teal hover:text-alaska-teal px-2.5 py-0.5 rounded-full transition-colors"
                      >
                        📧 Gmail
                      </button>
                    </div>
                  )}
                </div>
                <div className="flex items-center justify-between mt-1">
                  {activities.filter(a => isFlight(a)).length > 0 ? (
                    <p className="text-xs text-slate-400">
                      {activities.filter(a => isFlight(a)).length} flights
                    </p>
                  ) : <span />}
                </div>
              </div>
              {activities.filter(a => isFlight(a)).length === 0 ? (
                <div className="text-center py-8 space-y-3">
                  <p className="text-sm text-slate-400">No flights yet</p>
                  <button
                    onClick={() => setModal('setup')}
                    className="bg-alaska-teal hover:bg-teal-700 text-white px-5 py-2.5 rounded-xl text-sm font-semibold transition-colors"
                  >
                    Set up flights
                  </button>
                </div>
              ) : (
                <ActivityLog
                  activities={activities}
                  earningMethod={earningMethod}
                  onAdd={addActivity}
                  onDelete={removeActivity}
                  onUpdate={updateActivity}
                  onCancellationResolved={() => bumpTourEvent('cancellationResolved')}
                />
              )}
            </div>
          </div>

          {/* ── Right column (2/5) ── */}
          <div className="lg:col-span-2 flex flex-col gap-6">


            {/* Review queue — desktop only (mobile renders above flights) */}
            {pending.length > 0 && (
              <div className="hidden lg:block" data-tour="queue">
                <ReviewQueue
                  pending={pending}
                  activities={allActivities}
                  earningMethod={earningMethod}
                  onConfirm={handleConfirmPending}
                  onSkip={dismissPending}
                  allowDiscard={!demo}
                />
              </div>
            )}

            {/* Card spend */}
            <div data-tour="card">
            <CardSpendSection months={cardMonths} year={year} cardCharges={cardCharges.filter(activity => !activity.excludedFromCardPoints)}
              archivedPurchases={archivedPurchases} onUnlinkArchived={unlinkArchivedCardProjection}
              onAdd={addActivity} onDelete={removeActivity} onUpdate={updateActivity} onCorrectDate={correctCardPostingDate}
              onStatementProjection={updateStatementProjection} onAddManual={() => setModal('card')}
              onSync={() => setModal('plaid')} cardConnected={plaidConnected} />
            </div>
            <MiscSection activities={activities} onAdd={addActivity} onUpdate={updateActivity} onDelete={removeActivity} />



          </div>
        </div>
        )}
      </div>

      {/* Flight setup modal */}
      {modal === 'setup' && (
        <FlightSetupModal
          onSelect={choice => setModal(choice)}
          onClose={() => setModal(null)}
        />
      )}

      {/* Modal */}
      {modal && modal !== 'setup' && (
        <div data-modal className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-end sm:items-center justify-center p-4" onClick={() => setModal(null)}>
          <div className={`bg-white rounded-2xl shadow-2xl w-full max-h-[90vh] overflow-y-auto ${['reconciliation', 'card-review', 'card-csv-review', 'fix-data', 'statement-fix'].includes(modal) ? 'max-w-2xl' : 'max-w-md'}`} onClick={e => e.stopPropagation()}>
            <div className="sticky top-0 z-10 flex items-center gap-3 border-b border-slate-100 bg-white px-5 py-3">
              {['reconciliation', 'card-review', 'card-csv-review', 'fix-data', 'statement-fix'].includes(modal) && (
                <button type="button" aria-label="Back" onClick={() => {
                  if (modal === 'fix-data') { setModal(null); setShowProfileMenu(true) }
                  else if (modal === 'card-review' && returnToAlaska) { setModal('reconciliation'); setReturnToAlaska(false) }
                  else setModal(['card-csv-review', 'statement-fix'].includes(modal) ? 'card-review' : 'reconcile')
                }}
                  className="-ml-2 grid h-9 w-9 shrink-0 place-items-center rounded-lg text-xl text-slate-600 hover:bg-slate-50">
                  <span aria-hidden="true">←</span>
                </button>
              )}
              <h2 className="flex-1 font-semibold text-slate-800">
                {modal === 'flight'     && '✈️ Add Flight'}
                {modal === 'card'       && '💳 Card Spend'}
                {modal === 'plaid'      && '💳 Sync Atmos Card'}
                {modal === 'calendar'   && '📧 Sync from Gmail'}
                {modal === 'flighty'    && '✈️ Import Flighty CSV'}
                {modal === 'reconcile' && 'Reconcile activity'}
                {modal === 'reconciliation' && 'Reconcile with Alaska'}
                {modal === 'card-review' && 'Import bank statements'}
                {modal === 'card-csv-review' && 'Review statement CSV'}
                {['fix-data', 'statement-fix'].includes(modal) && 'Fix data'}
              </h2>
              <button type="button" aria-label="Close dialog" onClick={() => setModal(null)}
                className="grid h-9 w-9 shrink-0 place-items-center rounded-lg text-2xl text-slate-500 hover:bg-slate-50">×</button>
            </div>
            <div className="p-5">
              {modal === 'reconcile' && (
                <div className="space-y-3">
                  <button type="button" onClick={() => setModal('reconciliation')}
                    className="w-full rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50">
                    <span className="block font-medium text-slate-800">Alaska Points Activity</span>
                    <span className="block text-sm text-slate-600">Compare credited status points using your Alaska CSV.</span>
                  </button>
                  {!demo && (
                    <button type="button" onClick={() => setModal('card-review')}
                      className="w-full rounded-xl border border-slate-200 p-3 text-left hover:bg-slate-50">
                      <span className="block font-medium text-slate-800">Bank of America statements</span>
                      <span className="block text-sm text-slate-600">Use statement charges for the dates they cover.</span>
                    </button>
                  )}
                </div>
              )}
              {(modal === 'reconciliation' || returnToAlaska) && (
                <div hidden={modal !== 'reconciliation'}>
                  <AlaskaReconciliation activities={allActivities} statementPeriods={statementPeriods} year={year} demo={demo} backup={demo ? null : alaskaBackup}
                    onApply={(changes, id) => applyCorrections(changes, id, 'alaskaActivityBackup')}
                    onRestore={id => restoreCorrections(id, 'alaskaActivityBackup')}
                    onCorrectDate={correctCardPostingDate}
                    onImportStatements={demo ? undefined : () => { setReturnToAlaska(true); setModal('card-review') }} />
                </div>
              )}
              {['card-review', 'statement-fix'].includes(modal) && (
                <StatementImport records={records} year={year} backup={statementImportBackup}
                  onSave={saveStatementImport} onUndo={undoStatementImport} onLegacyReview={() => setModal('card-csv-review')}
                  fixing={modal === 'statement-fix'} onFixData={() => setModal('statement-fix')} onBackToImport={() => setModal('card-review')}
                  cardAssignmentBackup={cardAssignmentBackup} onAssignCards={saveCardAssignments} onUndoCardAssignment={undoCardAssignments} />
              )}
              {modal === 'fix-data' && (
                <FixData records={records} entries={unassignedImports} year={year} backup={cardAssignmentBackup}
                  onSave={saveCardAssignments} onUndo={undoCardAssignments} onIdentifyCard={() => setModal('card-review')} />
              )}
              {modal === 'card-csv-review' && (
                <CardStatementReview activities={allActivities} year={year} backup={statementBackup} csvOnly
                  onApply={(changes, id) => applyCorrections(changes, id, 'cardStatementBackup')}
                  onRestore={id => restoreCorrections(id, 'cardStatementBackup')} onClose={() => setModal(null)} />
              )}
              {modal === 'flight' && (
                <FlightForm
                  onSubmit={async data => { await addActivity(data); setModal(null) }}
                  earningMethod={earningMethod}
                  onCancel={() => setModal(null)}
                />
              )}
              {modal === 'card' && (
                <CardSpendForm
                  onSubmit={addActivity}
                  onCancel={() => setModal(null)}
                  onDone={() => setModal(null)}
                />
              )}
              {demo && modal === 'plaid' && (
                <DemoCardSync
                  activities={activities}
                  onAddActivity={addActivity}
                  onSynced={result => { setLastCardSync(result); bumpTourEvent('cardSynced') }}
                  onClose={() => setModal(null)}
                />
              )}
              {demo && modal === 'calendar' && (
                <DemoGmailScan
                  knownPNRs={new Set([...pending, ...activities].map(a => a.confirmationNumber).filter(Boolean))}
                  flights={activities}
                  onAddPending={data => addPending(data)}
                  onFlagCancellation={flight => updateActivity(flight.id, { possibleCancellation: true })}
                  onImported={({ flagged }) => { setFlaggedFlight(flagged); bumpTourEvent('gmailImported') }}
                  onClose={() => setModal(null)}
                />
              )}
              {!demo && modal === 'plaid' && (
                <PlaidSync
                  uid={user.uid}
                  cardCharges={records.filter(activity => activity.type === 'card_spend')}
                  statementBackup={statementBackup}
                  loadLedger={loadPlaidLedger}
                  onAddActivity={importPlaidActivity}
                  onCorrectDate={correctCardPostingDate}
                  onCancel={() => setModal(null)}
                />
              )}
              {!demo && modal === 'calendar' && (
                <GmailSync
                  uid={user.uid}
                  accessToken={calendarToken}
                  earningMethod={earningMethod}
                  onAddPending={async (data) => {
                    const { replacement, related, unchanged } = gmailReplacement(data, allActivitiesByPNR)
                    if (unchanged) return false
                    if (related) {
                      return addPending({
                        ...data, relatedGmailBooking: true,
                        ...(replacement ? { gmailReplacement: replacement } : {}),
                      })
                    }
                    return addPending(data, {
                      existingFlightKeys: allGmailFlightKeys,
                      existingPNRs: new Set(allActivitiesByPNR.keys()),
                    })
                  }}
                  onFlagCancellation={handleCancellation}
                  existingSegmentsByPNR={existingSegmentsByPNR}
                  onCancel={() => setModal(null)}
                  onRefreshToken={onRefreshGmailToken}
                  userName={user.displayName}
                  lastPoll={lastPoll}
                  onPollComplete={handlePollComplete}
                />
              )}
              {modal === 'flighty' && (
                  <FlightyImport
                    earningMethod={earningMethod}
                    onAddPending={(data) => addPending(data, { existingFlightyIds: allFlightyIds })}
                    onCancel={() => setModal(null)}
                  />
                )}
            </div>
          </div>
        </div>
      )}

      {demo && tourOpen && (
        <DemoTour
          events={tourEvents}
          context={{ earnedPoints, livePoints, totalPoints, lastConfirmed, flaggedFlight, lastCardSync, pendingCount: pending.length }}
          onClose={closeTour}
        />
      )}

      {/* Delete account confirmation */}
      {confirmDeleteAccount && (
        <div data-modal className="fixed inset-0 bg-black/40 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={() => setConfirmDeleteAccount(false)}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm" onClick={e => e.stopPropagation()}>
            <div className="p-5">
              <h3 className="font-semibold text-slate-800 mb-1">Delete your account?</h3>
              <p className="text-sm text-slate-500">
                This will permanently delete all your flights, card spend, and miscellaneous entries. This cannot be undone.
              </p>
            </div>
            <div className="flex border-t border-slate-100">
              <button
                onClick={() => setConfirmDeleteAccount(false)}
                className="flex-1 py-3 text-sm text-slate-500 hover:bg-slate-50 rounded-bl-2xl transition-colors font-medium"
              >
                Cancel
              </button>
              <div className="w-px bg-slate-100" />
              <button
                onClick={handleDeleteAccount}
                disabled={deletingAccount}
                className="flex-1 py-3 text-sm text-red-500 hover:bg-red-50 rounded-br-2xl transition-colors font-semibold disabled:opacity-40"
              >
                {deletingAccount ? 'Deleting…' : 'Delete everything'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  )
}

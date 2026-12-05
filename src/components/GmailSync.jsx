import { useState, useEffect, useRef, useId } from 'react'
import { doc, getDoc, setDoc } from 'firebase/firestore'
import { db } from '../firebase'
import { syncFlightsFromGmail } from '../utils/gmailSync'
import Spinner from './Spinner'

function timeAgo(isoString) {
  if (!isoString) return null
  const diff = Date.now() - new Date(isoString).getTime()
  const mins = Math.floor(diff / 60000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

export default function GmailSync({ uid, accessToken, earningMethod, onAddPending, onFlagCancellation, existingSegmentsByPNR, onCancel, onRefreshToken, userName, lastPoll, onPollComplete }) {
  const [state, setState] = useState('idle')
  const [errorMsg, setErrorMsg] = useState('')
  const [tokenExpired, setTokenExpired] = useState(false)
  const [progress, setProgress] = useState({ step: '', current: 0, total: 0 })
  const progressRef = useRef({ step: '' })
  const [summary, setSummary] = useState({ added: 0, cancelled: 0, failedBatches: [] })
  const [debugLog, setDebugLog] = useState([])
  const [debugOpen, setDebugOpen] = useState(false)
  const [retryingId, setRetryingId] = useState(null)
  const [retryFeedback, setRetryFeedback] = useState({})
  const retryInProgress = useRef(false)
  const hostname = window.location.hostname
  const showDebug = hostname === 'localhost' || hostname === '127.0.0.1'
    || import.meta.env.VITE_VERCEL_ENV === 'preview'
    || /^eqm-tracker-git-[a-z0-9-]+-sdeka1997s-projects\.vercel\.app$/.test(hostname)
  const [currentToken, setCurrentToken] = useState(accessToken)
  const [geminiKey, setGeminiKey] = useState('')
  const [geminiKeyInput, setGeminiKeyInput] = useState('')
  const [keyLoading, setKeyLoading] = useState(true)

  useEffect(() => {
    getDoc(doc(db, 'users', uid)).then(snap => {
      if (snap.exists() && snap.data().geminiKey) setGeminiKey(snap.data().geminiKey)
      setKeyLoading(false)
    })
  }, [uid])

  const defaultSinceDate = lastPoll
    ? new Date(new Date(lastPoll).getTime() - 86400000).toISOString().slice(0, 10)
    : new Date(Date.now() - 21 * 86400000).toISOString().slice(0, 10)
  const [customRange, setCustomRange] = useState(null)
  const [showRange, setShowRange] = useState(false)
  const rangeId = useId()
  const lastScanRange = useRef(null)
  // Built by hand: toLocaleDateString('en-CA') isn't reliably YYYY-MM-DD across browsers.
  const now = new Date()
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`

  const range = customRange ?? { sinceDate: defaultSinceDate, untilDate: today }
  const validRange = !!range.sinceDate && !!range.untilDate
    && range.sinceDate <= range.untilDate && range.untilDate <= today
  const [testResult, setTestResult] = useState('')

  async function saveGeminiKey() {
    const key = geminiKeyInput.trim()
    if (!key) return
    await setDoc(doc(db, 'users', uid), { geminiKey: key }, { merge: true })
    setGeminiKey(key)
    setGeminiKeyInput('')
    setTestResult('')
  }

  async function testGeminiKey() {
    const key = (geminiKeyInput.trim() || geminiKey)
    if (!key) return
    setTestResult('Testing…')
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${key}`
      )
      const data = await res.json()
      if (!res.ok) {
        setTestResult(`Error: ${data?.error?.message || res.statusText}`)
        return
      }
      const models = (data.models || [])
        .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
        .map(m => m.name.replace('models/', ''))
      setTestResult(models.length ? `Available: ${models.join(', ')}` : 'No generateContent models found')
    } catch (e) {
      setTestResult(`Error: ${e.message}`)
    }
  }

  async function runSync(token, scanRange = null) {
    lastScanRange.current = scanRange
    setState('loading')
    setErrorMsg('')
    setTokenExpired(false)

    try {
      const { results, debugLog: log, failedBatches = [] } = await syncFlightsFromGmail(token, geminiKey, {
        earningMethod,
        onProgress: p => { progressRef.current = p; setProgress(p) },
        userName,
        sinceDate: scanRange?.sinceDate ?? defaultSinceDate,
        untilDate: scanRange?.untilDate,
        existingSegmentsByPNR,
      })
      setDebugLog(log)

      let added = 0, cancelled = 0
      for (const item of results) {
        if (item.type === 'cancellation') {
          const flagged = await onFlagCancellation?.(item.confirmationNumber)
          if (flagged) cancelled++
        } else {
          // Count documents actually written, not results emitted — addPending
          // returns false when a segment is deduplicated away.
          if (await onAddPending(item)) added++
        }
      }

      // A backfill only covers its selected dates. Keep the regular cursor so
      // the next automatic sync still scans from its previous checkpoint.
      if (failedBatches.length === 0 && !scanRange) {
        await onPollComplete(new Date().toISOString())
      }
      setSummary({ added, cancelled, failedBatches })
      setState('done')
    } catch (err) {
      if (err.message?.includes('401')) {
        setTokenExpired(true)
        setState('error')
      } else {
        const where = progressRef.current.step ? ` (during: ${progressRef.current.step})` : ''
        setErrorMsg(`${err.message || 'Something went wrong.'}${where}`)
        setState('error')
      }
    }
  }

  async function handleReconnect() {
    const newToken = await onRefreshToken?.()
    if (newToken) {
      setCurrentToken(newToken)
      runSync(newToken, lastScanRange.current)
    }
  }

  async function retryEmail(entry, reconnect = false) {
    if (retryInProgress.current) return
    retryInProgress.current = true
    const id = entry.messageId
    setRetryingId(id)
    setRetryFeedback(current => ({ ...current, [id]: null }))
    try {
      const token = reconnect ? await onRefreshToken?.() : currentToken
      if (!token) throw new Error('Gmail API error 401: Gmail access is required.')
      if (reconnect) setCurrentToken(token)
      const attempt = await syncFlightsFromGmail(token, geminiKey, {
        retryMessageId: id, earningMethod, userName, existingSegmentsByPNR,
      })
      const updatedEntry = attempt.debugLog[0]
      if (attempt.failedBatches.length) throw new Error(attempt.failedBatches[0].message)
      const cancelledCodes = new Set(debugLog.filter(item => item.cancelled)
        .flatMap(item => item.confirmationNumbers || [item.confirmationNumber]).filter(Boolean))
      let added = 0
      let suppressed = false
      for (const flight of attempt.results) {
        if (flight.type !== 'flight') continue
        if (flight.confirmationNumbers.some(code => cancelledCodes.has(code))) {
          suppressed = true
          continue
        }
        if (await onAddPending(flight)) added++
      }
      const feedback = added ? `${added} flight${added === 1 ? '' : 's'} added to the review queue.`
        : suppressed ? 'A cancellation in this scan matches the reservation. No flights were added.'
        : attempt.results.some(item => item.type === 'flight') ? 'These flights are already in the tracker or review queue.'
        : updatedEntry?.detail || 'No flight segments found on retry.'
      if (updatedEntry) setDebugLog(current => current.map(item => item.messageId === id ? {
        ...updatedEntry,
        disposition: suppressed ? 'cancelled_suppressed' : updatedEntry.disposition,
        detail: feedback,
      } : item))
      setSummary(current => ({ ...current, added: current.added + added }))
      setRetryFeedback(current => ({ ...current, [id]: { message: feedback } }))
    } catch (error) {
      const reconnect = error.message?.startsWith('Gmail API error 401:')
      setRetryFeedback(current => ({ ...current, [id]: {
        message: reconnect ? 'Gmail access expired. Reconnect to retry this email.' : error.message,
        error: true, reconnect,
      } }))
    } finally {
      retryInProgress.current = false
      setRetryingId(null)
    }
  }

  if (!accessToken) {
    return (
      <div className="space-y-4">
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
          <p className="text-sm font-medium text-amber-800">Gmail access required</p>
          <p className="text-xs text-amber-700 mt-1">Click below to reconnect and retry.</p>
        </div>
        <div className="flex gap-2">
          <button onClick={onCancel} className="flex-1 border border-slate-200 text-slate-600 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-50">Cancel</button>
          <button onClick={handleReconnect} className="flex-1 bg-alaska-teal hover:bg-teal-700 text-white py-2.5 rounded-xl text-sm font-semibold">Reconnect Gmail</button>
        </div>
      </div>
    )
  }

  if (state === 'idle') {
    if (keyLoading) return <div className="py-8 flex justify-center"><Spinner /></div>
    return (
      <div className="space-y-4">
        {!geminiKey ? (
          <div className="space-y-3">
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-1">
              <p className="font-semibold">Gemini API key required</p>
              <p>Get a free key at <span className="font-mono">aistudio.google.com</span> → Get API key. No billing needed.</p>
            </div>
            <input
              type="password"
              value={geminiKeyInput}
              onChange={e => setGeminiKeyInput(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && saveGeminiKey()}
              placeholder="AIza..."
              className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-alaska-blue font-mono"
            />
            <div className="flex gap-2">
              <button onClick={onCancel} className="flex-1 border border-slate-200 text-slate-600 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-50">
                Cancel
              </button>
              <button onClick={testGeminiKey} disabled={!geminiKeyInput.trim()} className="flex-1 border border-alaska-blue text-alaska-blue py-2.5 rounded-xl text-sm font-semibold disabled:opacity-40 hover:bg-alaska-blue/5">
                Test Key
              </button>
              <button onClick={saveGeminiKey} disabled={!geminiKeyInput.trim()} className="flex-1 bg-alaska-teal hover:bg-teal-700 text-white py-2.5 rounded-xl text-sm font-semibold disabled:opacity-40">
                Save
              </button>
            </div>
            {testResult && (
              <p className="text-xs text-slate-500 bg-slate-50 rounded-lg px-3 py-2 break-all">{testResult}</p>
            )}
          </div>
        ) : (
          <>
            <div className="bg-slate-50 rounded-xl p-4 text-sm text-slate-600 space-y-1.5">
              <p className="font-semibold text-slate-800">What this does</p>
              <p>Searches Gmail for new flight emails since your last poll, extracts flight details using Gemini AI, and adds them to your review queue.</p>
              <p className="text-xs text-slate-400">
                {lastPoll ? `Last polled ${timeAgo(lastPoll)}` : 'First poll'} · Searching from{' '}
                <button type="button" aria-expanded={showRange} aria-controls={rangeId}
                  onClick={() => setShowRange(open => !open)}
                  className="underline decoration-dashed underline-offset-2 hover:text-alaska-blue"
                  title="Open custom sync range">{defaultSinceDate}</button>
              </p>
            </div>
            {showRange && (
              <fieldset id={rangeId} className="space-y-3 rounded-xl border border-slate-200 px-3 pb-3 text-sm text-slate-700">
                <legend className="px-1 text-xs font-semibold">Developer tools · Custom sync range</legend>
                <div className="flex flex-wrap gap-3">
                  <label className="space-y-1">
                    <span className="block text-xs font-medium">Start date</span>
                    <input type="date" value={range.sinceDate} max={range.untilDate || today}
                      onChange={event => setCustomRange({ ...range, sinceDate: event.target.value })}
                      className="block rounded-lg border border-slate-200 px-2 py-1.5" />
                  </label>
                  <label className="space-y-1">
                    <span className="block text-xs font-medium">End date</span>
                    <input type="date" value={range.untilDate} min={range.sinceDate} max={today}
                      onChange={event => setCustomRange({ ...range, untilDate: event.target.value })}
                      className="block rounded-lg border border-slate-200 px-2 py-1.5" />
                  </label>
                </div>
                {!validRange && <p role="alert" className="text-xs text-red-700">Choose a start and end date in order, through today.</p>}
                <button type="button" disabled={!validRange} onClick={() => runSync(currentToken, range)}
                  className="rounded-lg border border-alaska-blue px-3 py-1.5 text-xs font-semibold text-alaska-blue disabled:opacity-40">
                  Sync selected range
                </button>
              </fieldset>
            )}
            <div className="flex items-center justify-between text-xs text-slate-400">
              <span>Gemini key saved</span>
              <div className="flex gap-3">
                <button onClick={testGeminiKey} className="hover:text-alaska-blue">Test key</button>
                <button onClick={async () => { await setDoc(doc(db, 'users', uid), { geminiKey: null }, { merge: true }); setGeminiKey(''); setTestResult('') }} className="hover:text-red-400">Remove</button>
              </div>
            </div>
            {testResult && (
              <p className="text-xs text-slate-500 bg-slate-50 rounded-lg px-3 py-2 break-all">{testResult}</p>
            )}
            <div className="flex gap-2">
              <button onClick={onCancel} className="flex-1 border border-slate-200 text-slate-600 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-50">
                Cancel
              </button>
              <button onClick={() => runSync(currentToken)} className="flex-1 bg-alaska-teal hover:bg-teal-700 text-white py-2.5 rounded-xl text-sm font-semibold transition-colors">
                Sync from Gmail
              </button>
            </div>
          </>
        )}
      </div>
    )
  }

  if (state === 'loading') {
    return (
      <div className="text-center py-8 space-y-3">
        <Spinner color="teal" className="mx-auto" />
        <p className="text-sm font-medium text-slate-700">{progress.step}</p>
        {progress.total > 0 && (
          <div className="max-w-xs mx-auto">
            <div className="w-full bg-slate-100 rounded-full h-1.5">
              <div
                className="bg-alaska-teal h-1.5 rounded-full transition-all duration-200"
                style={{ width: `${Math.round((progress.current / progress.total) * 100)}%` }}
              />
            </div>
            <p className="text-xs text-slate-400 mt-1">{progress.current} / {progress.total}</p>
          </div>
        )}
      </div>
    )
  }

  if (state === 'error') {
    if (tokenExpired) {
      return (
        <div className="space-y-4">
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
            <p className="text-sm font-medium text-amber-800">Gmail access expired</p>
            <p className="text-xs text-amber-700 mt-1">Click below to reconnect and retry.</p>
          </div>
          <div className="flex gap-2">
            <button onClick={onCancel} className="flex-1 border border-slate-200 text-slate-600 py-2.5 rounded-xl text-sm font-medium hover:bg-slate-50">Cancel</button>
            <button onClick={handleReconnect} className="flex-1 bg-alaska-teal hover:bg-teal-700 text-white py-2.5 rounded-xl text-sm font-semibold">Reconnect Gmail</button>
          </div>
        </div>
      )
    }
    return (
      <div className="space-y-4">
        <div className="bg-red-50 border border-red-200 rounded-xl p-4">
          <p className="text-sm text-red-700">{errorMsg}</p>
        </div>
        <button onClick={onCancel} className="w-full border border-slate-200 text-slate-600 py-2.5 rounded-xl text-sm font-medium">
          Close
        </button>
      </div>
    )
  }

  if (state === 'done') {
    const dispositionStyle = {
      added:               'bg-green-100 text-green-800',
      cancellation:        'bg-amber-100 text-amber-800',
      cancelled_suppressed:'bg-red-100 text-red-700',
      pnr_dedup:           'bg-slate-100 text-slate-500',
      pnr_merge:           'bg-blue-50 text-blue-600',
      no_segments:         'bg-slate-100 text-slate-500',
      reminder:            'bg-blue-50 text-blue-600',
      reminder_orphan:     'bg-blue-50 text-blue-600',
      not_booking:         'bg-slate-100 text-slate-500',
      flight_dedup:        'bg-slate-100 text-slate-500',
      batch_failed:        'bg-red-100 text-red-700',
    }
    const dispositionLabel = {
      added:               'Added',
      cancellation:        'Cancellation',
      cancelled_suppressed:'Suppressed (cancelled)',
      pnr_dedup:           'Skipped (duplicate PNR)',
      pnr_merge:           'Merged',
      no_segments:         'Skipped (no flights)',
      reminder:            'Skipped (already confirmed)',
      reminder_orphan:     'Skipped (check-in / reminder)',
      not_booking:         'Skipped (not a booking)',
      flight_dedup:        'Skipped (duplicate flight)',
      batch_failed:        'Not read (Gemini error)',
    }
    return (
      <div className="space-y-4">
        <div className="text-center py-4 space-y-2">
          <div className="text-4xl mb-3">📋</div>
          <p className="font-semibold text-slate-800">{summary.added} flight{summary.added !== 1 ? 's' : ''} added to review queue</p>
          {summary.cancelled > 0 && (
            <p className="text-sm text-amber-600">{summary.cancelled} flagged as possibly cancelled</p>
          )}
          <p className="text-sm text-slate-500">Review and confirm each one on your dashboard</p>
        </div>
        {summary.failedBatches?.length > 0 && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-sm text-amber-800 space-y-1">
            <p className="font-semibold">
              {summary.failedBatches.reduce((n, b) => n + b.emailCount, 0)} emails could not be read
            </p>
            <p className="text-xs">
              Gemini failed on {summary.failedBatches.length} of {summary.failedBatches[0].batchTotal} batches.
              Your last-polled date was left unchanged, so running the sync again will retry them.
            </p>
            <p className="text-xs text-amber-700/80 break-words">{summary.failedBatches[0].message}</p>
          </div>
        )}
        {showDebug && debugLog.length > 0 && (
          <div className="border border-slate-200 rounded-xl overflow-hidden text-xs">
            <button
              onClick={() => setDebugOpen(o => !o)}
              className="w-full flex items-center justify-between px-3 py-2 bg-slate-50 text-slate-600 font-medium hover:bg-slate-100"
            >
              <span>Debug — {debugLog.length} emails processed</span>
              <span>{debugOpen ? '▲' : '▼'}</span>
            </button>
            {debugOpen && (
              <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
                {debugLog.map((entry, i) => (
                  <div key={entry.messageId || i} className="px-3 py-2 space-y-0.5">
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-slate-700 font-medium truncate flex-1" title={entry.subject}>{entry.subject}</span>
                      <span className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-semibold ${dispositionStyle[entry.disposition] || 'bg-slate-100 text-slate-500'}`}>
                        {dispositionLabel[entry.disposition] || entry.disposition}
                      </span>
                    </div>
                    <div className="text-slate-400 truncate">{entry.from} · {entry.date}{entry.emailKind && entry.emailKind !== 'other' ? ` · ${entry.emailKind}` : ''}{entry.confirmationNumber ? ` · PNR: ${entry.confirmationNumber}` : ''}</div>
                    {entry.detail && !retryFeedback[entry.messageId] && <div className="text-slate-500">{entry.detail}</div>}
                    {retryFeedback[entry.messageId] && (
                      <p role="status" className={retryFeedback[entry.messageId].error ? 'text-red-700' : 'text-slate-600'}>
                        {retryFeedback[entry.messageId].message}
                      </p>
                    )}
                    {entry.messageId && !entry.cancelled && ['no_segments', 'not_booking', 'batch_failed'].includes(entry.disposition) && (
                      <button type="button" disabled={retryingId !== null} onClick={() => retryEmail(entry, retryFeedback[entry.messageId]?.reconnect)}
                        className="mt-1 font-semibold text-alaska-blue hover:underline disabled:opacity-50">
                        {retryingId === entry.messageId ? 'Retrying…' : retryFeedback[entry.messageId]?.reconnect ? 'Reconnect and retry' : 'Retry extraction'}
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
        <button onClick={onCancel} className="w-full bg-alaska-teal text-white px-6 py-2 rounded-xl text-sm font-medium">Done</button>
      </div>
    )
  }

  return null
}

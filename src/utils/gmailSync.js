// Gmail flight sync — single pass, all non-promotional emails sent to Gemini.
// Gemini extracts flight segments. PNR matched against existing confirmed flights.

import { calculateDistance } from './airports'
import { calculateFlightPoints, FARE_OPTIONS } from './calculations'

const VALID_AIRLINE_PREFIXES = new Set([
  'AS','QX','HA','AA','BA','CX','JL','AY','IB','QF','MH','UL','RJ','AT',
  'UA','DL','WN','B6','NK','F9','G4','SY','AC','WS','PD','LH','AF','KL','SK',
  'SQ','NH','OZ','KE','MU','CA','CZ','EK','EY','QR','TK','LX','OS','AZ',
])

// ── Base64 / MIME ─────────────────────────────────────────────────────────────

function decodeBase64(str) {
  const fixed = str.replace(/-/g, '+').replace(/_/g, '/')
  try {
    return decodeURIComponent(
      Array.from(atob(fixed)).map(c => '%' + c.charCodeAt(0).toString(16).padStart(2,'0')).join('')
    )
  } catch { try { return atob(fixed) } catch { return '' } }
}

function collectParts(payload, acc = []) {
  if (!payload) return acc
  if (payload.body?.data) acc.push({ mimeType: payload.mimeType || '', data: payload.body.data })
  if (payload.parts) payload.parts.forEach(p => collectParts(p, acc))
  return acc
}

function extractText(payload) {
  const parts = collectParts(payload)
  const plain = parts.find(p => p.mimeType === 'text/plain')
  if (plain) return decodeBase64(plain.data)
  const html = parts.find(p => p.mimeType === 'text/html')
  if (html) return decodeBase64(html.data)
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s{2,}/g, ' ').trim()
  return ''
}

function extractHtml(payload) {
  const parts = collectParts(payload)
  const html = parts.find(p => p.mimeType === 'text/html')
  return html ? decodeBase64(html.data) : ''
}

// Strip style/script/img from HTML before sending to Gemini. Preserves table
// structure and text content so Gemini can reliably find confirmation codes,
// flight numbers, etc. that live inside table cells in airline emails.
function prepareHtmlForGemini(html) {
  if (!html) return ''
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<img[^>]*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

// ── Network ───────────────────────────────────────────────────────────────────

// A fetch that never reaches the server throws a bare TypeError ("Load failed" in
// Safari, "Failed to fetch" in Chrome) with no clue which call died. Label it, and
// retry twice — one blip shouldn't discard a sync that already cost minutes of work.
async function fetchLabeled(url, options, label) {
  let lastErr
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await fetch(url, options)
    } catch (e) {
      lastErr = e
      if (attempt < 2) await new Promise(r => setTimeout(r, 1000 * (attempt + 1)))
    }
  }
  const host = new URL(url).host
  throw new Error(
    `${label} — could not reach ${host} (${lastErr?.message || 'network error'}). ` +
    `Check your connection, VPN, or a content blocker blocking that domain.`
  )
}

// ── Gmail API ─────────────────────────────────────────────────────────────────

async function gmailGet(path, token) {
  const res = await fetchLabeled(
    `https://www.googleapis.com/gmail/v1${path}`,
    { headers: { Authorization: `Bearer ${token}` } },
    `Gmail request failed (${path.split('?')[0]})`
  )
  if (!res.ok) {
    const body = await res.json().catch(() => ({}))
    throw new Error(`Gmail API error ${res.status}: ${body?.error?.message || res.statusText}`)
  }
  return res.json()
}

async function searchMessages(token, query) {
  const messages = []
  let pageToken = ''
  do {
    const url = `/users/me/messages?maxResults=500&q=${encodeURIComponent(query)}${pageToken ? `&pageToken=${pageToken}` : ''}`
    const data = await gmailGet(url, token)
    if (data?.messages) messages.push(...data.messages)
    pageToken = data?.nextPageToken || ''
  } while (pageToken)
  return messages
}

// ── Gemini parsing ────────────────────────────────────────────────────────────

const BATCH_SIZE = 5
const GEMINI_TIMEOUT_MS = 60000
// Tried in order. Use explicit stable model IDs so an alias cannot silently move
// traffic to a congested or preview model. Flash-Lite is sufficient for this
// structured extraction task; full Flash remains available as the fallback.
const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.6-flash']
// Waits between full rounds through GEMINI_MODELS once all of them are busy.
const GEMINI_BACKOFF_MS = [4000, 10000, 20000, 30000]

// Free-tier 503s are per-model capacity shedding, so the more stable Flash models we
// can rotate through, the likelier one of them has room. Ask the API which ones this
// key can actually call rather than hard-coding names that get retired. The preferred
// models above go first; others follow newest-first. Preview/experimental builds are
// skipped because they can vanish without notice.
const MAX_GEMINI_MODELS = 5
const MIN_GEMINI_VERSION = 2.5

async function discoverGeminiModels(geminiKey) {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000&key=${geminiKey}`)
    if (!res.ok) return GEMINI_MODELS
    const data = await res.json()
    const found = (data?.models || [])
      .filter(m => m.supportedGenerationMethods?.includes('generateContent'))
      .map(m => m.name?.replace(/^models\//, '').match(/^gemini-(\d+(?:\.\d+)?)-flash(-lite)?$/))
      .filter(m => m && parseFloat(m[1]) >= MIN_GEMINI_VERSION)
      .sort((a, b) => parseFloat(b[1]) - parseFloat(a[1]))
      .map(m => m[0])
    const ordered = [...GEMINI_MODELS.filter(m => found.includes(m)), ...found.filter(m => !GEMINI_MODELS.includes(m))]
    return ordered.length ? ordered.slice(0, MAX_GEMINI_MODELS) : GEMINI_MODELS
  } catch {
    return GEMINI_MODELS
  }
}

// Why a booking-shaped email exists. A "reminder" (check-in prompt, boarding pass,
// post-flight receipt) restates a trip you already booked, so it may join a booking
// this sync already knows about but must never originate one — otherwise a trip that
// was cancelled and deleted comes back to life the next time the airline nags you.
const EMAIL_KINDS = new Set(['booking', 'change', 'cancellation', 'reminder', 'other'])

async function fetchGeminiWithTimeout(url, options, label) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), GEMINI_TIMEOUT_MS)

  try {
    return await fetch(url, { ...options, signal: controller.signal })
  } catch (cause) {
    const timedOut = cause?.name === 'AbortError'
    const error = new Error(
      timedOut
        ? `${label} — timed out after ${GEMINI_TIMEOUT_MS / 1000} seconds`
        : `${label} — network error (${cause?.message || 'request failed'})`
    )
    error.status = timedOut ? 408 : 0
    error.reason = timedOut ? 'timed out' : 'network error'
    throw error
  } finally {
    clearTimeout(timer)
  }
}

function sentDateLabel(internalDate) {
  if (!internalDate) return 'unknown'
  const d = new Date(internalDate)
  const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
  return `${ymd} (${d.toLocaleDateString('en-US', { weekday: 'long' })})`
}

// Safety net for year inference. A booking or change email describes a flight that
// hasn't happened yet, so a departure well before the email was sent means the model
// guessed the wrong year for a year-less date. Roll it forward one year, but only when
// that lands in the plausible booking window (airlines sell ~11 months out).
const DAY_MS = 86400000
function correctPastYear(date, internalDate, emailKind) {
  if (!internalDate || (emailKind !== 'booking' && emailKind !== 'change')) return date
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date)
  if (!m) return date
  const dep = Date.UTC(+m[1], +m[2] - 1, +m[3])
  if (dep >= internalDate - 2 * DAY_MS) return date
  const bumped = Date.UTC(+m[1] + 1, +m[2] - 1, +m[3])
  if (bumped < internalDate - 2 * DAY_MS || bumped > internalDate + 366 * DAY_MS) return date
  return `${+m[1] + 1}-${m[2]}-${m[3]}`
}

async function extractFlightsBatch(emails, geminiKey, { userName, onRetry, retry = false, models: candidateModels = GEMINI_MODELS } = {}) {
  const numbered = emails.map((email, index) => {
    const html = prepareHtmlForGemini(email.emailHtml)
    const body = retry && html && email.text
      ? `HTML version:\n${html}\n\nPlain text version:\n${email.text}`
      : html || email.text
    return `--- EMAIL ${index} ---\nFrom: ${email.emailFrom}\nSent: ${sentDateLabel(email.internalDate)}\nSubject: ${email.emailSubject}\n${body}`
  }).join('\n\n')

  const passengerClause = userName
    ? `The account holder's name is "${userName}" (may appear in different formats, e.g. all caps, last name first, or shortened). Prefer flights where this person is a passenger. If you cannot determine the passenger name from the email, still include the flight. Only skip a flight if you can clearly see it is for a different named passenger.`
    : `Include all flights found.`

  const prompt = `Extract flight information from each of the following emails.
Return a JSON object where each key is the email index (0, 1, 2...) and the value is an object with:
- "cancelled": true if this email indicates a booking cancellation, false otherwise
- "emailKind": one of "booking", "change", "cancellation", "reminder", "other" — see the definitions below
- "confirmationNumbers": an array of all booking confirmation codes, PNRs, or record locators found in the email (e.g. ["ABC123", "XYZ789"]). Use [] if none found. List the code associated with the sender's airline first — for codeshare emails with multiple codes, include all of them.
- "segments": an array of flight segments found in that email (use [] if cancelled or no flights found)

emailKind definitions:
- "booking": creates or confirms a new reservation (confirmation, e-ticket, receipt for a new purchase)
- "change": modifies an existing reservation (schedule change, rebooking, seat or equipment change, re-issued ticket)
- "cancellation": the reservation is cancelled, refunded, or converted to a travel credit
- "reminder": prompts the traveller to act on a booking that already exists, and creates nothing new. Check-in prompts, boarding pass availability, "time to check in", "ready to fly", bag-drop notices, day-before or hours-before trip reminders, upgrade or seat-purchase offers for a booked trip, and post-flight receipts or surveys all belong here.
- "other": anything else, including emails that mention flights the traveller has not booked: price alerts and tracked-flight notices (e.g. Google Flights, Kayak, Hopper), fare sales and deals, search results, and itineraries saved but not purchased

Each segment must have:
- "flightNumber": e.g. "AS 10" or "UA 234"
- "origin": 3-letter IATA airport code
- "destination": 3-letter IATA airport code
- "date": departure date as YYYY-MM-DD

Dates and years:
- Airline emails often omit the year (e.g. "Thursday, January 14"). Infer it from the email's "Sent" date: a booking, change, or reminder is about an upcoming flight, so pick the first occurrence of that month and day on or after the Sent date — never a date before the email was sent.
- If a weekday is given, the year you choose must make that weekday correct.
- If the year appears anywhere in the email (subject line included), use it.

Rules:
- ${passengerClause}
- Include all legs in a multi-segment itinerary for the account holder
- A subject such as "Your flight is booked" indicates a booking. Look for its segments in the itinerary tables and look for the record locator in the subject and body.
${retry ? '- This is a second pass on one email. Read the subject, itinerary tables, and plain text together, and check codeshare flight details. Extract only details supported by the message.' : ''}
- Use "segments": [] for emails with no qualifying flights
- Only list segments the traveller actually holds a reservation on. A price alert or deal email lists flights for sale, not booked ones, so its segments are []

${numbered}`

  const body = JSON.stringify({
    contents: [{ parts: [{ text: prompt }] }],
    generationConfig: { responseMimeType: 'application/json' },
  })
  const sizeKB = Math.round(body.length / 1024)

  // Gemini 503s ("model overloaded") are capacity blips that are usually specific to
  // one model and clear within seconds to a minute. So on a transient failure, move
  // straight to the next model (separate capacity pool) without waiting; only once
  // every model has failed in the same round do we back off, with growing delays.
  // Models that 404 are dropped. Validation/auth failures surface immediately.
  const models = [...candidateModels]
  let res, modelIdx = 0, round = 0, lastError = null
  while (true) {
    const model = models[modelIdx]
    let status = 0
    let msg = ''
    let reason = 'network error'
    let transient = false

    try {
      res = await fetchGeminiWithTimeout(
        `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${geminiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body,
        },
        `Gemini request failed (${model}, ${emails.length} emails, ${sizeKB} KB)`
      )
      if (res.ok) break

      const err = await res.json().catch(() => ({}))
      status = res.status
      msg = err?.error?.message || res.statusText
      transient = status === 429 || status === 500 || status === 503 || status === 504
      reason = status === 429
        ? 'rate limited'
        : status === 404
          ? 'model unavailable'
          : transient
            ? 'busy'
            : 'request failed'
    } catch (error) {
      status = error.status || 0
      msg = error.message
      reason = error.reason || 'network error'
      transient = true
    }

    if (status === 404 && models.length > 1) {
      models.splice(modelIdx, 1)
      modelIdx %= models.length
      onRetry?.({ model: models[modelIdx], status, switched: true, reason })
      continue
    }

    if (!transient) {
      if (status) throw new Error(`Gemini API error ${status} (${model}): ${msg}`)
      throw new Error(msg || `Gemini request failed (${model})`)
    }
    lastError = status ? `Gemini API error ${status} (${model}): ${msg}` : (msg || `Gemini request failed (${model})`)

    // Another model left to try this round: switch immediately.
    if (modelIdx < models.length - 1) {
      modelIdx++
      onRetry?.({ model: models[modelIdx], status, switched: true, reason })
      continue
    }

    // Every model failed this round. Back off, then start over from the first.
    if (round >= GEMINI_BACKOFF_MS.length) throw new Error(lastError)
    const retryMatch = msg.match(/retry in ([\d.]+)s/i)
    const waitMs = Math.max(
      GEMINI_BACKOFF_MS[round] + Math.floor(Math.random() * 2000),
      retryMatch ? Math.ceil(parseFloat(retryMatch[1])) * 1000 + 1000 : 0
    )
    round++
    modelIdx = 0
    onRetry?.({ model: models[0], status, waitMs, reason, attempt: round, maxAttempts: GEMINI_BACKOFF_MS.length })
    await new Promise(r => setTimeout(r, waitMs))
  }

  const data = await res.json()
  const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '{}'
  try {
    const parsed = JSON.parse(raw)
    return emails.map((email, i) => {
      const entry = parsed[i] ?? parsed[String(i)] ?? {}
      const cancelled = entry.cancelled === true
      const emailKind = EMAIL_KINDS.has(entry.emailKind) ? entry.emailKind : 'other'
      const confirmationNumbers = (Array.isArray(entry.confirmationNumbers) ? entry.confirmationNumbers : [])
        .map(c => typeof c === 'string' ? c.trim().toUpperCase() : null)
        .filter(Boolean)
      const rawSegs = Array.isArray(entry.segments) ? entry.segments : []
      const segments = rawSegs
        .filter(s => s.flightNumber && s.origin && s.destination && s.date)
        .map(s => ({
          flightNumber: s.flightNumber.toUpperCase().replace(/^([A-Z]{2})\s*(\d)/, '$1 $2'),
          origin: s.origin.toUpperCase(),
          destination: s.destination.toUpperCase(),
          date: correctPastYear(s.date, email.internalDate, emailKind),
          prefix: s.flightNumber.slice(0, 2).toUpperCase(),
        }))
        .filter(s => VALID_AIRLINE_PREFIXES.has(s.prefix))
      return { cancelled, emailKind, confirmationNumbers, segments, rejectedSegments: rawSegs.length - segments.length }
    })
  } catch {
    return emails.map(() => ({ cancelled: false, emailKind: 'other', confirmationNumbers: [], segments: [] }))
  }
}

// Every email that fed a booking, newest first, so the review card can show the
// original confirmation alongside later schedule changes and reminders. Firestore
// caps a document at 1 MiB, so stop adding older emails once the HTML gets large;
// the newest one is always kept.
const MAX_EMAILS_HTML_BYTES = 700 * 1024
function emailRecord(email, emailKind) {
  return {
    subject: email.emailSubject || '',
    from: email.emailFrom || '',
    html: email.emailHtml || '',
    sentAt: email.internalDate || null,
    kind: emailKind,
  }
}
function capEmails(records) {
  const newestFirst = [...records].sort((a, b) => (b.sentAt || 0) - (a.sentAt || 0))
  const kept = []
  let bytes = 0
  for (const r of newestFirst) {
    bytes += r.html.length
    if (kept.length > 0 && bytes > MAX_EMAILS_HTML_BYTES) {
      kept.push({ ...r, html: '' })
      continue
    }
    kept.push(r)
  }
  return kept
}

// Returns true if every segment in newSegs already exists in existingSegs (reminder check).
function isSubset(newSegs, existingSegs) {
  if (newSegs.length === 0) return false
  return newSegs.every(segment => existingSegs.some(existing =>
    existing.origin === segment.origin && existing.destination === segment.destination
    && existing.date === segment.date
    && (!existing.flightNumber || !segment.flightNumber
      || existing.flightNumber.replace(/\s/g, '').toUpperCase() === segment.flightNumber.replace(/\s/g, '').toUpperCase())))
}

// ── Main export ───────────────────────────────────────────────────────────────

// existingSegmentsByPNR: Map<pnr, {origin, destination, date}[]> — confirmed activities keyed by PNR.
// Used to detect reminders (subset) vs. genuine new/changed itineraries.
export async function syncFlightsFromGmail(token, geminiKey, { earningMethod, onProgress, userName, sinceDate, untilDate, retryMessageId, existingSegmentsByPNR = new Map() }) {
  if (!retryMessageId) onProgress?.({ step: 'Searching for emails…', current: 0, total: 0 })

  // Gmail reads `after:YYYY/MM/DD` as midnight *Pacific*, so from any timezone east of
  // that it silently drops mail received in the first hours of the chosen day (an email
  // at 12:07 AM Central is 10:07 PM the previous day in Pacific). Pass local midnight
  // as epoch seconds instead, which Gmail takes literally.
  const sinceMs = sinceDate
    ? new Date(`${sinceDate}T00:00:00`).getTime()
    : Date.now() - 21 * 86400000
  const afterClause = `after:${Math.floor(sinceMs / 1000)}`
  // The end date is inclusive: stop at local midnight at the start of the next day.
  const end = untilDate ? new Date(`${untilDate}T00:00:00`) : null
  const untilMs = end ? end.setDate(end.getDate() + 1) : null
  const beforeClause = untilMs ? ` before:${Math.floor(untilMs / 1000)}` : ''

  // -from:me excludes mail you sent (incl. forwards) — Gmail search spans the whole
  // mailbox, so a flight you forward to someone else would otherwise be treated as yours.
  const query = `(flight OR itinerary OR trip OR reservation OR boarding) -from:me -category:promotions -category:social -category:forums ${afterClause}${beforeClause}`
  const msgIds = retryMessageId ? [{ id: retryMessageId }] : await searchMessages(token, query)

  const total = msgIds.length
  onProgress?.({ step: 'Fetching emails…', current: 0, total })

  const FETCH_CONCURRENCY = 10
  const emails = []
  for (let i = 0; i < msgIds.length; i += FETCH_CONCURRENCY) {
    const chunk = msgIds.slice(i, i + FETCH_CONCURRENCY)
    const results = await Promise.all(chunk.map(async (msg) => {
      const full = await gmailGet(`/users/me/messages/${encodeURIComponent(msg.id)}?format=full`, token)
      const headers = full.payload?.headers || []
      return {
        id: msg.id,
        emailSubject: headers.find(h => h.name.toLowerCase() === 'subject')?.value || '',
        emailFrom: headers.find(h => h.name.toLowerCase() === 'from')?.value || '',
        text: extractText(full.payload) || full.snippet || '',
        emailHtml: extractHtml(full.payload),
        internalDate: parseInt(full.internalDate || '0'),
      }
    }))
    emails.push(...results)
    onProgress?.({ step: `Fetching emails… (${emails.length}/${total})`, current: emails.length, total })
  }

  // Sort oldest-first: the earliest booking email's PNR becomes the primary stored PNR.
  // Newer emails for the same booking overwrite segments (catches schedule changes) and
  // accumulate any additional PNR codes (catches codeshare partner confirmations).
  emails.sort((a, b) => a.internalDate - b.internalDate)

  const seenCancelPNRs = new Set()
  const seenFlightKeys = new Set()
  const results = []
  const debugLog = []
  const failedBatches = []

  // Maps any PNR code → the mutable booking object it belongs to. Allows later
  // emails to accumulate new PNR codes and overwrite segments on the same booking.
  // booking = { confirmationNumber, confirmationNumbers[], segments, email, logEntry }
  const pnrToBooking = new Map()

  const geminiModels = await discoverGeminiModels(geminiKey)

  for (let i = 0; i < emails.length; i += BATCH_SIZE) {
    const batch = emails.slice(i, i + BATCH_SIZE)
    const batchNum = Math.floor(i / BATCH_SIZE) + 1
    const batchTotal = Math.ceil(emails.length / BATCH_SIZE)
    onProgress?.({ step: `Parsing emails (batch ${batchNum}/${batchTotal})…`, current: i, total: emails.length })

    let batchResults
    try {
      batchResults = await extractFlightsBatch(batch, geminiKey, {
        userName,
        retry: !!retryMessageId,
        models: retryMessageId
          ? [...geminiModels].sort((a, b) => Number(a.endsWith('-lite')) - Number(b.endsWith('-lite')))
          : geminiModels,
        onRetry: ({ model, status, waitMs, switched, reason, attempt, maxAttempts }) => {
          const statusSuffix = status ? ` (${status})` : ''
          onProgress?.({
            step: switched
              ? `Gemini ${reason}${statusSuffix} — switching to ${model}…`
              : `Gemini ${reason}${statusSuffix} — all models busy, retry ${attempt}/${maxAttempts} in ${Math.round(waitMs / 1000)}s…`,
            current: i,
            total: emails.length,
          })
        },
      })
    } catch (e) {
      // One overloaded batch must not discard the work of every other batch.
      // Record it, keep going, and let the caller decide what to do about the gap.
      failedBatches.push({ batchNum, batchTotal, emailCount: batch.length, message: e.message })
      for (const email of batch) {
        debugLog.push({
          messageId: email.id,
          subject: email.emailSubject || '(no subject)',
          from: email.emailFrom || '',
          date: email.internalDate ? new Date(email.internalDate).toLocaleDateString() : '?',
          cancelled: false,
          confirmationNumber: null,
          segments: [],
          disposition: 'batch_failed',
          detail: `Batch ${batchNum}/${batchTotal} failed — ${e.message}`,
        })
      }
      continue
    }

    for (let j = 0; j < batch.length; j++) {
      const email = batch[j]
      const { cancelled, emailKind, confirmationNumbers, segments, rejectedSegments } = batchResults[j]
      // Prefer whichever code matches an already-confirmed activity; otherwise use first.
      const confNum = confirmationNumbers.find(c => existingSegmentsByPNR.has(c)) || confirmationNumbers[0] || null

      const logEntry = {
        messageId: email.id,
        confirmationNumbers,
        subject: email.emailSubject || '(no subject)',
        from: email.emailFrom || '',
        date: email.internalDate ? new Date(email.internalDate).toLocaleDateString() : '?',
        cancelled,
        emailKind,
        confirmationNumber: confNum,
        segments: segments.map(s => `${s.flightNumber} ${s.origin}→${s.destination} ${s.date}`),
        disposition: null,
        detail: null,
      }

      // ── Cancellation ────────────────────────────────────────────────────────
      if (cancelled) {
        if (confirmationNumbers.length > 0) {
          const alreadySeen = confirmationNumbers.find(c => seenCancelPNRs.has(c))
          if (alreadySeen) {
            logEntry.disposition = 'pnr_dedup'
            logEntry.detail = `Duplicate cancellation for PNR ${alreadySeen} — already processed`
            debugLog.push(logEntry)
            continue
          }
        }
        if (confNum) {
          confirmationNumbers.forEach(c => seenCancelPNRs.add(c))
          results.push({ type: 'cancellation', confirmationNumber: confNum, confirmationNumbers })
          logEntry.disposition = 'cancellation'
          logEntry.detail = `Cancellation for PNR ${confNum}`
        } else {
          logEntry.disposition = 'no_segments'
          logEntry.detail = 'Cancelled email with no PNR — skipped'
        }
        debugLog.push(logEntry)
        continue
      }

      // ── Merge into existing booking if any PNR overlaps ─────────────────────
      const existingBooking = confirmationNumbers.map(c => pnrToBooking.get(c)).find(Boolean)
      if (existingBooking) {
        // Accumulate any PNR codes this email introduces
        const newCodes = confirmationNumbers.filter(c => !existingBooking.confirmationNumbers.includes(c))
        newCodes.forEach(c => {
          existingBooking.confirmationNumbers.push(c)
          pnrToBooking.set(c, existingBooking)
        })
        // Newer email's segments overwrite (we're oldest-first, so this email is newer).
        // Reminders are excluded: a check-in prompt usually covers only the leg you are
        // about to fly, so letting one overwrite would truncate a multi-leg itinerary.
        if (segments.length > 0 && emailKind !== 'reminder') {
          existingBooking.segments = segments
          existingBooking.email = email
        }
        existingBooking.emails.push(emailRecord(email, emailKind))
        logEntry.disposition = 'pnr_merge'
        logEntry.detail = `Merged into booking ${existingBooking.confirmationNumber}${newCodes.length ? ` · added PNRs: ${newCodes.join(', ')}` : ''}${emailKind === 'reminder' ? ' · reminder, segments left as-is' : ''}`
        debugLog.push(logEntry)
        continue
      }

      // ── No segments ─────────────────────────────────────────────────────────
      if (segments.length === 0) {
        logEntry.disposition = 'no_segments'
        logEntry.detail = rejectedSegments
          ? 'Gemini returned flight details that failed validation.'
          : 'No flight segments found by Gemini'
        debugLog.push(logEntry)
        continue
      }

      // ── Reminder with nothing to attach to ──────────────────────────────────
      // It restates a trip booked before this sync window, and the booking email that
      // would link its PNR to the rest of the itinerary is out of range. Queueing it
      // would resurrect trips that were cancelled and deleted under a partner's code.
      if (emailKind === 'reminder') {
        const knownPNR = confirmationNumbers.find(c => existingSegmentsByPNR.has(c))
        if (knownPNR) {
          logEntry.disposition = 'reminder'
          logEntry.detail = `Reminder for confirmed booking ${knownPNR}`
        } else {
          logEntry.disposition = 'reminder_orphan'
          logEntry.detail = `Reminder for a booking not seen this sync${confNum ? ` (PNR ${confNum})` : ''} — not queued`
        }
        debugLog.push(logEntry)
        continue
      }

      // ── Not a reservation ───────────────────────────────────────────────────
      // Price alerts and fare deals list flights for sale. With no PNR to tie them to
      // a booking, trust the classification and keep them out of the review queue.
      if (emailKind === 'other' && confirmationNumbers.length === 0) {
        logEntry.disposition = 'not_booking'
        logEntry.detail = 'No reservation (price alert, deal, or similar) — not queued'
        debugLog.push(logEntry)
        continue
      }

      // ── New booking ─────────────────────────────────────────────────────────
      const primaryPNR = confNum || confirmationNumbers[0] || null

      if (primaryPNR) {
        // Register booking — reminder check and result creation deferred to final pass
        const booking = {
          confirmationNumber: primaryPNR,
          confirmationNumbers: [...confirmationNumbers],
          segments,
          email,
          emails: [emailRecord(email, emailKind)],
          logEntry,
        }
        confirmationNumbers.forEach(c => pnrToBooking.set(c, booking))
        logEntry.disposition = 'pending'
        debugLog.push(logEntry)
      } else {
        // No PNR — can't group, process immediately using flightNumber+date dedup
        const addedSegs = []
        for (const seg of segments) {
          const flightKey = `${seg.flightNumber}|${seg.date}`
          if (seenFlightKeys.has(flightKey)) continue
          seenFlightKeys.add(flightKey)
          const isAlaskaFamily = ['AS','QX','HA'].includes(seg.prefix)
          const bookingType = isAlaskaFamily ? 'alaska_direct' : 'partner_direct'
          const fareOption = isAlaskaFamily ? 'economy_std' : 'economy'
          const dist = calculateDistance(seg.origin, seg.destination)
          const fareOpts = FARE_OPTIONS[bookingType] || []
          const selectedFare = fareOpts.find(o => o.value === fareOption) || fareOpts[0]
          const pts = calculateFlightPoints({ earningMethod, distanceMiles: dist || 0, bookingType, fareOption })
          results.push({
            type: 'flight',
            flightNumber: seg.flightNumber,
            origin: seg.origin,
            destination: seg.destination,
            date: seg.date,
            year: parseInt(seg.date.slice(0, 4)),
            distanceMiles: dist || 0,
            bookingType,
            fareOption,
            fareLabel: selectedFare?.label || '',
            multiplier: selectedFare?.multiplier ?? 1,
            fareSource: 'estimated',
            statusPoints: pts,
            confirmationNumber: null,
            confirmationNumbers: [],
            importedFrom: 'gmail_sync',
            emailSubject: email.emailSubject || '',
            emailFrom: email.emailFrom || '',
            emails: [emailRecord(email, emailKind)],
          })
          addedSegs.push(`${seg.flightNumber} ${seg.origin}→${seg.destination} ${seg.date}`)
        }
        logEntry.disposition = addedSegs.length > 0 ? 'added' : 'flight_dedup'
        logEntry.detail = addedSegs.length > 0 ? addedSegs.join(' · ') : 'All segments already queued from another email this sync'
        debugLog.push(logEntry)
      }
    }
  }

  // ── Final pass: convert bookings to flight results ──────────────────────────
  // By processing here we use each booking's final accumulated state: the primary
  // PNR from the oldest email, all PNR codes from every related email, and segments
  // from the most recent email that had segments.
  const processedBookings = new Set()
  for (const booking of pnrToBooking.values()) {
    if (processedBookings.has(booking)) continue
    processedBookings.add(booking)

    const { confirmationNumber: primaryPNR, confirmationNumbers, segments, email, logEntry } = booking
    const emails = capEmails(booking.emails)

    // Reminder check: all final segments already confirmed under any known PNR
    const matchedExistingPNR = confirmationNumbers.find(c => existingSegmentsByPNR.has(c))
    if (matchedExistingPNR && isSubset(segments, existingSegmentsByPNR.get(matchedExistingPNR))) {
      logEntry.disposition = 'reminder'
      logEntry.detail = `All segments already confirmed under PNR ${matchedExistingPNR}`
      continue
    }

    const addedSegs = []
    for (const seg of segments) {
      const flightKey = primaryPNR
        ? `${primaryPNR}|${seg.origin}|${seg.destination}|${seg.date}`
        : `${seg.flightNumber}|${seg.date}`
      if (seenFlightKeys.has(flightKey)) continue
      seenFlightKeys.add(flightKey)

      const isAlaskaFamily = ['AS','QX','HA'].includes(seg.prefix)
      const bookingType = isAlaskaFamily ? 'alaska_direct' : 'partner_direct'
      const fareOption = isAlaskaFamily ? 'economy_std' : 'economy'
      const dist = calculateDistance(seg.origin, seg.destination)
      const fareOpts = FARE_OPTIONS[bookingType] || []
      const selectedFare = fareOpts.find(o => o.value === fareOption) || fareOpts[0]
      const pts = calculateFlightPoints({ earningMethod, distanceMiles: dist || 0, bookingType, fareOption })

      results.push({
        type: 'flight',
        flightNumber: seg.flightNumber,
        origin: seg.origin,
        destination: seg.destination,
        date: seg.date,
        year: parseInt(seg.date.slice(0, 4)),
        distanceMiles: dist || 0,
        bookingType,
        fareOption,
        fareLabel: selectedFare?.label || '',
        multiplier: selectedFare?.multiplier ?? 1,
        fareSource: 'estimated',
        statusPoints: pts,
        confirmationNumber: primaryPNR || null,
        confirmationNumbers,
        importedFrom: 'gmail_sync',
        emailSubject: email.emailSubject || '',
        emailFrom: email.emailFrom || '',
        emails,
      })
      addedSegs.push(`${seg.flightNumber} ${seg.origin}→${seg.destination} ${seg.date}`)
    }

    logEntry.disposition = addedSegs.length > 0 ? 'added' : 'flight_dedup'
    logEntry.detail = addedSegs.length > 0 ? addedSegs.join(' · ') : 'All segments already queued from another email this sync'
  }

  const cancelledPNRs = new Set(
    results.filter(r => r.type === 'cancellation').flatMap(r => r.confirmationNumbers)
  )
  const filtered = results.filter(r => !(r.type === 'flight' && r.confirmationNumbers.some(c => cancelledPNRs.has(c))))

  // Mark any added entries that were suppressed by the cancelled-PNR filter
  debugLog.forEach(entry => {
    if (entry.disposition === 'added' && entry.confirmationNumber && cancelledPNRs.has(entry.confirmationNumber)) {
      entry.disposition = 'cancelled_suppressed'
      entry.detail = `Flight suppressed — cancellation email for PNR ${entry.confirmationNumber} found in same sync`
    }
  })

  filtered.sort((a, b) => {
    if (a.type === 'cancellation') return 1
    if (b.type === 'cancellation') return -1
    return (a.date || '').localeCompare(b.date || '')
  })
  return { results: filtered, debugLog, failedBatches }
}

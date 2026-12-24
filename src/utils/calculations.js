import { isStatementBacked } from './statementCoverage.js'
import { isLinkedFlightBonus } from './flightBonuses.js'

const MONTH_NAMES = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']

export const isFlight = (a) => a.type === 'flight'
export const isCardItem = (a) => a.type === 'card_spend' || a.type === 'anniversary_bonus' || a.type === 'card_projection'
// A hand-entered flight stays a projection until it is matched or marked flown.
export const isManualFlight = (a) => isFlight(a) && !a.importedFrom && !a.manuallyFlown

const MATCH_DAYS = 3

// The manual flight a newly synced booking probably is: same route within a
// few days, or the same flight number on the same date. Offered as a
// "Replace your manual flight" box on the review card.
export function findBookedMatch(manual, candidates) {
  const days = (a, b) => Math.abs(new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 86400000
  if (manual.manuallyFlown) {
    return candidates.find(f => f.id !== manual.id && isFlight(f) && f.importedFrom
      && f.date === manual.date && f.origin === manual.origin && f.destination === manual.destination
      && (!manual.flightNumber || !f.flightNumber || manual.flightNumber.replace(/\s/g, '').toUpperCase() === f.flightNumber.replace(/\s/g, '').toUpperCase())) || null
  }
  return candidates.find(f =>
    f.id !== manual.id && isFlight(f) && !isManualFlight(f) && (
      (f.origin === manual.origin && f.destination === manual.destination && days(f.date, manual.date) <= MATCH_DAYS) ||
      (!!f.flightNumber && f.flightNumber === manual.flightNumber && f.date === manual.date)
    )
  ) || null
}

export const isManualFlightOverdue = (a, today = getToday()) =>
  isManualFlight(a) && isProjectionOverdue(a, today)

export const isProjectionAwaitingMatch = (a, today = getToday()) =>
  !!a.date && a.date <= today && !isProjectionOverdue(a, today)

export const countsTowardStatus = (a, today = getToday()) => {
  if (!isFlight(a)) return true
  return a.countsTowardStatus !== false && (!isManualFlight(a) || (!!a.date && a.date > today))
}
export function getToday() {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

export function formatMonth(yearMonth) {
  const [y, m] = yearMonth.split('-')
  return `${MONTH_NAMES[parseInt(m) - 1]} ${y}`
}

export function groupByMonth(items) {
  const byMonth = {}
  for (const item of items) {
    const month = (item.date || '').slice(0, 7)
    if (!byMonth[month]) byMonth[month] = []
    byMonth[month].push(item)
  }
  return byMonth
}

export const BOOKING_TYPE_SHORT = {
  alaska_direct:      'Alaska / Horizon / Hawaiian (via Alaska)',
  hawaiian_direct:    'Hawaiian (via Hawaiian)',
  partner_via_alaska: 'Partner (via Alaska)',
  partner_direct:     'Partner (direct)',
  award:              'Atmos Award',
  partner_award:      'Partner Award',
}

export const TIERS = [
  { name: 'Silver',   points: 20000,  color: 'bg-slate-400',  textColor: 'text-slate-600',  oneworld: 'Ruby' },
  { name: 'Gold',     points: 40000,  color: 'bg-yellow-500', textColor: 'text-yellow-700', oneworld: 'Sapphire' },
  { name: 'Platinum', points: 80000,  color: 'bg-sky-500',    textColor: 'text-sky-700',    oneworld: 'Emerald' },
  { name: 'Titanium', points: 135000, color: 'bg-purple-600', textColor: 'text-purple-700', oneworld: 'Emerald' },
]

export const CURRENT_YEAR = new Date().getFullYear()

export const EARNING_METHODS = [
  { value: 'distance', label: 'Distance-based' },
  { value: 'spend',    label: 'Spend-based (5 SP/$1 on ticket)' },
  { value: 'segment',  label: 'Segment-based (500 SP/segment)' },
]

// Booking context — determines which earning table applies
export const BOOKING_TYPES = [
  { value: 'alaska_direct',      label: 'Alaska / Horizon / Hawaiian (via Alaska)' },
  { value: 'hawaiian_direct',    label: 'Hawaiian (via Hawaiian)' },
  { value: 'partner_via_alaska', label: 'Partner (via Alaska)' },
  { value: 'partner_direct',     label: 'Partner (direct)' },
  { value: 'award',              label: 'Atmos Award' },
  { value: 'partner_award',      label: 'Partner Award' },
]

// Fare options per booking type: { value, label, multiplier }
export const FARE_OPTIONS = {
  alaska_direct: [
    { value: 'saver',         label: 'Saver',              multiplier: 0.30 },
    { value: 'economy_std',   label: 'Economy',            multiplier: 1.00 },
    { value: 'economy_HK',    label: 'Economy (H/K)',      multiplier: 1.25 },
    { value: 'economy_YB',    label: 'Economy (Y/B)',      multiplier: 1.50 },
    { value: 'first_DI',      label: 'First (D/I)',        multiplier: 1.50 },
    { value: 'first_C',       label: 'First (C)',          multiplier: 1.75 },
    { value: 'first_J',       label: 'First (J)',          multiplier: 2.00 },
  ],
  hawaiian_direct: [
    { value: 'saver',         label: 'Saver',              multiplier: 0.30 },
    { value: 'economy_std',   label: 'Economy',            multiplier: 1.00 },
    { value: 'economy_QVBS',  label: 'Economy (Q/V/B/S)', multiplier: 1.25 },
    { value: 'economy_YWX',   label: 'Economy (Y/W/X)',    multiplier: 1.50 },
    { value: 'first_CAD',     label: 'First (C/A/D)',      multiplier: 1.50 },
    { value: 'first_P',       label: 'First (P)',          multiplier: 1.75 },
    { value: 'first_FJ',      label: 'First (F/J)',        multiplier: 2.00 },
  ],
  partner_via_alaska: [
    { value: 'economy',       label: 'Economy',                multiplier: 1.00 },
    { value: 'disc_economy',  label: 'Discount Economy',       multiplier: 1.00 },
    { value: 'prem_economy',  label: 'Premium Economy',        multiplier: 1.50 },
    { value: 'dom_first',     label: 'Domestic First',         multiplier: 1.50 },
    { value: 'intl_business', label: 'International Business', multiplier: 2.50 },
    { value: 'intl_first',    label: 'International First',    multiplier: 3.50 },
  ],
  partner_direct: [
    { value: 'disc_economy',  label: 'Discount Economy',multiplier: 0.25 },
    { value: 'economy',       label: 'Economy',         multiplier: 0.50 },
    { value: 'prem_economy',  label: 'Premium Economy', multiplier: 1.00 },
    { value: 'business',      label: 'Business',        multiplier: 1.25 },
    { value: 'first',         label: 'First',           multiplier: 1.50 },
  ],
  award: [
    { value: 'award',         label: 'Atmos Award ticket', multiplier: 1.00 },
  ],
  partner_award: [
    { value: 'partner_award', label: 'Partner Award ticket', multiplier: 0.00 },
  ],
}

export const SP_MINIMUM = 500

export function canUseCreditedMiles(flight, earningMethod) {
  const fare = FARE_OPTIONS[flight.bookingType]?.find(option => option.value === flight.fareOption)
  return earningMethod === 'distance' && flight.statusPoints > SP_MINIMUM
    && (flight.bookingType === 'award' || fare?.multiplier === 1)
}

export function isAwardBooking(bookingType) {
  return bookingType === 'award' || bookingType === 'partner_award'
}

export function getMultiplier(bookingType, fareOption) {
  if (bookingType === 'award') return 1.0
  if (bookingType === 'partner_award') return 0.0
  const options = FARE_OPTIONS[bookingType] || []
  return options.find(o => o.value === fareOption)?.multiplier ?? 1.0
}

export function calculateFlightPoints({ earningMethod, distanceMiles, ticketPrice, bookingType, fareOption }) {
  const multiplier = getMultiplier(bookingType, fareOption)
  if (multiplier === 0) return 0
  if (earningMethod === 'segment') return SP_MINIMUM
  if (earningMethod === 'spend') return Math.floor((ticketPrice || 0) * 5)

  // Distance method
  const miles = distanceMiles || 0
  const raw = Math.floor(miles * multiplier)
  return Math.max(SP_MINIMUM, raw)
}

export function calculateCardPoints(amount) {
  return Math.floor((amount || 0) / 2)
}

export function getMonthEnd(date) {
  const [year, month] = date.split('-').map(Number)
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10)
}

function awardCardPoints(balance) {
  const points = Math.max(0, Math.floor(balance / 200))
  return { points, remainder: balance - points * 200 }
}

export function getCardMonths(activities, year, today = getToday()) {
  const months = new Map()
  for (const activity of activities) {
    if (!isCardItem(activity)) continue
    const activityYear = activity.date ? Number(activity.date.slice(0, 4)) : activity.year
    if (activityYear !== year) continue
    const close = activity.date ? getMonthEnd(activity.date) : ''
    if (!months.has(close)) months.set(close, { key: close, close, items: [] })
    months.get(close).items.push(activity)
  }

  let statementCarry = 0
  let postedCarry = 0
  let projectedCarry = 0
  // Start at zero in January. Keep cents so fractional points and refunds
  // carry exactly, including a negative balance that earns no points.
  return [...months.values()].sort((a, b) => a.close.localeCompare(b.close)).map(month => {
    let statement = 0
    let posted = 0
    let projected = 0
    let earnedBonus = 0
    let plannedBonus = 0
    for (const item of month.items) {
      const cents = Math.round((item.amount || 0) * 100)
      if (item.type === 'card_spend' && !item.excludedFromCardPoints) {
        if ((item.date || '') <= today) {
          posted += cents
          if (isStatementBacked(item)) statement += cents
        } else {
          projected += cents
        }
      }
      if (item.type === 'card_projection' && item.date > today) projected += cents
      if (item.type === 'anniversary_bonus') {
        if ((item.date || '') <= today) earnedBonus += item.statusPoints || 0
        else plannedBonus += item.statusPoints || 0
      }
    }
    const statementResult = awardCardPoints(statement + statementCarry)
    const postedResult = awardCardPoints(posted + postedCarry)
    const projectedResult = awardCardPoints(posted + projected + projectedCarry)
    statementCarry = statementResult.remainder
    postedCarry = postedResult.remainder
    projectedCarry = projectedResult.remainder
    const earned = earnedBonus + postedResult.points
    const points = earnedBonus + plannedBonus + projectedResult.points
    return {
      ...month,
      spend: (posted + projected) / 100,
      postedSpend: posted / 100,
      spendPoints: postedResult.points,
      carry: postedCarry / 100,
      points,
      earned,
      live: postedResult.points - statementResult.points,
      planned: points - earned,
    }
  }).reverse()
}

export function getStatusBreakdown(activities, months, today = getToday(), allActivities = activities) {
  const totals = {
    flights: { earned: 0, planned: 0 },
    card: { earned: 0, live: 0, planned: 0 },
    misc: { earned: 0, planned: 0 },
  }
  for (const a of activities) {
    if (isCardItem(a) || !countsTowardStatus(a, today)) continue
    const group = isFlight(a) || isLinkedFlightBonus(a, allActivities) ? totals.flights : totals.misc
    group[(a.date || '') <= today ? 'earned' : 'planned'] += a.statusPoints || 0
  }
  for (const { earned, live, planned } of months) {
    totals.card.earned += earned
    totals.card.live += live
    totals.card.planned += planned
  }
  return totals
}

const OVERDUE_GRACE_DAYS = 7

const dayDiff = (a, b) => Math.abs(new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 86400000

export function isProjectionOverdue(p, today = getToday()) {
  return (p.date || '') < today && dayDiff(p.date, today) > OVERDUE_GRACE_DAYS
}

// ── Matching projections to real items ──────────────────────────────────────
// Card projections and manual flights share one system: tap a projection to
// pick the real charge or flight it became. Matching removes the projection and
// stores a snapshot of it on the real item (plannedAs), so it can be unmatched.

export const daysBetween = (a, b) => Math.abs(new Date(a + 'T00:00:00Z') - new Date(b + 'T00:00:00Z')) / 86400000

// Signed day offset of `date` from `from`, for "3 days later" style hints.
export const dayOffset = (date, from) => Math.round((new Date(date + 'T00:00:00Z') - new Date(from + 'T00:00:00Z')) / 86400000)

export function projectionSnapshot(p) {
  const { id, createdAt, ...rest } = p
  return rest
}

const SUGGEST_DAYS = 14

// Charges for a card projection: within two weeks, closest amount first.
export function rankChargeSuggestions({ amount, date }, charges) {
  const gap = t => Math.abs((t.amount || 0) - (amount || 0))
  return charges
    .filter(t => date && daysBetween(t.date, date) <= SUGGEST_DAYS)
    .sort((a, b) => gap(a) - gap(b) || daysBetween(a.date, date) - daysBetween(b.date, date))
    .slice(0, 6)
}

// Synced flights for a manual one: every flight on the same route, any date,
// nearest date first. The route is what defines the trip.
export function rankFlightSuggestions({ origin, destination, date }, flights) {
  return flights
    .filter(f => f.origin === origin && f.destination === destination)
    .sort((a, b) => (date ? daysBetween(a.date, date) - daysBetween(b.date, date) : a.date.localeCompare(b.date)))
}

export function getTierProgress(totalPoints) {
  return TIERS.map(tier => ({
    ...tier,
    progress:  Math.min(100, Math.round((totalPoints / tier.points) * 100)),
    remaining: Math.max(0, tier.points - totalPoints),
    achieved:  totalPoints >= tier.points,
  }))
}

export function getCurrentTier(totalPoints) {
  let current = null
  for (const tier of TIERS) {
    if (totalPoints >= tier.points) current = tier
  }
  return current
}

export function getNextTier(totalPoints) {
  for (const tier of TIERS) {
    if (totalPoints < tier.points) return tier
  }
  return null
}

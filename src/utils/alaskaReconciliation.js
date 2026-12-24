import { readRecords } from './csv.js'
import { countsTowardStatus, isFlight, isManualFlight, getToday, getMonthEnd, getCardMonths, getStatusBreakdown } from './calculations.js'
import { isStatementBacked } from './statementCoverage.js'
import { isLinkedFlightBonus } from './flightBonuses.js'

export const isFlightBonusCredit = row => !!row.linkedFlightId || row.kind === 'other'
  && /(?:GLOBAL LOCALS.*BONUS|FLIGHT.*BONUS|BONUS.*FLIGHT)/i.test(row.label)

const headers = ['Date', 'Activity', 'Status', 'Points', 'Bonus Points', 'Total Points', 'Status Points']
const pointsPattern = /^-?(?:\d+|\d{1,3}(?:,\d{3})+)$/
const activityStatuses = new Set(['credited', 'redeemed', 'redeposited'])

function parseDate(value) {
  const parts = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value)
  if (!parts) return null
  const [, month, day, year] = parts
  const date = `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  const parsed = new Date(date)
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === date ? date : null
}

function flightKey(date, flightNumber, origin, destination) {
  const flight = /^([A-Z0-9]{2})\s*0*(\d{1,4})([A-Z]?)$/i.exec((flightNumber || '').trim())
  if (!date || !flight || !origin || !destination) return null
  return [date, flight[1], flight[2], flight[3], origin, destination].join('|').toUpperCase()
}

export function parseAlaskaActivity(text) {
  const [header, ...records] = readRecords(text)
  if (!header || header.length !== headers.length || !headers.every((name, i) => header[i] === name)) {
    throw new Error('Choose a Points Activity CSV from Alaska with a Status Points column.')
  }

  const rows = []
  for (let i = 0; i < records.length; i++) {
    let record = records[i]
    const next = records[i + 1]
    // Alaska sometimes writes an unquoted newline inside the activity description.
    if (record.length === 2 && parseDate(record[0]) && next?.length === 6 && !parseDate(next[0])) {
      record = [record[0], `${record[1]} ${next[0]}`, ...next.slice(1)]
      i++
    }
    // Some activity descriptions contain unquoted commas. The export's
    // status and four numeric columns still identify the end of the record.
    if (record.length > headers.length && activityStatuses.has(record.at(-5).toLowerCase()) &&
      record.slice(-4).every(value => pointsPattern.test(value))) {
      record = [record[0], record.slice(1, -5).join(', '), ...record.slice(-5)]
    }
    const [rawDate, activity, status, basePoints, bonusPoints, totalPoints, rawPoints] = record
    const date = parseDate(rawDate)
    if (record.length !== 7 || !date || !activity || !pointsPattern.test(rawPoints)) {
      throw new Error(`Alaska CSV record ${i + 2} could not be read. Check the export before comparing totals.`)
    }
    const points = Number(rawPoints.replaceAll(',', ''))
    if (!Number.isSafeInteger(points)) throw new Error('The CSV contains an invalid Status Points amount.')
    const route = /\b([A-Z]{3})[-–]([A-Z]{3})\b(?:\s+([A-Z0-9]{2}\s*\d{1,4}[A-Z]?)\b)?/i.exec(activity)
    let kind = 'other'
    if (route) kind = 'flight'
    else if (/\bCARD\s+\d{4}\s+STATUS POINTS\b/i.test(activity)) kind = 'card'
    else if (/\bCARD ANNIVERSARY STATUS POINTS\b/i.test(activity)) kind = 'bonus'
    rows.push({
      id: i,
      date,
      status,
      points,
      rewardPoints: [basePoints, bonusPoints, totalPoints].map(value => value.replaceAll(',', '')),
      kind,
      key: route ? flightKey(date, route[3], route[1], route[2]) : null,
      label: route ? [route[3], `${route[1]} → ${route[2]}`].filter(Boolean).join(' · ') : activity,
    })
  }

  if (!rows.length) throw new Error('This export has no activity rows.')
  const dates = rows.map(row => row.date).sort()
  return { start: dates[0], end: dates.at(-1), rows: rows.filter(row => row.points !== 0 ||
    (row.status.toLowerCase() === 'credited' && (row.key || row.kind === 'card' || row.kind === 'bonus'))) }
}

function cardSpendPoints(months) {
  return months.reduce((total, month) => total + month.spendPoints, 0)
}

function plaidSpendEstimate(activities, periods, year, start, end, months, includeMonth = () => true) {
  const latestByCard = new Map()
  for (const period of periods) {
    const end = latestByCard.get(period.accountLast4)
    if (!end || period.end > end) latestByCard.set(period.accountLast4, period.end)
  }
  const cutoffs = new Set()
  const plaidOutside = new Set()
  for (const activity of activities) {
    const cutoff = latestByCard.get(activity.cardLast4)
    if (cutoff && activity.date > cutoff && activity.date >= start && activity.date <= end &&
      activity.type === 'card_spend' && !activity.excludedFromCardPoints && !isStatementBacked(activity) &&
      (activity.source === 'plaid' || activity.plaidTxId || activity.plaidTxAliases?.length)) {
      cutoffs.add(cutoff)
      plaidOutside.add(activity)
    }
  }
  if (!plaidOutside.size) return { points: 0, statementCutoff: null }
  const withoutPlaidOutside = getCardMonths(activities.filter(activity => !plaidOutside.has(activity)), year, end).filter(includeMonth)
  return {
    points: cardSpendPoints(months) - cardSpendPoints(withoutPlaidOutside),
    statementCutoff: cutoffs.size === 1 ? [...cutoffs][0] : null,
  }
}

function dateCovered(report, date) {
  return report.ranges ? report.ranges.some(({ start, end }) => date >= start && date <= end)
    : date >= report.start && date <= report.end
}

export function compareStatusTotals(report, activities, year, today = getToday(), periods = []) {
  const end = report.end < today ? report.end : today
  if (end < report.start) return null

  const yearActivities = activities.filter(activity => activity.year === year)
  const beforeStart = new Date(Date.parse(report.start) - 86400000).toISOString().slice(0, 10)
  const beforeMonths = getCardMonths(activities, year, beforeStart)
  const throughMonths = getCardMonths(activities, year, end)
  const currentMonths = end === today ? throughMonths : getCardMonths(activities, year, today)
  const alaska = { flights: 0, card: 0, bonus: 0, misc: 0 }
  const miscActivities = activities.filter(activity => activity.type === 'misc')
  let cardEnd = null
  for (const row of report.rows) {
    if (row.date < report.start || row.date > end) continue
    const linkedCredit = row.kind === 'other' ? findMiscActivity(row, miscActivities, report.rows) : null
    const group = row.kind === 'flight' || linkedCredit && isLinkedFlightBonus(linkedCredit, activities) ? 'flights' : row.kind === 'other' ? 'misc' : row.kind
    alaska[group] += row.points
    if (group === 'card' && (!cardEnd || row.date > cardEnd)) cardEnd = row.date
  }
  const cardThroughMonths = cardEnd === end ? throughMonths : cardEnd ? getCardMonths(activities, year, cardEnd) : beforeMonths
  const trackerAt = (months, date) => {
    const points = getStatusBreakdown(yearActivities, months, date, activities)
    const card = cardSpendPoints(months)
    return { flights: points.flights.earned, card, bonus: points.card.earned - card, misc: points.misc.earned }
  }
  const before = trackerAt(beforeMonths, beforeStart)
  const through = trackerAt(throughMonths, end)
  through.card = cardSpendPoints(cardThroughMonths)
  const current = trackerAt(currentMonths, today)
  const uncovered = { flights: 0, card: 0, bonus: 0, misc: 0 }
  const isComparedMonth = month => !report.ranges || (month.close <= cardEnd && dateCovered(report, month.close))
  const comparedMonths = cardThroughMonths.filter(isComparedMonth)
  if (report.ranges && cardEnd) {
    before.card = cardSpendPoints(currentMonths.filter(month => month.close < report.start))
    through.card = before.card + cardSpendPoints(cardThroughMonths.filter(month => month.close >= report.start && month.close <= cardEnd))
    uncovered.card = through.card - before.card - cardSpendPoints(comparedMonths)
  }
  for (let index = 1; index < (report.ranges?.length || 0); index++) {
    const gapStart = report.ranges[index - 1].end
    if (gapStart >= end) break
    const nextStart = report.ranges[index].start
    const gapEnd = nextStart > end ? end : new Date(Date.parse(nextStart) - 86400000).toISOString().slice(0, 10)
    const beforeGap = trackerAt(getCardMonths(activities, year, gapStart), gapStart)
    const throughGap = trackerAt(getCardMonths(activities, year, gapEnd), gapEnd)
    for (const group of ['flights', 'bonus', 'misc']) uncovered[group] += throughGap[group] - beforeGap[group]
  }

  const groups = Object.keys(alaska).map(group => {
    const tracker = through[group] - before[group] - uncovered[group]
    return {
      group, alaska: alaska[group], tracker, difference: tracker - alaska[group],
      before: before[group], after: current[group] - through[group], current: current[group],
    }
  })
  const totals = Object.fromEntries(['alaska', 'tracker', 'difference', 'before', 'after', 'current']
    .map(field => [field, groups.reduce((sum, group) => sum + group[field], 0)]))
  const compareStart = report.ranges ? `${report.start.slice(0, 7)}-01` : report.start
  const plaidCompared = cardEnd ? plaidSpendEstimate(activities, periods, year, compareStart, cardEnd, comparedMonths, isComparedMonth) : null
  const laterStart = cardEnd ? new Date(Date.parse(cardEnd) + 86400000).toISOString().slice(0, 10) : report.start
  const plaidLater = plaidSpendEstimate(activities, periods, year, laterStart, today, currentMonths)
  return { end, cardEnd, groups, totals, plaidCompared, plaidLater, uncovered }
}

export function cardSpendReviewItems(activities, date, today = getToday()) {
  const [year, month] = date.split('-').map(Number)
  // Include the three posting days on either side of the calendar month.
  const first = new Date(Date.UTC(year, month - 1, -2)).toISOString().slice(0, 10)
  const last = new Date(Date.UTC(year, month, 3)).toISOString().slice(0, 10)
  const monthKey = date.slice(0, 7)
  const charges = activities.filter(item => item.type === 'card_spend' &&
    item.date >= first && item.date <= last && item.date <= today)
    .sort((a, b) => a.date.localeCompare(b.date))
  return {
    month: charges.filter(item => item.date.startsWith(monthKey)),
    nearby: charges.filter(item => !item.date.startsWith(monthKey)),
  }
}

export function miscKey(date, label, points) {
  return JSON.stringify([date, label.trim().replace(/\s+/g, ' ').toUpperCase(), points])
}

function findMiscActivity(row, activities, rows) {
  if (!row.label) return null
  const key = miscKey(row.date, row.label, row.points)
  const currentKeys = new Set(rows.filter(credit => credit.kind === 'other')
    .map(credit => miscKey(credit.date, credit.label || '', credit.points)))
  const earlierKeys = (row.previousPoints || []).map(points => miscKey(row.date, row.label, points))
    .filter(previous => !currentKeys.has(previous))
  return activities.find(activity => activity.alaskaActivityKey === key
    || miscKey(activity.date, activity.description || '', activity.statusPoints) === key)
    || activities.find(activity => earlierKeys.includes(activity.alaskaActivityKey))
}

function flightDayRoute(key) {
  if (!key) return null
  const [date, , , , origin, destination] = key.split('|')
  return `${date}|${origin}|${destination}`
}

export function alaskaFlightCorrection(flight, row) {
  return {
    activity: flight,
    data: { statusPoints: row.points, alaskaFlightKey: row.key,
      ...(flight.statusPointsSource === 'manual' && { statusPointsSource: null }) },
  }
}

export function compareAlaskaActivity(report, activities, { today = getToday() } = {}) {
  const years = new Set([Number(report.start.slice(0, 4)), Number(report.end.slice(0, 4))])
  const charges = activities.filter(item => item.type === 'card_spend' && item.date && item.date <= today)
  const cardMonths = [...years].flatMap(year => getCardMonths(charges, year, today))
    .filter(month => month.close && month.close <= today && dateCovered(report, month.close))
  const byClose = new Map(cardMonths.map(month => [month.close, month]))
  const cardCreditsByMonth = new Map()
  for (const row of report.rows) {
    if (row.kind !== 'card') continue
    const month = row.date.slice(0, 7)
    cardCreditsByMonth.set(month, (cardCreditsByMonth.get(month) || 0) + 1)
  }

  const availableFlights = activities.filter(a => isFlight(a) && !isManualFlight(a) &&
    countsTowardStatus(a, today) && a.date && a.date <= today && years.has(Number(a.date.slice(0, 4))))
  const flights = availableFlights.filter(a => dateCovered(report, a.date))
  const bonuses = activities.filter(activity => activity.type === 'anniversary_bonus' && activity.date <= today)
  const misc = activities.filter(activity => activity.type === 'misc')
  const miscCounts = new Map()
  for (const row of report.rows) {
    if (row.kind !== 'other') continue
    const key = miscKey(row.date, row.label, row.points)
    miscCounts.set(key, (miscCounts.get(key) || 0) + 1)
  }
  const alaskaCounts = new Map()
  const alaskaBonuses = report.rows.filter(row => row.kind === 'bonus')
  for (const row of report.rows) {
    if (row.key) alaskaCounts.set(row.key, (alaskaCounts.get(row.key) || 0) + 1)
  }

  const byKey = new Map()
  const unmatchedByRoute = new Map()
  const manualFlightOptions = []
  for (const flight of availableFlights) {
    const key = flightKey(flight.date, flight.flightNumber, flight.origin, flight.destination)
    const route = flightDayRoute(key)
    const alias = flight.alaskaFlightKey
    const effectiveKey = alaskaCounts.has(alias) ? alias : key
    if (effectiveKey) byKey.set(effectiveKey, [...(byKey.get(effectiveKey) || []), flight])
    if (!alaskaCounts.has(effectiveKey) && !alias) {
      manualFlightOptions.push(flight)
      if (route) unmatchedByRoute.set(route, [...(unmatchedByRoute.get(route) || []), flight])
    }
  }
  const unmatchedCreditsByRoute = new Map()
  for (const row of report.rows) {
    if (!row.key || byKey.has(row.key) || row.points <= 0 || row.status.toLowerCase() !== 'credited') continue
    const route = flightDayRoute(row.key)
    unmatchedCreditsByRoute.set(route, (unmatchedCreditsByRoute.get(route) || 0) + 1)
  }

  const matchedFlightIds = new Set()
  const rows = report.rows.map(row => {
    const candidates = byKey.get(row.key) || []
    const duplicate = candidates.length > 1 || alaskaCounts.get(row.key) > 1
    const flight = !duplicate ? candidates[0] : undefined
    if (flight) matchedFlightIds.add(flight.id)
    const route = flightDayRoute(row.key)
    const alternatives = unmatchedByRoute.get(route) || []
    const suggestedFlight = !flight && !duplicate && alternatives.length === 1 && unmatchedCreditsByRoute.get(route) === 1
      ? alternatives[0] : undefined
    let bonus
    if (row.kind === 'bonus') {
      const year = row.date.slice(0, 4)
      const sameYear = bonuses.filter(activity => activity.date.startsWith(year))
      const sameDate = sameYear.filter(activity => activity.date === row.date)
      if (sameDate.length === 1 && alaskaBonuses.filter(credit => credit.date === row.date).length === 1) {
        bonus = sameDate[0]
      } else if (sameYear.length === 1 && alaskaBonuses.filter(credit => credit.date.startsWith(year)).length === 1) {
        bonus = sameYear[0]
      }
    }
    const key = row.kind === 'other' ? miscKey(row.date, row.label, row.points) : null
    const existingMisc = key ? findMiscActivity(row, misc, report.rows) : null
    // A manually entered credit may have a shorter description. Flag a possible
    // overlap for review instead of assuming it should be imported a second time.
    const possibleMisc = key && misc.some(activity => activity.statusPoints === row.points
      && Math.abs(Date.parse(activity.date) - Date.parse(row.date)) <= 2 * 86400000
      && (!activity.alaskaActivityKey || /\bLYFT\b/i.test(row.label) && /\bLYFT\b/i.test(activity.description || '')))
    const possibleDuplicate = !!key && !existingMisc && (possibleMisc || miscCounts.get(key) > 1)
    const matchedActivity = flight || bonus || existingMisc
    const isCard = row.kind === 'card'
    const cardMonth = isCard ? byClose.get(row.date) : undefined
    const uniqueCardCredit = cardCreditsByMonth.get(row.date.slice(0, 7)) === 1
    const trackerPoints = isCard
      ? (uniqueCardCredit && row.date <= today && row.date === getMonthEnd(row.date) ? cardMonth?.spendPoints ?? 0 : null)
      : (matchedActivity ? matchedActivity.statusPoints || 0 : null)
    const result = trackerPoints !== null ? (trackerPoints === row.points ? 'Match' : 'Points differ')
      : !row.key || duplicate || suggestedFlight ? 'Needs review' : 'Alaska only'
    let change = null
    const positiveCredit = row.date <= today && row.status.toLowerCase() === 'credited' && row.points > 0
    const canChooseFlight = positiveCredit && !!row.key && !flight && !duplicate
    if (positiveCredit) {
      if (flight && trackerPoints !== row.points) change = alaskaFlightCorrection(flight, row)
      if (suggestedFlight) change = alaskaFlightCorrection(suggestedFlight, row)
      if (existingMisc && trackerPoints !== row.points && miscCounts.get(key) === 1) {
        change = { activity: existingMisc, data: { statusPoints: row.points, alaskaActivityKey: key } }
      }
      if (key && !existingMisc && !possibleDuplicate && /^(?:POINTS\.COM\s|GLOBAL LOCALS\b)/i.test(row.label)) {
        change = { data: { type: 'misc', date: row.date, description: row.label, statusPoints: row.points, alaskaActivityKey: key } }
      }
    }
    return { ...row, trackerPoints, result, cardMonth, change, trackerDate: bonus?.date, trackerFlightId: flight?.id, trackerActivityId: matchedActivity?.id,
      linkedFlightId: existingMisc && isLinkedFlightBonus(existingMisc, activities) ? existingMisc.linkedFlightId : null,
      suggestedFlight, canChooseFlight, possibleDuplicate }
  }).filter(row => row.points !== 0 || row.trackerPoints !== null || row.result === 'Needs review')
  const cardRows = rows.filter(row => row.kind === 'card')
  for (const month of cardMonths) {
    if (cardCreditsByMonth.has(month.close.slice(0, 7))) continue
    const result = month.spendPoints === 0 && month.carry < 0 ? 'N/A' : 'No Alaska credit in CSV'
    cardRows.push({ id: month.close, date: month.close, points: null, trackerPoints: month.spendPoints, result, cardMonth: month })
  }
  cardRows.sort((a, b) => b.date.localeCompare(a.date))

  const trackerOnly = flights.filter(flight => flight.statusPoints && !matchedFlightIds.has(flight.id))
  const totals = { alaska: 0, compared: 0, difference: 0, unresolved: 0, unresolvedPoints: 0 }
  for (const row of rows) {
    totals.alaska += row.points
    if (row.trackerPoints === null) {
      totals.unresolved++
      totals.unresolvedPoints += row.points
    } else {
      totals.compared++
      totals.difference += row.trackerPoints - row.points
    }
  }
  return { rows, cardRows, trackerOnly, totals, manualFlightOptions }
}

// A check reflects the current saved ledger, not merely a historical import tag.
export function verifiedAlaskaActivityIds(comparison, today = getToday()) {
  const rows = comparison?.rows || []
  const counts = new Map()
  for (const row of rows) {
    if (row.trackerActivityId) counts.set(row.trackerActivityId, (counts.get(row.trackerActivityId) || 0) + 1)
  }
  return new Set(rows.filter(row => row.result === 'Match' && row.status.toLowerCase() === 'credited'
    && row.date <= today && counts.get(row.trackerActivityId) === 1)
    .map(row => row.trackerActivityId).filter(Boolean))
}

import { countsTowardStatus, isFlight, isManualFlight, getToday, getCardCycles, getStatementClose, summarizeCardCycle } from './calculations.js'

const headers = ['Date', 'Activity', 'Status', 'Points', 'Bonus Points', 'Total Points', 'Status Points']
const pointsPattern = /^-?(?:\d+|\d{1,3}(?:,\d{3})+)$/
const activityStatuses = new Set(['credited', 'redeemed', 'redeposited'])

function readRecords(text) {
  const records = []
  let row = []
  let field = ''
  let quoted = false
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') + '\n'
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (quoted) {
      if (char === '"' && source[i + 1] === '"') {
        field += '"'
        i++
      } else if (char === '"') quoted = false
      else field += char
    } else if (char === '"' && !field) {
      quoted = true
    } else if (char === ',' || char === '\n') {
      row.push(field.trim())
      field = ''
      if (char === '\n') {
        if (row.some(Boolean)) records.push(row)
        row = []
      }
    } else {
      field += char
    }
  }
  if (quoted) throw new Error('The CSV contains an unclosed quoted field.')
  return records
}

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
    const [rawDate, activity, status, , , , rawPoints] = record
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

export const spendRules = [
  { id: 'periodNearest', label: 'Period · nearest' },
  { id: 'periodDown', label: 'Period · round down' },
  { id: 'periodUp', label: 'Period · round up' },
  { id: 'transactionNearest', label: 'Each transaction · nearest' },
  { id: 'transactionDown', label: 'Each transaction · truncate' },
  { id: 'carry', label: 'Period · carry remainder' },
]

export function calculateSpendRules(charges, carryIn = 0) {
  const cents = charges.map(charge => Math.round((charge.amount || 0) * 100))
  const total = cents.reduce((sum, amount) => sum + amount, 0)
  const carry = Math.floor((total + carryIn) / 200)
  return {
    points: {
      periodNearest: Math.round(total / 200),
      periodDown: Math.floor(total / 200),
      periodUp: Math.ceil(total / 200),
      transactionNearest: cents.reduce((sum, amount) => sum + Math.sign(amount) * Math.round(Math.abs(amount) / 200), 0),
      transactionDown: cents.reduce((sum, amount) => sum + Math.trunc(amount / 200), 0),
      carry,
    },
    carryOut: total + carryIn - carry * 200,
  }
}

export function getSpendAssignments(rows, period) {
  const owners = new Map()
  const transactions = new Map()
  for (const row of rows) {
    const estimate = row.spendComparison?.[period]
    if (!estimate) continue
    for (const charge of estimate.charges) {
      owners.set(charge.id, estimate.close)
      transactions.set(charge.id, charge)
    }
    for (const charge of estimate.nearby) transactions.set(charge.id, charge)
  }
  return { owners, transactions }
}

export function toggleSpendAssignment(overrides, defaults, transactionId, periodClose) {
  const original = defaults.get(transactionId) ?? null
  const owner = overrides.has(transactionId) ? overrides.get(transactionId) : original
  if (owner !== null && owner !== periodClose) return overrides
  const next = new Map(overrides)
  const destination = owner === periodClose ? null : periodClose
  if (destination === original) next.delete(transactionId)
  else next.set(transactionId, destination)
  return next
}

export function getAdjustedCarry(estimate, adjustments) {
  let carry = estimate.carryIn
  const year = estimate.close.slice(0, 4)
  for (const [close, cents] of adjustments) {
    if (close < estimate.close && close.startsWith(year + '-')) carry += cents
  }
  return ((carry % 200) + 200) % 200
}

export function scoreSpendRules(rows) {
  const comparable = rows.filter(row => row.points > 0 &&
    row.spendComparison?.statement?.charges.length && row.spendComparison?.calendar?.charges.length)
  return {
    count: comparable.length,
    rules: spendRules.map(rule => ({
      ...rule,
      scores: Object.fromEntries(['statement', 'calendar'].map(period => {
        const errors = comparable.map(row =>
          Math.abs(row.spendComparison[period].rulePoints[rule.id] - row.points))
        return [period, {
          matches: errors.filter(error => error === 0).length,
          error: errors.reduce((sum, error) => sum + error, 0),
        }]
      })),
    })),
  }
}

const boundaryDays = 3

function offsetDate(date, days) {
  const result = new Date(date)
  result.setUTCDate(result.getUTCDate() + days)
  return result.toISOString().slice(0, 10)
}

export function compareAlaskaActivity(report, activities, { closingDay, today = getToday() } = {}) {
  const years = new Set()
  for (const row of report.rows) {
    if (row.kind !== 'card') continue
    const year = Number(row.date.slice(0, 4))
    years.add(year - 1)
    years.add(year)
  }
  const charges = activities.filter(item => item.type === 'card_spend' && item.date && item.date <= today)
  function closedPeriods(day) {
    return [...years].flatMap(year => getCardCycles(charges, year, day))
      .filter(cycle => cycle.close && cycle.close <= today)
      .map(cycle => ({ close: cycle.close, points: summarizeCardCycle(cycle.items, cycle.close, today).earned, charges: cycle.items }))
      .sort((a, b) => b.close.localeCompare(a.close))
  }

  function indexPeriods(day) {
    const periods = closedPeriods(day).sort((a, b) => a.close.localeCompare(b.close))
    let previousYear
    let carry = 0
    return new Map(periods.map(period => {
      const year = period.close.slice(0, 4)
      if (year !== previousYear) carry = 0
      previousYear = year
      const carryIn = carry
      carry = calculateSpendRules(period.charges, carryIn).carryOut
      return [period.close, { ...period, carryIn, carryOut: carry }]
    }))
  }

  const statements = indexPeriods(closingDay)
  const calendarMonths = indexPeriods(null)

  function withBoundaryCharges(periods, close, day) {
    if (close > today) return undefined
    const period = periods.get(close)
    const firstOfMonth = close.slice(0, 7) + '-01'
    const previousMonth = offsetDate(firstOfMonth, -1).slice(0, 7) + '-01'
    const previousClose = getStatementClose(previousMonth, day)
    const start = offsetDate(previousClose, 1)
    const earliest = offsetDate(start, -boundaryDays)
    const latest = offsetDate(close, boundaryDays)
    const nearby = charges.filter(charge =>
      (charge.date >= earliest && charge.date < start) ||
      (charge.date > close && charge.date <= latest))
    if (!period && !nearby.length) return undefined
    const periodCharges = period?.charges ?? []
    const previousPeriod = [...periods.values()].findLast(item =>
      item.close < close && item.close.slice(0, 4) === close.slice(0, 4))
    const carryIn = period?.carryIn ?? previousPeriod?.carryOut ?? 0
    const { points: rulePoints } = calculateSpendRules(periodCharges, carryIn)
    return { close, points: period?.points ?? 0, charges: periodCharges, nearby, carryIn, rulePoints }
  }
  const cardCreditsByMonth = new Map()
  for (const row of report.rows) {
    if (row.kind !== 'card') continue
    const month = row.date.slice(0, 7)
    cardCreditsByMonth.set(month, (cardCreditsByMonth.get(month) || 0) + 1)
  }
  const flights = activities.filter(a => isFlight(a) && !isManualFlight(a) &&
    countsTowardStatus(a, today) && a.date <= today &&
    a.date >= report.start && a.date <= report.end)
  const byKey = new Map()
  for (const flight of flights) {
    const key = flightKey(flight.date, flight.flightNumber, flight.origin, flight.destination)
    if (key) byKey.set(key, [...(byKey.get(key) || []), flight])
  }
  const bonuses = new Map()
  for (const activity of activities) {
    if (activity.type === 'anniversary_bonus' && activity.date <= today) {
      bonuses.set(activity.date, [...(bonuses.get(activity.date) || []), activity])
    }
  }
  const alaskaCounts = new Map()
  const alaskaBonusCounts = new Map()
  for (const row of report.rows) {
    if (row.key) alaskaCounts.set(row.key, (alaskaCounts.get(row.key) || 0) + 1)
    if (row.kind === 'bonus') alaskaBonusCounts.set(row.date, (alaskaBonusCounts.get(row.date) || 0) + 1)
  }

  const rows = report.rows.map(row => {
    const candidates = byKey.get(row.key) || []
    const duplicate = candidates.length > 1 || alaskaCounts.get(row.key) > 1
    const flight = !duplicate ? candidates[0] : undefined
    const bonusCandidates = row.kind === 'bonus' ? bonuses.get(row.date) || [] : []
    const bonus = bonusCandidates.length === 1 && alaskaBonusCounts.get(row.date) === 1 ? bonusCandidates[0] : undefined
    const matchedActivity = flight || bonus
    const trackerPoints = matchedActivity ? matchedActivity.statusPoints || 0 : null
    const result = trackerPoints !== null ? (trackerPoints === row.points ? 'Match' : 'Points differ')
      : !row.key || duplicate ? 'Needs review' : 'Alaska only'
    const month = row.date.slice(0, 7)
    const canComparePeriods = row.kind === 'card' && row.date === getStatementClose(row.date, null) &&
      cardCreditsByMonth.get(month) === 1
    const statementClose = canComparePeriods ? getStatementClose(month + '-01', closingDay) : null
    const spendComparison = canComparePeriods ? {
      statement: withBoundaryCharges(statements, statementClose, closingDay),
      calendar: withBoundaryCharges(calendarMonths, row.date, null),
    } : null
    return { ...row, trackerPoints, result, spendComparison }
  }).filter(row => row.points !== 0 || row.trackerPoints !== null || row.result === 'Needs review' ||
    (row.kind === 'card' && (row.spendComparison?.statement || row.spendComparison?.calendar)))
  const trackerOnly = flights.filter(flight => {
    if (!flight.statusPoints) return false
    const key = flightKey(flight.date, flight.flightNumber, flight.origin, flight.destination)
    return !alaskaCounts.has(key)
  })
  const totals = { alaska: 0, compared: 0, difference: 0, unresolved: 0, unresolvedPoints: 0 }
  for (const row of rows) {
    totals.alaska += row.points
    if (row.kind === 'card') continue
    if (row.trackerPoints === null) {
      totals.unresolved++
      totals.unresolvedPoints += row.points
    } else {
      totals.compared++
      totals.difference += row.trackerPoints - row.points
    }
  }
  return { rows, trackerOnly, totals }
}

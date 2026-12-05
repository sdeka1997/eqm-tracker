import { readRecords } from './csv.js'

function validDate(date) {
  const parsed = new Date(date)
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && Number.isFinite(+parsed)
    && parsed.toISOString().slice(0, 10) === date
}

export function parseCardStatement(text) {
  const [header, ...records] = readRecords(text)
  if (header?.join(',').toLowerCase() !== 'purchase date,posting date,description,amount,eligibility' || !records.length) {
    throw new Error('Use a bank statement CSV with Purchase Date, Posting Date, Description, Amount, Eligibility.')
  }
  return records.map(([purchaseDate, date, notes, amount, eligibility, ...extra], index) => {
    if (!validDate(purchaseDate) || !validDate(date) || purchaseDate > date || !notes
      || !/^-?\d+\.\d{2}$/.test(amount) || !['eligible', 'excluded'].includes(eligibility) || extra.length
      || !Number.isSafeInteger(Math.round(Number(amount) * 100))) {
      throw new Error(`Invalid bank statement entry on data row ${index + 1}.`)
    }
    return { purchaseDate, date, notes, amount: Number(amount), excludedFromCardPoints: eligibility === 'excluded' }
  })
}

function merchantWords(description = '') {
  return description.toUpperCase().match(/[A-Z]+/g) || []
}

function sameMerchant(a, b) {
  const left = merchantWords(a)
  const right = merchantWords(b)
  return left.length > 0 && right.length > 0
    && left.slice(0, 2).join(' ') === right.slice(0, 2).join(' ')
}

// Alaska ticket numbers start with 027 and contain 13 digits. Statement
// descriptions can append a city directly after the number.
export function alaskaTicketNumber(description) {
  const match = /(?:^|\D)(027)[ -]?(\d{10})(?!\d)/.exec(description || '')
  return match ? match[1] + match[2] : null
}

export function matchCardStatement(rows, activities) {
  const byAmount = new Map()
  for (const activity of activities) {
    if (activity.type !== 'card_spend' || !activity.date || activity.statementDuplicate) continue
    const amount = Math.round(activity.amount * 100)
    if (!byAmount.has(amount)) byAmount.set(amount, [])
    byAmount.get(amount).push({
      activity,
      ticket: activity.airlineTicketNumber || alaskaTicketNumber(activity.notes),
      dates: [activity.date, activity.purchaseDate, activity.postedDate].filter(Boolean),
    })
  }

  const matchedByTicket = new Set()
  const matches = rows.map(row => {
    const ticket = alaskaTicketNumber(row.notes)
    const pool = byAmount.get(Math.round(row.amount * 100)) || []
    const exactDate = ({ dates }) => dates.includes(row.purchaseDate) || dates.includes(row.date)
    let ticketMatches = ticket ? pool.filter(candidate => candidate.ticket === ticket) : []
    if (ticketMatches.some(exactDate)) ticketMatches = ticketMatches.filter(exactDate)
    else ticketMatches = ticketMatches.filter(({ dates }) => dates.some(date =>
      Math.abs(Date.parse(date) - Date.parse(row.date)) <= 7 * 86400000))
    if (ticketMatches.length) {
      for (const { activity } of ticketMatches) matchedByTicket.add(activity.id)
      return { row, candidates: ticketMatches.map(({ activity }) => activity), ticketMatch: true }
    }
    const candidates = pool.filter(candidate => exactDate(candidate)
      && (!ticket || !candidate.ticket)
      && sameMerchant(candidate.activity.notes, row.notes)).map(({ activity }) => activity)
    return { row, candidates }
  })
  return matches.map(match => match.ticketMatch ? match : {
    ...match,
    candidates: match.candidates.filter(activity => !matchedByTicket.has(activity.id)),
  })
}

export function statementCorrection(row, activity) {
  if (row.date === activity.date && row.excludedFromCardPoints === !!activity.excludedFromCardPoints) return null
  return {
    date: row.date,
    postedDate: row.date,
    purchaseDate: row.purchaseDate,
    excludedFromCardPoints: row.excludedFromCardPoints,
  }
}

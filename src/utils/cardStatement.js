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

function merchantKey(description = '') {
  const name = (description || '').toUpperCase()
    .replace(/^(?:TST|SQ|ETSY\.COM)\s*\*\s*/, '')
    .replace(/['’]/g, '')
  if (/^ALASKA\s*AIR/.test(name)) return 'ALASKA AIRLINES'
  if (/^AMERICAN\s*AIR/.test(name)) return 'AMERICAN AIRLINES'
  return (name.match(/[A-Z]+/g) || []).slice(0, 2).join(' ')
}

function sameMerchant(bankDescription, trackerDescription) {
  const seller = /^ETSY\.COM\s*\*\s*([A-Z0-9]+)/i.exec(bankDescription)?.[1]
  if (seller && seller.toUpperCase() === trackerDescription?.trim().toUpperCase()) return true
  const bankKey = merchantKey(bankDescription)
  return !!bankKey && bankKey === merchantKey(trackerDescription)
}

function matchesShortenedMerchant(bankDescription, trackerDescription) {
  function normalize(description) {
    return (description || '').toUpperCase()
      .replace(/^(?:TST|SQ|DP|ETSY\.COM)\s*\*\s*/, '')
      .replace(/([A-Z])['’?](?=[A-Z])/g, '$1')
      .replace(/[^A-Z0-9]+/g, ' ')
      .trim()
  }

  const bank = normalize(bankDescription)
  const tracker = normalize(trackerDescription)
  if (tracker.length >= 5 && (bank === tracker || bank.startsWith(`${tracker} `))) return true

  // A descriptor such as ORCA*00… uses the asterisk to separate its brand and reference.
  const brand = /^([A-Z0-9]{4,})\s*\*/i.exec(bankDescription)?.[1]?.toUpperCase()
  return !!brand && brand === tracker
}

// Alaska ticket numbers start with 027 and contain 13 digits. Statement
// descriptions can append a city directly after the number.
export function alaskaTicketNumber(description) {
  const match = /(?:^|\D)(027)[ -]?(\d{10})(?!\d)/.exec(description || '')
  return match ? match[1] + match[2] : null
}

export function matchCardStatement(rows, activities, plaidTickets = new Map()) {
  const byAmount = new Map()
  for (const activity of activities) {
    if (activity.type !== 'card_spend' || !activity.date || activity.statementDuplicate) continue
    const amount = Math.round(activity.amount * 100)
    if (!byAmount.has(amount)) byAmount.set(amount, [])
    byAmount.get(amount).push({
      activity,
      ticket: activity.airlineTicketNumber || alaskaTicketNumber(activity.notes) || plaidTickets.get(activity.id),
      dates: [activity.date, activity.purchaseDate, activity.postedDate].filter(Boolean),
    })
  }

  const matchedByTicket = new Set()
  const matches = rows.map(row => {
    const ticket = alaskaTicketNumber(row.notes)
    const pool = (byAmount.get(Math.round(row.amount * 100)) || []).filter(({ activity }) =>
      !activity.statementMatchKey || activity.statementMatchKey === row.statementMatchKey)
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
      && (sameMerchant(row.notes, candidate.activity.notes)
        || (candidate.activity.date === row.date && !!candidate.activity.excludedFromCardPoints === row.excludedFromCardPoints
          && matchesShortenedMerchant(row.notes, candidate.activity.notes)))).map(({ activity }) => activity)
    return { row, candidates }
  })
  const available = matches.map(match => match.ticketMatch ? match : {
    ...match,
    candidates: match.candidates.filter(activity => !matchedByTicket.has(activity.id)),
  })

  // Count strong claims before the review adds nearby amount-only suggestions.
  const strongClaims = new Map()
  const postingDateClaims = new Map()
  const matchesWithPostingDates = available.map(match => {
    const { row, candidates } = match
    for (const { id } of candidates) strongClaims.set(id, (strongClaims.get(id) || 0) + 1)
    const sameDayMerchant = candidates.filter(activity => row.date === (activity.postedDate || activity.date)
      && sameMerchant(row.notes, activity.notes))
    for (const { id } of sameDayMerchant) postingDateClaims.set(id, (postingDateClaims.get(id) || 0) + 1)
    return { match, sameDayMerchant }
  })
  return matchesWithPostingDates.map(({ match, sameDayMerchant }) => {
    const { row, candidates } = match
    const [activity] = candidates
    const uniqueStrongMatch = candidates.length === 1 && strongClaims.get(activity.id) === 1
    const uniqueExactMatch = uniqueStrongMatch && row.date === (activity.postedDate || activity.date)
      && row.notes.trim().toUpperCase() === activity.notes?.trim().toUpperCase()
    const sameDayAirlineMatch = !match.ticketMatch && alaskaTicketNumber(row.notes) && sameDayMerchant.length === 1
      && postingDateClaims.get(sameDayMerchant[0].id) === 1 ? sameDayMerchant[0] : null
    return { ...match, uniqueExactMatch, uniqueTicketMatch: uniqueStrongMatch && !!match.ticketMatch, sameDayAirlineMatch }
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

// The occurrence distinguishes identical rows and stays stable when other
// statement periods are included in the upload.
export function identifyStatementRows(rows, accountKey = '') {
  const occurrences = new Map()
  return rows.map(row => {
    const signature = JSON.stringify([accountKey, row.purchaseDate, row.date,
      row.notes.trim().toUpperCase(), Math.round(row.amount * 100)])
    const occurrence = (occurrences.get(signature) || 0) + 1
    occurrences.set(signature, occurrence)
    return { ...row, statementMatchKey: JSON.stringify([signature, occurrence]) }
  })
}

export function sameStatementAmount(row, activity) {
  return Math.round(row.amount * 100) === Math.round(activity.amount * 100)
}

export function historicalPlaidTickets(activities, transactions) {
  const postedById = new Map(transactions.filter(tx => tx.status === 'posted').map(tx => [tx.id, tx]))
  const tickets = new Map()
  for (const activity of activities) {
    if (activity.type !== 'card_spend' || activity.statementDuplicate || !activity.plaidTxId
      || activity.airlineTicketNumber || alaskaTicketNumber(activity.notes)) continue
    const tx = postedById.get(activity.plaidTxId)
    if (!tx || (activity.plaidAccountId && activity.plaidAccountId !== tx.accountId) || !sameStatementAmount(tx, activity)) continue
    const ticket = alaskaTicketNumber(tx.originalDescription)
    if (ticket) tickets.set(activity.id, ticket)
  }
  return tickets
}

export function nearbyStatementEntry(row, activity) {
  return sameStatementAmount(row, activity)
    && [activity.postedDate, activity.date, activity.purchaseDate].some(date =>
      [row.date, row.purchaseDate].some(bankDate =>
        Math.abs(Date.parse(date) - Date.parse(bankDate)) <= 7 * 86400000))
}

export function statementRowIdentity(key) {
  if (!key) return null
  const [signature, occurrence] = JSON.parse(key)
  const [account, ...row] = JSON.parse(signature)
  return { account, fingerprint: JSON.stringify([row, occurrence]) }
}

export function plaidStatementCandidates(transaction, activities) {
  const ticket = transaction.airlineTicketNumber || alaskaTicketNumber(transaction.notes)
  return activities.filter(activity => {
    if (activity.source !== 'bank_statement' || activity.plaidTxId || activity.statementDuplicate) return false
    if (activity.cardLast4 && transaction.cardLast4 && activity.cardLast4 !== transaction.cardLast4) return false
    const statementTicket = activity.airlineTicketNumber || alaskaTicketNumber(activity.notes)
    return (!ticket || !statementTicket || ticket === statementTicket) && nearbyStatementEntry(transaction, activity)
  })
}

export function hasUnreviewedPlaidOverlap(changes, activities) {
  const stagedMatches = new Set(changes.filter(({ activity, data }) => activity && data.statementMatchKey)
    .map(({ activity }) => activity.id))
  const available = activities.filter(activity => activity.type === 'card_spend'
    && !activity.statementMatchKey && !stagedMatches.has(activity.id))
  return changes.some(({ activity, data, rejectedPlaidIds = [] }) => !activity && available.some(row =>
    !rejectedPlaidIds.includes(row.id) && plaidStatementCandidates(row, [data]).length))
}

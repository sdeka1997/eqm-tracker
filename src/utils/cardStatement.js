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

function statementMatchDescription(activity) {
  return activity.plaidOriginalDescription?.trim() || activity.plaidName?.trim() || activity.notes || ''
}

function descriptionKey(description) {
  return description.trim().replace(/\s+/g, ' ').toUpperCase()
}

export function cardActivityTicketNumber(activity) {
  return activity.airlineTicketNumber || alaskaTicketNumber(statementMatchDescription(activity)) || alaskaTicketNumber(activity.notes)
}

export function matchCardStatement(rows, activities, plaidTickets = new Map()) {
  const byAmount = new Map()
  for (const activity of activities) {
    if (activity.type !== 'card_spend' || !activity.date || activity.statementDuplicate) continue
    const amount = Math.round(activity.amount * 100)
    if (!byAmount.has(amount)) byAmount.set(amount, [])
    byAmount.get(amount).push({
      activity,
      ticket: cardActivityTicketNumber(activity) || plaidTickets.get(activity.id),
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
    const candidates = pool.filter(candidate => {
      if (!exactDate(candidate) || (ticket && candidate.ticket)) return false
      const { activity } = candidate
      const description = statementMatchDescription(activity)
      return descriptionKey(row.notes) === descriptionKey(description)
        || sameMerchant(row.notes, description) || sameMerchant(row.notes, activity.notes)
        || (activity.date === row.date && !!activity.excludedFromCardPoints === row.excludedFromCardPoints
          && (matchesShortenedMerchant(row.notes, description) || matchesShortenedMerchant(row.notes, activity.notes)))
    }).map(({ activity }) => activity)
    return { row, candidates }
  })
  const available = matches.map(match => match.ticketMatch ? match : {
    ...match,
    candidates: match.candidates.filter(activity => !matchedByTicket.has(activity.id)),
  })

  // Give an exact source description and posting date priority over merchant-name hints.
  const exactDescriptionIds = new Set()
  const postingDescriptionMatches = available.map(({ row, candidates, ticketMatch }) => {
    const exact = ticketMatch ? [] : candidates.filter(activity => row.date === (activity.postedDate || activity.date)
      && descriptionKey(row.notes) === descriptionKey(statementMatchDescription(activity)))
    for (const { id } of exact) exactDescriptionIds.add(id)
    return exact
  })
  const prioritized = available.map((match, index) => {
    if (match.ticketMatch) return match
    const exact = postingDescriptionMatches[index]
    const candidates = exact.length ? exact : match.candidates.filter(({ id }) => !exactDescriptionIds.has(id))
    return { ...match, candidates }
  })

  // Count strong claims before the review adds nearby amount-only suggestions.
  const strongClaims = new Map()
  const postingDateClaims = new Map()
  const matchesWithPostingDates = prioritized.map(match => {
    const { row, candidates } = match
    for (const { id } of candidates) strongClaims.set(id, (strongClaims.get(id) || 0) + 1)
    const sameDayMerchant = candidates.filter(activity => row.date === (activity.postedDate || activity.date)
      && (sameMerchant(row.notes, statementMatchDescription(activity)) || sameMerchant(row.notes, activity.notes)))
    for (const { id } of sameDayMerchant) postingDateClaims.set(id, (postingDateClaims.get(id) || 0) + 1)
    return { match, sameDayMerchant }
  })
  return matchesWithPostingDates.map(({ match, sameDayMerchant }) => {
    const { row, candidates } = match
    const [activity] = candidates
    const uniqueStrongMatch = candidates.length === 1 && strongClaims.get(activity.id) === 1
    const uniqueExactMatch = uniqueStrongMatch && row.date === (activity.postedDate || activity.date)
      && descriptionKey(row.notes) === descriptionKey(statementMatchDescription(activity))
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
      || cardActivityTicketNumber(activity)) continue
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

function describePlaidTicketLookup(activity, tx, expectedTicket) {
  const savedTicket = cardActivityTicketNumber(activity)
  if (savedTicket) return savedTicket === expectedTicket ? 'Expected ticket already saved' : 'Different ticket already saved'
  if (!activity.plaidTxId) return 'Ledger entry has no Plaid transaction ID'
  if (!tx) return 'Saved ID absent from Plaid history for this card and period'
  if (tx.status !== 'posted') return 'Plaid transaction was still pending'
  if (activity.plaidAccountId && activity.plaidAccountId !== tx.accountId) return 'Plaid account ID differs from saved account ID'
  if (!sameStatementAmount(tx, activity)) return 'Plaid amount differs from ledger amount'
  const description = tx.originalDescription?.trim()
  if (!description) return 'Plaid response had no description'
  const ticket = alaskaTicketNumber(description)
  if (ticket) return ticket === expectedTicket ? 'Expected ticket returned, pair still in review' : 'Different ticket returned'
  const digitRuns = description.match(/\d+/g) || []
  if (!digitRuns.length) return 'Returned description contains no digits'
  const lengths = digitRuns.map(digits => `${digits.length}${digits.startsWith('027') ? ' (027 prefix)' : ''}`)
  return `Returned description has no recognized ticket (digit group lengths ${lengths.join(', ')})`
}

export function plaidTicketReport({ rows, ledger, activities, transactions, ready, recoveredTickets, originalDescriptionsRequested }) {
  const transactionsById = new Map(transactions.map(tx => [tx.id, tx]))
  const readyByRow = new Map(ready.map(({ row, activity }) => [row.statementMatchKey, activity]))
  const usedTickets = new Set(ready.filter(({ row, activity }) =>
    alaskaTicketNumber(row.notes) === recoveredTickets.get(activity.id)).map(({ activity }) => activity.id))
  const missing = []
  for (const row of rows) {
    const ticket = alaskaTicketNumber(row.notes)
    if (!ticket) continue
    const staged = readyByRow.get(row.statementMatchKey)
    const stagedTicket = staged && (cardActivityTicketNumber(staged) || recoveredTickets.get(staged.id))
    if (stagedTicket === ticket) continue
    const returned = transactions.filter(tx => alaskaTicketNumber(tx.originalDescription) === ticket && sameStatementAmount(row, tx))
    const candidates = ledger.filter(activity => nearbyStatementEntry(row, activity)
      && (sameMerchant(row.notes, statementMatchDescription(activity)) || sameMerchant(row.notes, activity.notes)))
    missing.push(`${row.date} · ${row.amount.toFixed(2)} USD · ticket …${ticket.slice(-4)} · ${returned.length} Plaid rows with this ticket and amount`)
    for (const activity of candidates) {
      const reason = describePlaidTicketLookup(activity, transactionsById.get(activity.plaidTxId), ticket)
      missing.push(`  Ledger ${activity.postedDate || activity.date} · ${reason}`)
    }
    if (!candidates.length) missing.push('  No nearby Alaska ledger entry with this amount')
  }
  const unused = activities.filter(({ id }) => recoveredTickets.has(id) && !usedTickets.has(id)).map(activity => {
    const ticket = recoveredTickets.get(activity.id)
    const pending = rows.filter(row => alaskaTicketNumber(row.notes) === ticket && sameStatementAmount(row, activity))
    return `  Ledger ${activity.postedDate || activity.date} · ${activity.amount.toFixed(2)} USD · ticket …${ticket.slice(-4)} · ${pending.length} pending statement rows with this ticket and amount`
  })
  return [
    'Plaid ticket lookup report',
    originalDescriptionsRequested ? 'Original bank descriptions requested from Plaid' : 'Server did not confirm a request for original bank descriptions',
    `${recoveredTickets.size} recovered ledger ticket numbers · ${usedTickets.size} staged statement matches using those numbers`,
    '',
    'Statement entries without a staged ticket match',
    ...(missing.length ? missing : ['  None']),
    '',
    'Recovered ledger tickets without a staged match',
    ...(unused.length ? unused : ['  None']),
  ].join('\n')
}

export function statementRowIdentity(key) {
  if (!key) return null
  const [signature, occurrence] = JSON.parse(key)
  const [account, ...row] = JSON.parse(signature)
  return { account, fingerprint: JSON.stringify([row, occurrence]) }
}

export function plaidStatementCandidates(transaction, activities) {
  const ticket = cardActivityTicketNumber(transaction)
  return activities.filter(activity => {
    if (activity.source !== 'bank_statement' || activity.plaidTxId || activity.statementDuplicate) return false
    if (activity.cardLast4 && transaction.cardLast4 && activity.cardLast4 !== transaction.cardLast4) return false
    const statementTicket = cardActivityTicketNumber(activity)
    return (!ticket || !statementTicket || ticket === statementTicket) && nearbyStatementEntry(transaction, activity)
  })
}

function postingKey(entry) {
  return `${entry.postedDate || entry.date}:${Math.round(entry.amount * 100)}`
}

export function possiblePlaidCopy(incoming, existing) {
  if (existing.type !== 'card_spend' || existing.statementDuplicate
    || !existing.date || !incoming.date || postingKey(incoming) !== postingKey(existing)) return false
  if (incoming.cardLast4 && existing.cardLast4 && incoming.cardLast4 !== existing.cardLast4) return false
  if (incoming.statementAccountKey && existing.statementAccountKey
    && incoming.statementAccountKey !== existing.statementAccountKey) return false
  const incomingTicket = cardActivityTicketNumber(incoming)
  const existingTicket = cardActivityTicketNumber(existing)
  if (incomingTicket && existingTicket) return incomingTicket === existingTicket
  const incomingRaw = descriptionKey(incoming.plaidOriginalDescription || '')
  const existingRaw = descriptionKey(existing.plaidOriginalDescription || '')
  if (incomingRaw && existingRaw) return incomingRaw === existingRaw
  const incomingName = descriptionKey(incoming.plaidMerchantName || incoming.notes || '')
  const existingName = descriptionKey(existing.plaidMerchantName || existing.notes || '')
  return !!incomingName && !!existingName && (incomingName === existingName
    || descriptionKey(statementMatchDescription(incoming)) === descriptionKey(statementMatchDescription(existing)))
}

export function plaidOverlapCandidates(incoming, activities, returnedIds = new Set()) {
  return activities.filter(activity => {
    if (activity.source === 'bank_statement' && !activity.plaidTxId && !activity.plaidTxAliases?.length) {
      return plaidStatementCandidates(incoming, [activity]).length
    }
    return !returnedIds.has(activity.plaidTxId) && !activity.plaidTxAliases?.some(id => returnedIds.has(id))
      && activity.plaidTxId !== incoming.plaidTxId && possiblePlaidCopy(incoming, activity)
  })
}

export function statementDuplicateGroups(rows, retainedByKey, unmatched, card) {
  if (!card?.accountKey) return []
  const groups = new Map()
  for (const row of rows) {
    if (row.excludedFromCardPoints) continue
    const key = postingKey(row)
    if (!groups.has(key)) groups.set(key, { rows: [], copies: [] })
    groups.get(key).rows.push(row)
  }
  for (const activity of unmatched) {
    if (activity.plaidTxId && !activity.statementMatchKey && !activity.plannedAs && !activity.excludedFromCardPoints) {
      groups.get(postingKey(activity))?.copies.push(activity)
    }
  }
  return [...groups.values()].flatMap(({ rows: statementRows, copies }) => {
    if (!copies.length) return []
    const keeps = statementRows.map(row => retainedByKey.get(row.statementMatchKey))
    if (keeps.some(activity => !activity?.plaidTxId || activity.excludedFromCardPoints
      || postingKey(activity) !== postingKey(statementRows[0])
      || (activity.cardLast4 !== card.accountLast4 && activity.statementAccountKey !== card.accountKey))) return []
    const keptIds = new Set(keeps.map(({ id }) => id))
    const keptPlaidIds = new Set(keeps.map(({ plaidTxId }) => plaidTxId))
    if (keptIds.size !== keeps.length || keptPlaidIds.size !== keeps.length) return []
    const eligible = copies.filter(copy => !keptPlaidIds.has(copy.plaidTxId)
      && keeps.some(keep => possiblePlaidCopy(keep, copy)))
    if (!eligible.length || eligible.length > keeps.length
      || new Set(eligible.map(({ plaidTxId }) => plaidTxId)).size !== eligible.length) return []
    // Each proposed copy must have a distinct potential counterpart, even when the UI reviews a whole group.
    const paired = new Map()
    function assign(copy, visited) {
      for (const keep of keeps) {
        if (visited.has(keep.id) || !possiblePlaidCopy(keep, copy)) continue
        visited.add(keep.id)
        if (!paired.has(keep.id) || assign(paired.get(keep.id), visited)) {
          paired.set(keep.id, copy)
          return true
        }
      }
      return false
    }
    if (!eligible.every(copy => assign(copy, new Set()))) return []
    return [{ rows: statementRows, keeps, copies: eligible }]
  })
}

export function compareStatementSpend(statements, year, activities, nextActivities) {
  const yearStart = `${year}-01-01`
  const yearEnd = `${year}-12-31`
  const periods = statements.filter(({ start, end }) => end >= yearStart && start <= yearEnd)
  if (!periods.length) return null

  const { accountKey, accountLast4 } = periods[0]
  const start = periods.reduce((earliest, period) => period.start < earliest ? period.start : earliest, yearEnd)
  const end = periods.reduce((latest, period) => period.end > latest ? period.end : latest, yearStart)
  const covered = date => date >= yearStart && date <= yearEnd
    && periods.some(period => date >= period.start && date <= period.end)
  const months = new Map()
  const totals = { statement: 0, tracker: 0, after: 0 }
  const counts = { statement: 0, tracker: 0 }
  function add(entry, date, field) {
    const month = date.slice(0, 7)
    if (!months.has(month)) months.set(month, { month, statement: 0, tracker: 0, after: 0 })
    const cents = Math.round(entry.amount * 100)
    months.get(month)[field] += cents
    totals[field] += cents
    if (field !== 'after') counts[field]++
  }
  for (const { rows } of periods) {
    for (const row of rows) {
      if (!row.excludedFromCardPoints && covered(row.date)) add(row, row.date, 'statement')
    }
  }
  let unknownCard = 0
  for (const [field, ledger] of [['tracker', activities], ['after', nextActivities]]) {
    for (const activity of ledger) {
      const date = activity.postedDate || activity.date
      if (activity.type !== 'card_spend' || activity.excludedFromCardPoints || activity.statementDuplicate || !covered(date)
        || (activity.cardLast4 && activity.cardLast4 !== accountLast4)
        || (activity.statementAccountKey && activity.statementAccountKey !== accountKey)) continue
      add(activity, date, field)
      if (field === 'tracker' && !activity.cardLast4 && !activity.statementAccountKey) unknownCard++
    }
  }
  return { start: start < yearStart ? yearStart : start, end: end > yearEnd ? yearEnd : end,
    months: [...months.values()].sort((a, b) => a.month.localeCompare(b.month)), totals, counts, unknownCard }
}

export function hasUnreviewedPlaidOverlap(changes, activities) {
  const stagedMatches = new Set(changes.filter(({ activity, data }) => activity && data.statementMatchKey)
    .map(({ activity }) => activity.id))
  const available = activities.filter(activity => activity.type === 'card_spend'
    && !activity.statementMatchKey && !stagedMatches.has(activity.id))
  return changes.some(({ activity, data, rejectedPlaidIds = [] }) => !activity && available.some(row =>
    !rejectedPlaidIds.includes(row.id) && plaidStatementCandidates(row, [data]).length))
}

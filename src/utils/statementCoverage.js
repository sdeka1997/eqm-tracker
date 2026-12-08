import { isStatementBillPayment } from './bankOfAmericaStatement.js'
import { matchCardStatement } from './cardStatement.js'
import { shiftDate } from './plaidSync.js'

export const statementPeriodType = 'card_statement_period'
export const maxCardAssignments = 499

export function groupSavedStatements(statements) {
  const byCard = new Map()
  for (const statement of statements) {
    const key = statement.accountKey || statement.accountLast4
    if (!byCard.has(key)) byCard.set(key, [])
    byCard.get(key).push(statement)
  }

  return [...byCard.entries()].map(([key, periods]) => {
    periods.sort((a, b) => a.start.localeCompare(b.start))
    const entries = []
    let latestEnd = periods[0].end
    let gapCount = 0
    for (const period of periods) {
      const nextDay = shiftDate(latestEnd, 1)
      if (period.start > nextDay) {
        entries.push({ start: nextDay, end: shiftDate(period.start, -1) })
        gapCount++
      }
      entries.push({ start: period.start, end: period.end, period })
      if (period.end > latestEnd) latestEnd = period.end
    }
    return { key, last4: periods[0].accountLast4, entries: entries.reverse(), latestEnd, gapCount }
  }).sort((a, b) => a.last4.localeCompare(b.last4))
}

export function isBankImport(activity) {
  return activity.type === 'card_spend' && (activity.source === 'plaid' || activity.source === 'teller'
    || activity.source === 'bank_statement' || !!activity.plaidTxId || !!activity.tellerTxId
    || !!activity.plaidTxAliases?.length || !!activity.statementMatchKey)
}

export function isStatementBacked(activity) {
  return !!(activity.statementPeriodId || activity.statementMatchKey || activity.source === 'bank_statement')
}

function containsDate(period, activity) {
  const date = activity.postedDate || activity.date
  return date >= period.start && date <= period.end
}

export function coveredByStatement(activity, periods) {
  return periods.some(period => containsDate(period, activity) && (activity.statementAccountKey
    ? activity.statementAccountKey === period.accountKey
    : period.legacyIds?.includes(activity.id) || ((period.matchCardLast4 || activity.cardAssignmentConfirmed)
      && activity.cardLast4 === period.accountLast4)))
}

export function unassignedBankImports(records) {
  const periods = records.filter(record => record.type === statementPeriodType)
  return records.filter(record => isBankImport(record) && !record.cardLast4 && !record.statementAccountKey
    && !coveredByStatement(record, periods))
}

export function knownAssignmentCards(records, verifiedCard) {
  const accountsByLast4 = new Map()
  for (const record of records) {
    const period = record.type === statementPeriodType
    if (!period && !isBankImport(record)) continue
    const last4 = period ? record.accountLast4 : record.cardLast4
    if (!/^\d{4}$/.test(last4)) continue
    if (!accountsByLast4.has(last4)) accountsByLast4.set(last4, new Set())
    const accountKey = period ? record.accountKey : record.statementAccountKey
    if (accountKey) accountsByLast4.get(last4).add(accountKey)
  }
  const cards = [...accountsByLast4].flatMap(([last4, accounts]) => {
    if (last4 === verifiedCard?.last4) return []
    if (accounts.size > 1) return []
    return [{ last4, accountKey: [...accounts][0] }]
  }).sort((a, b) => a.last4.localeCompare(b.last4))
  return verifiedCard ? [verifiedCard, ...cards] : cards
}

export function confirmedCardFields(card) {
  return { cardLast4: card.last4, cardAssignmentConfirmed: true,
    ...(card.accountKey ? { statementAccountKey: card.accountKey } : {}) }
}

export function coveredPlaidDate(activity, periods) {
  return periods.some(period => activity.cardLast4 === period.accountLast4 && containsDate(period, activity))
}

export function canRestorePlaidPostingDate(saved, incoming, periods) {
  return !!(saved?.type === 'card_spend' && !isStatementBacked(saved) && saved.plaidTxId &&
    saved.plaidTxId === incoming.plaidTxId && saved.cardLast4 && saved.cardLast4 === incoming.cardLast4 &&
    incoming.postedDate &&
    Math.round(saved.amount * 100) === Math.round(incoming.amount * 100) &&
    coveredPlaidDate(saved, periods) && !coveredPlaidDate(incoming, periods))
}

export function statementEntryId(id) {
  const match = /^statement-entry:([^:]+):(\d+)$/.exec(id)
  return match && { periodId: match[1], index: Number(match[2]) }
}

export function activeStatementLedger(records) {
  const periods = records.filter(record => record.type === statementPeriodType)
  if (!periods.length) return records
  const byId = new Map(records.map(record => [record.id, record]))
  return [
    ...records.filter(record => record.type !== statementPeriodType
      && !(isBankImport(record) && coveredByStatement(record, periods))),
    ...periods.flatMap(period => period.rows.map((row, index) => {
      const source = row.plannedSourceId && byId.get(row.plannedSourceId)
      return {
        ...row, id: `statement-entry:${period.id}:${index}`, type: 'card_spend', source: 'bank_statement',
        statementPeriodId: period.id, statementAccountKey: period.accountKey, cardLast4: period.accountLast4,
        year: Number(row.date.slice(0, 4)), postedDate: row.date,
        ...(source && coveredByStatement(source, [period]) ? { plannedAs: source.plannedAs || null } : {}),
      }
    })),
  ].sort((a, b) => (b.date || '').localeCompare(a.date || ''))
}

export function archivedPlannedPurchases(records) {
  const periods = records.filter(record => record.type === statementPeriodType)
  return records.filter(entry => {
    if (!entry.plannedAs || !isBankImport(entry)) return false
    const coverage = periods.find(period => coveredByStatement(entry, [period]))
    return coverage && !coverage.rows.some(row => row.plannedSourceId === entry.id)
  })
}

export function planStatementImport(records, statements) {
  const saved = records.filter(record => record.type === statementPeriodType)
  const periods = []
  for (const statement of statements) {
    const sameCard = [...saved, ...periods].filter(period => period.accountKey === statement.accountKey)
    if ([...saved, ...periods].some(period => period.accountLast4 === statement.accountLast4
      && period.accountKey !== statement.accountKey)) {
      throw new Error('Two different statement cards have the same last four digits. Importing would make their Plaid estimates ambiguous.')
    }
    const overlap = sameCard.find(period => period.start <= statement.end && statement.start <= period.end)
    if (overlap) {
      if (overlap.start === statement.start && overlap.end === statement.end && overlap.fingerprint === statement.fingerprint) continue
      throw new Error('This PDF overlaps a different statement. Check the statement dates before saving.')
    }
    const plaidIds = new Set(records.filter(entry => entry.type === 'card_spend' && entry.cardLast4 === statement.accountLast4
      && entry.plaidAccountId).map(entry => entry.plaidAccountId))
    periods.push({
      ...statement, id: `statement-period-${statement.accountKey}-${statement.start}-${statement.end}`,
      date: statement.end, type: statementPeriodType,
      rows: statement.rows.filter(row => !isStatementBillPayment(row)), legacyIds: [], matchCardLast4: plaidIds.size <= 1,
    })
  }

  const unknown = []
  const archived = []
  const manual = []
  for (const entry of records) {
    if (entry.type !== 'card_spend' || !periods.some(period => containsDate(period, entry))
      || coveredByStatement(entry, saved)) continue
    if (!isBankImport(entry)) {
      if (!entry.excludedFromCardPoints && !entry.statementDuplicate) manual.push(entry)
      continue
    }
    if (coveredByStatement(entry, periods)) {
      archived.push(entry)
      continue
    }
    if (entry.statementAccountKey || (entry.cardLast4 && entry.cardLast4 !== periods[0].accountLast4)) continue
    unknown.push(entry)
  }
  if (archived.some(entry => entry.plannedAs)) {
    for (const period of periods) {
      const candidates = archived.filter(entry => coveredByStatement(entry, [period]))
      if (!candidates.some(entry => entry.plannedAs)) continue
      // A link from a legacy statement review can also match a newly verified PDF.
      const matches = matchCardStatement(period.rows, candidates.map(entry => ({ ...entry, statementMatchKey: null })))
      period.rows = matches.map(({ row, candidates: [entry], uniqueExactMatch, uniqueTicketMatch }) =>
        entry?.plannedAs && (uniqueExactMatch || uniqueTicketMatch) ? { ...row, plannedSourceId: entry.id } : row)
    }
  }
  return { periods, unknown, archived, manual }
}

export function statementReviewKey(plan) {
  return JSON.stringify([
    plan.periods.map(({ id, matchCardLast4, rows }) => [id, matchCardLast4,
      rows.flatMap((row, index) => row.plannedSourceId ? [[index, row.plannedSourceId]] : [])]),
    ...[plan.unknown, plan.archived, plan.manual].map(entries => entries.map(entry => JSON.stringify([
      entry.id, entry.postedDate || entry.date, entry.date, entry.amount, entry.notes, entry.cardLast4,
      entry.statementAccountKey, Boolean(entry.excludedFromCardPoints), Boolean(entry.statementDuplicate), Boolean(entry.plannedAs),
    ])).sort()),
  ])
}

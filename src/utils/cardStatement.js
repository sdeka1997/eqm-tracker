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

export function matchCardStatement(rows, activities) {
  const byAmount = new Map()
  for (const activity of activities) {
    if (activity.type !== 'card_spend' || !activity.date || activity.statementDuplicate) continue
    const amount = Math.round(activity.amount * 100)
    if (!byAmount.has(amount)) byAmount.set(amount, [])
    byAmount.get(amount).push(activity)
  }

  return rows.map(row => {
    const candidates = (byAmount.get(Math.round(row.amount * 100)) || []).filter(activity => {
      const dates = [activity.date, activity.purchaseDate, activity.postedDate]
      return dates.some(date => date === row.purchaseDate || date === row.date)
        && sameMerchant(activity.notes, row.notes)
    })
    return { row, candidates }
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

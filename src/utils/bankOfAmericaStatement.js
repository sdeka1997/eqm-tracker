const months = 'January February March April May June July August September October November December'.split(' ')
const periodPattern = new RegExp(`^(${months.join('|')}) (\\d{1,2}) [-–] (${months.join('|')}) (\\d{1,2}), (\\d{4})$`)
const sections = {
  'Payments and Other Credits': 'credits',
  'Purchases and Adjustments': 'purchases',
  Fees: 'fees',
  'Interest Charged': 'interest',
}
const summary = { ...sections, 'Fees Charged': 'fees' }
const dayPattern = /^\d{2}\/\d{2}$/
const amountPattern = /^-?\$?[\d,]+\.\d{2}$/
const billPayment = /^(?:ONLINE\/MOBILE\s+(?:PAYMENT|RECURRING)\b|BA ELECTRONIC PAYMENT\b|AUTOMATED PHONE PAYMENT\b|PAYMENT\b)/i

export function isStatementBillPayment(row) {
  return row.amount < 0 && row.excludedFromCardPoints && billPayment.test(row.notes)
}

function isoDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day))
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new Error('Invalid date on the statement.')
  return date.toISOString().slice(0, 10)
}

function cents(value) {
  return Math.round(Number(value.replace(/[$,]/g, '')) * 100)
}

function linesOf(items) {
  const lines = []
  const ordered = items.filter(item => item.str?.trim()).sort((a, b) => b.transform[5] - a.transform[5])
  for (const { str, transform: [, , , , x, y] } of ordered) {
    if (!lines.length || lines.at(-1).y - y > 2.2) lines.push({ y, items: [] })
    lines.at(-1).items.push({ x, text: str.trim() })
  }
  return lines.map(line => line.items.sort((a, b) => a.x - b.x))
}

export function parseBankOfAmericaPages(pages) {
  const first = pages[0] || []
  const text = items => items.map(({ text }) => text).join(' ')
  const period = first.map(text).map(line => periodPattern.exec(line)).find(Boolean)
    || first.flatMap(line => line.map(item => periodPattern.exec(item.text))).find(Boolean)
  const account = pages.flat(2).map(item => /^Account\s*#\s*([0-9 ]{16,})$/i.exec(item.text))
    .find(Boolean)?.[1]?.replaceAll(' ', '')
  if (!period || !account || !first.some(line => /bank of america/i.test(text(line)))) {
    throw new Error('Could not verify the Bank of America statement period and account.')
  }

  const [, startName, startDay, endName, endDay, yearText] = period
  const year = Number(yearText)
  const startMonth = months.indexOf(startName) + 1
  const endMonth = months.indexOf(endName) + 1
  const start = isoDate(year - Number(startMonth > endMonth), startMonth, Number(startDay))
  const end = isoDate(year, endMonth, Number(endDay))
  if (start > end || Date.parse(end) - Date.parse(start) > 40 * 86400000) {
    throw new Error('Unexpected statement coverage dates.')
  }
  function statementDate(rawDate, latest) {
    const [month, day] = rawDate.split('/').map(Number)
    const latestYear = Number(latest.slice(0, 4))
    const rowYear = latestYear - Number(rawDate.replace('/', '-') > latest.slice(5))
    return isoDate(rowYear, month, day)
  }

  const expected = new Map()
  for (const line of first) {
    const left = line.filter(item => item.x < 280)
    const key = summary[left[0]?.text]
    const amount = left.slice(1).map(item => item.text).join('')
    if (key && amountPattern.test(amount)) expected.set(key, cents(amount))
  }
  if (expected.size !== 4) throw new Error('Could not read all four statement totals.')

  const rows = []
  const totals = new Map()
  let section
  for (const page of pages) {
    if (!page.some(line => /^Transactions(?: Continued)?$/i.test(line[0]?.text))) continue
    for (const line of page) {
      const label = text(line)
      if (Object.hasOwn(sections, label)) section = sections[label]
      if (!dayPattern.test(line[0]?.text) || !dayPattern.test(line[1]?.text) || !section) continue
      const amount = line.filter(item => item.x >= 475).map(item => item.text).join('')
      const notes = text(line.slice(2).filter(item => item.x < 350))
      if (!amountPattern.test(amount) || !notes) throw new Error('Could not read a transaction row.')
      const date = statementDate(line[1].text, end)
      if (date < start || date > end) throw new Error('A posting date falls outside the printed statement period.')
      const purchaseDate = statementDate(line[0].text, date)
      const value = cents(amount)
      const excludedFromCardPoints = section === 'fees' || section === 'interest' || billPayment.test(notes)
      totals.set(section, (totals.get(section) || 0) + value)
      if (value) rows.push({ purchaseDate, date, notes, amount: value / 100, excludedFromCardPoints })
    }
  }
  for (const [sectionName, total] of expected) {
    if ((totals.get(sectionName) || 0) !== total) {
      throw new Error(`The extracted ${sectionName} do not match the printed total.`)
    }
  }
  return { start, end, account, rows }
}

export async function readBankOfAmericaStatement(data, loadPdf) {
  const task = loadPdf({ data, isEvalSupported: false, useSystemFonts: true })
  try {
    const pdf = await task.promise
    const pages = []
    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber++) {
      const page = await pdf.getPage(pageNumber)
      pages.push(linesOf((await page.getTextContent()).items))
      page.cleanup()
    }
    const { account, ...statement } = parseBankOfAmericaPages(pages)
    const fingerprint = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(account))
    const accountKey = Array.from(new Uint8Array(fingerprint), byte => byte.toString(16).padStart(2, '0')).join('')
    return { ...statement, accountKey, accountLast4: account.slice(-4) }
  } finally {
    await task.destroy()
  }
}

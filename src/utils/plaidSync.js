const lookbackDays = 14

export function shiftDate(date, days) {
  return new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10)
}

export function plaidSyncStart(cardCharges, accountIds) {
  const latestByAccount = new Map()
  let latestLegacy = ''
  for (const charge of cardCharges) {
    if (charge.source === 'bank_statement' || !charge.date) continue
    const hasPlaidId = charge.plaidTxId || charge.plaidTxAliases?.length
    if (charge.plaidAccountId && hasPlaidId) {
      const latest = latestByAccount.get(charge.plaidAccountId) || ''
      if (charge.date > latest) latestByAccount.set(charge.plaidAccountId, charge.date)
    } else if (!hasPlaidId && charge.date > latestLegacy) {
      latestLegacy = charge.date
    }
  }
  const legacyStart = latestLegacy ? shiftDate(latestLegacy, 1) : ''
  const starts = accountIds.map(id => {
    const latest = latestByAccount.get(id)
    return latest ? [shiftDate(latest, -lookbackDays), legacyStart].sort().at(-1) : legacyStart
  })
  return starts.sort()[0] || ''
}

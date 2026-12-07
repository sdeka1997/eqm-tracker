function resolvePlaidAccounts(savedIds, creditAccounts, requireSelectedAccounts = true) {
  const availableIds = new Set(creditAccounts.map(account => account.account_id))
  const accountIds = Array.isArray(savedIds) ? [...new Set(savedIds)] : []
  if (requireSelectedAccounts) return accountIds.length && accountIds.every(id => availableIds.has(id)) ? accountIds : []

  const matched = [...availableIds].filter(id => accountIds.includes(id))
  return matched.length ? matched : [...availableIds]
}

module.exports = { resolvePlaidAccounts }

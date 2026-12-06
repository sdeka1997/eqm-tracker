function resolvePlaidAccounts(savedIds, creditAccounts) {
  const availableIds = new Set(creditAccounts.map(account => account.account_id))
  const accountIds = Array.isArray(savedIds) ? [...new Set(savedIds)] : []
  return accountIds.length && accountIds.every(id => availableIds.has(id)) ? accountIds : []
}

module.exports = { resolvePlaidAccounts }

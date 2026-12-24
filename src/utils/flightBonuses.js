// Keep separate credit records for CSV reconciliation; links determine category.
// Flight statusPoints always contains the base credit, never the combined total.
export const isLinkedFlightBonus = (item, activities) => item.type === 'misc' && !!item.linkedFlightId
  && activities.some(flight => flight.type === 'flight' && flight.id === item.linkedFlightId)

export function planFlightBonuses(flightId, drafts, originals) {
  const ids = drafts.map(item => item.id).filter(Boolean)
  if (new Set(ids).size !== ids.length) throw new Error('Each bonus can be linked once.')
  const creditKeys = drafts.map(item => item.alaskaActivityKey).filter(Boolean)
  if (new Set(creditKeys).size !== creditKeys.length) throw new Error('Each Alaska credit can be linked once.')
  const changes = drafts.map(item => {
    const points = Number(item.statusPoints)
    const date = item.date || ''
    const parsed = new Date(date)
    if (!item.description?.trim() || !Number.isSafeInteger(points) || points <= 0 ||
      !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+parsed) || parsed.toISOString().slice(0, 10) !== date) {
      throw new Error('Each bonus needs a description, a valid date, and a positive whole number of SP.')
    }
    const original = item.id ? originals.find(a => a.id === item.id) : null
    if (item.id && (!original || original.type !== 'misc' ||
      (original.linkedFlightId && original.linkedFlightId !== flightId))) {
      throw new Error('This bonus is already linked to another flight. Reopen the flight.')
    }
    return { original, data: { type: 'misc', description: item.description.trim(), statusPoints: points,
      date, year: Number(date.slice(0, 4)), linkedFlightId: flightId,
      ...(original?.alaskaActivityKey && (original.date !== date || original.description !== item.description.trim() || original.statusPoints !== points) ? { alaskaActivityKey: null } : {}),
      ...(item.alaskaActivityKey === JSON.stringify([date, item.description.trim().replace(/\s+/g, ' ').toUpperCase(), points])
        ? { alaskaActivityKey: item.alaskaActivityKey } : {}) } }
  })
  for (const original of originals.filter(a => a.linkedFlightId === flightId && !ids.includes(a.id))) {
    changes.push({ original, data: { linkedFlightId: null } })
  }
  return changes
}

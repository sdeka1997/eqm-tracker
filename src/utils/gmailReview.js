function bookingCodes(item) {
  return [...new Set([item.confirmationNumber, ...(item.confirmationNumbers || [])].filter(Boolean))]
}

export async function saveGmailReview(results, { onAddPending, onFlagCancellation, cancellations = [] }) {
  const cancelledCodes = new Set([...cancellations, ...results.filter(item => item.type === 'cancellation')]
    .flatMap(bookingCodes))
  let added = 0
  let cancelled = 0
  let suppressed = 0
  for (const item of results) {
    if (item.type === 'cancellation') {
      if (await onFlagCancellation?.(item.confirmationNumber)) cancelled++
    } else if (bookingCodes(item).some(code => cancelledCodes.has(code))) {
      suppressed++
    } else if (await onAddPending(item)) {
      added++
    }
  }
  return { added, cancelled, suppressed }
}

export function gmailReplacement(flight, flightsByCode) {
  const related = [...new Map(bookingCodes(flight)
    .flatMap(code => flightsByCode.get(code) || []).map(leg => [leg.id, leg])).values()]
  const route = related.filter(leg => leg.origin === flight.origin && leg.destination === flight.destination)
  const sameDate = route.filter(leg => leg.date === flight.date)
  if (sameDate.some(leg => !leg.flightNumber || !flight.flightNumber
    || leg.flightNumber.replace(/\s/g, '').toUpperCase() === flight.flightNumber.replace(/\s/g, '').toUpperCase())) {
    return { related: true, unchanged: true }
  }
  const candidates = sameDate.length ? sameDate : route
  const existing = candidates.length === 1 ? candidates[0] : undefined
  if (!existing || existing.alaskaFlightKey) return { related: related.length > 0 }
  const { id, date, origin, destination, flightNumber, confirmationNumber } = existing
  return {
    related: true,
    replacement: { id, date, origin, destination, flightNumber: flightNumber ?? null, confirmationNumber: confirmationNumber ?? null },
  }
}

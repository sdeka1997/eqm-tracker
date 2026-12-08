import { getMonthEnd } from './calculations.js'
import { shiftDate } from './plaidSync.js'

export function mergeAlaskaRanges(ranges) {
  const merged = []
  for (const { start, end } of [...ranges].sort((a, b) => a.start.localeCompare(b.start))) {
    const last = merged.at(-1)
    if (!last || start > shiftDate(last.end, 1)) merged.push({ start, end })
    else if (end > last.end) last.end = end
  }
  return merged
}

export function splitAlaskaExport({ start, end, rows }) {
  const months = new Map()
  let day = start
  while (day <= end) {
    const close = getMonthEnd(day)
    months.set(day.slice(0, 7), { start: day, end: close < end ? close : end, rows: [] })
    day = shiftDate(close, 1)
  }
  for (const row of rows) months.get(row.date.slice(0, 7)).rows.push(row)
  return months
}

export function alaskaAuditReport(months) {
  const ranges = mergeAlaskaRanges(months.flatMap(({ ranges }) => ranges))
  if (!ranges.length) return null
  return {
    start: ranges[0].start,
    end: ranges.at(-1).end,
    ranges,
    rows: months.flatMap(({ rows }) => rows).sort((a, b) => b.date.localeCompare(a.date)),
    conflicts: months.flatMap(({ conflicts }) => conflicts),
  }
}

function normalized(text) {
  return text.trim().replace(/\s+/g, ' ').toUpperCase()
}

function identity(row) {
  return JSON.stringify([row.date, row.kind, row.key || normalized(row.label), normalized(row.status), row.points < 0])
}

function signature(row) {
  return JSON.stringify([identity(row), row.points, row.rewardPoints])
}

function byIdentity(rows) {
  const groups = new Map()
  for (const row of rows) {
    const key = identity(row)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
  }
  return groups
}

function replacement(saved, incoming) {
  const previousPoints = [...new Set([...(saved.previousPoints || []), saved.points])].filter(points => points !== incoming.points)
  const previousSignatures = [...new Set([...(saved.previousSignatures || []), signature(saved)])]
    .filter(previous => previous !== signature(incoming))
  return { ...incoming, id: saved.id, previousPoints, previousSignatures }
}

export function mergeAlaskaMonth(month, saved, incoming) {
  const ranges = mergeAlaskaRanges([...(saved?.ranges || []), { start: incoming.start, end: incoming.end }])
  const rows = new Map((saved?.rows || []).map(row => [row.id, row]))
  const savedGroups = byIdentity(rows.values())
  const conflicts = new Map((saved?.conflicts || []).map(conflict => [conflict.id, conflict]))
  const dismissed = saved?.dismissed || []
  let nextId = saved?.nextId || 0
  let added = 0
  let updated = 0

  for (const [key, incomingGroup] of byIdentity(incoming.rows)) {
    const savedGroup = savedGroups.get(key) || []
    const available = new Set(savedGroup)
    const keptCopies = new Map()
    const additions = []
    for (const row of incomingGroup) {
      const exact = signature(row)
      const same = [...available].find(existing => signature(existing) === exact)
      if (same) {
        available.delete(same)
        continue
      }
      if (savedGroup.length === 1 && incomingGroup.length === 1 && savedGroup[0].previousSignatures?.includes(exact)) continue
      const skipped = keptCopies.get(exact) || 0
      if (skipped < dismissed.filter(value => value === exact).length) {
        keptCopies.set(exact, skipped + 1)
        continue
      }
      additions.push(row)
    }

    const candidates = [...available]
    // Only a uniquely identified flight or a specific card’s monthly credit can be updated automatically.
    const [row] = additions
    const canReplace = row && (row.kind === 'flight' && row.key || row.kind === 'card')
      && savedGroup.length === 1 && incomingGroup.length === 1 && candidates.length === 1
    if (canReplace) {
      const [original] = candidates
      rows.set(original.id, replacement(original, row))
      updated++
      continue
    }

    const pending = [...conflicts.values()].filter(conflict => identity(conflict.incoming) === key)
    for (const newRow of additions) {
      const pendingIndex = pending.findIndex(conflict => signature(conflict.incoming) === signature(newRow))
      const existing = pendingIndex >= 0 ? pending.splice(pendingIndex, 1)[0] : null
      if (candidates.length) {
        const id = existing?.id || `${month}-${nextId++}`
        conflicts.set(id, { id, incoming: newRow, candidates: candidates.map(candidate => candidate.id) })
      } else {
        if (existing) conflicts.delete(existing.id)
        const id = existing?.id || `${month}-${nextId++}`
        rows.set(id, { ...newRow, id })
        added++
      }
    }
  }

  return { data: { ranges, rows: [...rows.values()], conflicts: [...conflicts.values()], dismissed, nextId }, added, updated }
}

export function resolveAlaskaOverlap(saved, id, choice, expected, expectedRow) {
  const conflict = saved?.conflicts.find(item => item.id === id)
  if (!conflict || signature(conflict.incoming) !== signature(expected.incoming)
    || conflict.candidates.join() !== expected.candidates.join()) {
    throw new Error('This overlap changed. Review the current activity and try again.')
  }
  const original = saved.rows.find(row => row.id === choice && conflict.candidates.includes(row.id))
  if (!['add', 'keep'].includes(choice) && (!original || signature(original) !== signature(expectedRow))) {
    throw new Error('The saved credit changed. Review the current activity and try again.')
  }
  let rows = saved.rows
  let dismissed = saved.dismissed
  if (choice === 'add') rows = [...rows, { ...conflict.incoming, id }]
  if (choice === 'keep') dismissed = [...dismissed, signature(conflict.incoming)]
  if (original) rows = rows.map(row => row.id === original.id ? replacement(row, conflict.incoming) : row)
  return { ...saved, rows, dismissed, conflicts: saved.conflicts.filter(item => item.id !== id) }
}

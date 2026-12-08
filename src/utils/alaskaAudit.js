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
  const { id, previousVersions = [], previousPoints: oldPoints = [], previousSignatures: oldSignatures = [], ...previous } = saved
  const previousPoints = [...new Set([...oldPoints, saved.points])].filter(points => points !== incoming.points)
  const previousSignatures = [...new Set([...oldSignatures, signature(saved)])]
    .filter(previous => previous !== signature(incoming))
  return { ...incoming, id, previousPoints, previousSignatures, previousVersions: [...previousVersions, previous] }
}

function recordSource(row, fileId, existing = false) {
  if (!fileId || row.fileIds?.includes(fileId)) return row
  return {
    ...row, fileIds: [...(row.fileIds || []), fileId],
    ...(existing && !row.fileIds && { fromEarlierUploads: true }),
  }
}

export function mergeAlaskaMonth(month, saved, incoming, fileId) {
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
        rows.set(same.id, recordSource(same, fileId, true))
        continue
      }
      if (savedGroup.length === 1 && incomingGroup.length === 1 && savedGroup[0].previousSignatures?.includes(exact)) {
        if (fileId) {
          const [original] = savedGroup
          const versions = original.previousVersions || []
          const earlier = versions.find(version => signature(version) === exact)
          const previousVersions = earlier ? versions.map(version => version === earlier ? recordSource(version, fileId, true) : version)
            : [...versions, recordSource(row, fileId)]
          rows.set(original.id, { ...original, previousVersions })
        }
        continue
      }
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
      rows.set(original.id, replacement(original, recordSource(row, fileId)))
      updated++
      continue
    }

    const pending = [...conflicts.values()].filter(conflict => identity(conflict.incoming) === key)
    for (const newRow of additions) {
      const pendingIndex = pending.findIndex(conflict => signature(conflict.incoming) === signature(newRow))
      const existing = pendingIndex >= 0 ? pending.splice(pendingIndex, 1)[0] : null
      const observed = existing ? recordSource(existing.incoming, fileId, true) : recordSource(newRow, fileId)
      if (candidates.length) {
        const id = existing?.id || `${month}-${nextId++}`
        conflicts.set(id, { id, incoming: observed, candidates: candidates.map(candidate => candidate.id) })
      } else {
        if (existing) conflicts.delete(existing.id)
        const id = existing?.id || `${month}-${nextId++}`
        rows.set(id, { ...observed, id })
        added++
      }
    }
  }

  const coverage = fileId ? {
    earlierRanges: saved?.earlierRanges ?? saved?.ranges ?? [],
    fileRanges: { ...saved?.fileRanges, [fileId]: { start: incoming.start, end: incoming.end } },
  } : {}
  return { data: { ranges, rows: [...rows.values()], conflicts: [...conflicts.values()], dismissed, nextId, ...coverage }, added, updated }
}

function removeSource(row, fileId) {
  if (!row.fileIds?.includes(fileId)) return row
  const fileIds = row.fileIds.filter(id => id !== fileId)
  return fileIds.length || row.fromEarlierUploads ? { ...row, fileIds } : null
}

export function linkEarlierAlaskaFile(saved, incoming, fileId) {
  const earlier = saved?.earlierRanges ?? saved?.ranges ?? []
  const { start, end } = incoming
  const isEarlier = row => (!row.fileIds || row.fromEarlierUploads) && row.date >= start && row.date <= end
  const previousRows = (saved?.rows ?? []).flatMap(row => [row, ...(row.previousVersions || [])])
  const previousPending = (saved?.conflicts ?? []).map(conflict => conflict.incoming)
  const recorded = [...previousRows, ...previousPending].filter(isEarlier).map(signature).sort()
  const original = incoming.rows.map(signature).sort()
  if (!earlier.some(range => start >= range.start && end <= range.end)
    || recorded.length !== original.length || recorded.some((value, index) => value !== original[index])) {
    throw new Error('This CSV’s dates or credits could not be separated from earlier uploads.')
  }

  const attach = row => {
    if (!isEarlier(row)) return row
    const linked = { ...recordSource(row, fileId) }
    delete linked.fromEarlierUploads
    return linked
  }
  const earlierRanges = earlier.flatMap(range => {
    if (range.end < start || range.start > end) return [range]
    return [
      ...(range.start < start ? [{ start: range.start, end: shiftDate(start, -1) }] : []),
      ...(range.end > end ? [{ start: shiftDate(end, 1), end: range.end }] : []),
    ]
  })
  return {
    ...saved, earlierRanges,
    fileRanges: { ...saved.fileRanges, [fileId]: { start, end } },
    rows: saved.rows.map(row => ({ ...attach(row), ...(row.previousVersions && { previousVersions: row.previousVersions.map(attach) }) })),
    conflicts: saved.conflicts.map(conflict => ({ ...conflict, incoming: attach(conflict.incoming) })),
  }
}

export function removeAlaskaFileFromMonth(saved, fileId) {
  if (!saved?.fileRanges?.[fileId]) throw new Error('This CSV’s activity could not be separated. No changes were saved.')
  const fileRanges = { ...saved.fileRanges }
  delete fileRanges[fileId]
  const ranges = mergeAlaskaRanges([...saved.earlierRanges, ...Object.values(fileRanges)])
  if (!ranges.length) return null

  const rows = saved.rows.flatMap(row => {
    const { previousVersions = [], ...current } = row
    const versions = previousVersions.map(version => removeSource(version, fileId)).filter(Boolean)
    const remaining = removeSource(current, fileId)
    if (remaining) return [{ ...remaining, ...(row.previousVersions && { previousVersions: versions }) }]
    const fallback = versions.pop()
    if (!fallback) return []
    return [{ ...fallback, id: row.id, previousVersions: versions, previousSignatures: versions.map(signature),
      previousPoints: [...new Set([...(row.previousPoints || []), row.points])].filter(points => points !== fallback.points) }]
  })
  const rowIds = new Set(rows.map(row => row.id))
  const conflicts = saved.conflicts.flatMap(conflict => {
    const incoming = removeSource(conflict.incoming, fileId)
    if (!incoming) return []
    const candidates = conflict.candidates.filter(id => rowIds.has(id))
    if (candidates.length) return [{ ...conflict, incoming, candidates }]
    rows.push({ ...incoming, id: conflict.id })
    return []
  })
  return { ...saved, ranges, fileRanges, rows, conflicts }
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

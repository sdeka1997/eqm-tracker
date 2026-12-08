import assert from 'node:assert/strict'
import test from 'node:test'
import { alaskaAuditReport, linkEarlierAlaskaFile, mergeAlaskaMonth, removeAlaskaFileFromMonth, resolveAlaskaOverlap, splitAlaskaExport } from '../src/utils/alaskaAudit.js'
import { compareAlaskaActivity, compareStatusTotals, parseAlaskaActivity } from '../src/utils/alaskaReconciliation.js'

const header = 'Date,Activity,Status,Points,Bonus Points,Total Points,Status Points'
const csv = (...rows) => parseAlaskaActivity([header, ...rows].join('\n'))

function upload(months, report, fileId) {
  for (const [month, incoming] of splitAlaskaExport(report)) {
    months.set(month, mergeAlaskaMonth(month, months.get(month), incoming, fileId).data)
  }
}

test('an original CSV can link earlier activity and leave shared and unrelated credits in place', () => {
  const months = new Map()
  const unrelated = '11/1/2026,SEA-LAX AS10,Credited,100,0,100,100'
  const first = '11/12/2026,LAX-SEA AS20,Credited,200,0,200,200'
  const shared = '11/30/2026,ATMOS CARD 3182 STATUS POINTS,Credited,0,0,0,404'
  const original = csv(first, shared)
  upload(months, csv(unrelated))
  upload(months, original)
  upload(months, csv(shared), 'other-file')
  const saved = months.get('2026-11')
  assert.throws(() => linkEarlierAlaskaFile(saved, { ...original, rows: original.rows.slice(1) }, 'original-file'), /could not be separated/)

  const linked = linkEarlierAlaskaFile(saved, original, 'original-file')
  assert.deepEqual(linked.ranges, saved.ranges)
  assert.deepEqual(linked.rows.map(row => row.points), [100, 200, 404])
  const removed = removeAlaskaFileFromMonth(linked, 'original-file')
  assert.deepEqual(removed.rows.map(row => row.points), [100, 404])
  assert.deepEqual(removed.ranges, [
    { start: '2026-11-01', end: '2026-11-01' }, { start: '2026-11-30', end: '2026-11-30' },
  ])
})

test('removing a file drops only its dates and credits, including individual copies', () => {
  const months = new Map()
  const first = '11/2/2026,SEA-LAX AS10,Credited,100,0,100,100'
  const shared = '11/13/2026,POINTS.COM LYFT,Credited,2,0,2,10'
  const last = '11/30/2026,ATMOS CARD 3182 STATUS POINTS,Credited,0,0,0,404'
  upload(months, csv(first, shared, shared), 'initial')
  upload(months, csv(shared, last), 'later')
  const next = removeAlaskaFileFromMonth(months.get('2026-11'), 'initial')
  assert.deepEqual(next.ranges, [{ start: '2026-11-13', end: '2026-11-30' }])
  assert.deepEqual(next.rows.map(row => row.points), [10, 404])
  assert.equal(removeAlaskaFileFromMonth(next, 'later'), null)
})

test('removing a corrected upload restores the points in another saved copy', () => {
  const months = new Map()
  const original = '12/2/2026,SEA-LAX AS10,Credited,100,0,100,100'
  const correction = '12/2/2026,SEA-LAX AS10,Credited,100,0,100,150'
  upload(months, csv(original), 'old')
  upload(months, csv(correction), 'corrected')
  upload(months, csv(original), 'other copy')
  const corrected = months.get('2026-12')
  const withoutOriginal = removeAlaskaFileFromMonth(corrected, 'old')
  assert.deepEqual(withoutOriginal.rows.map(row => row.points), [150])
  const restored = removeAlaskaFileFromMonth(withoutOriginal, 'corrected')
  assert.deepEqual(restored.rows.map(row => row.points), [100])
  assert.equal(restored.rows[0].id, corrected.rows[0].id)
  assert.deepEqual(restored.rows[0].fileIds, ['other copy'])
})

test('file removal leaves earlier merged activity and prunes upload-specific overlaps', () => {
  const months = new Map()
  const earlier = '12/1/2026,POINTS.COM LYFT,Credited,2,0,2,10'
  const alternative = '12/1/2026,POINTS.COM LYFT,Credited,2,0,2,20'
  upload(months, csv(earlier))
  upload(months, csv(alternative), 'recent')
  const saved = months.get('2026-12')
  assert.equal(saved.conflicts.length, 1)
  const next = removeAlaskaFileFromMonth(saved, 'recent')
  assert.deepEqual(next.rows.map(row => row.points), [10])
  assert.deepEqual(next.conflicts, [])
  assert.throws(() => removeAlaskaFileFromMonth(next, 'untracked'), /could not be separated/)
})

test('December extends a saved year and safely reuses overlapping rows across uploads', () => {
  const months = new Map()
  const flight = '1/2/2026,SEA-LAX AS10,Credited,100,0,100,100'
  const november = '11/30/2026,ATMOS CARD 3182 STATUS POINTS,Credited,0,0,0,404'
  const december = '12/5/2026,LAX-SEA AS20,Credited,120,0,120,120'
  const initial = csv(flight, november)
  const overlap = csv(november, december)
  upload(months, initial)
  const ids = [...months.values()].flatMap(month => month.rows.map(row => row.id))
  upload(months, csv(december))
  assert.deepEqual(alaskaAuditReport([...months.values()]).ranges, [
    { start: '2026-01-02', end: '2026-11-30' },
    { start: '2026-12-05', end: '2026-12-05' },
  ])
  upload(months, overlap)
  upload(months, overlap)
  upload(months, csv(december))
  const reloaded = alaskaAuditReport(JSON.parse(JSON.stringify([...months.values()])))
  assert.deepEqual(reloaded.rows.map(row => row.points), [120, 404, 100])
  assert.ok(ids.every(id => reloaded.rows.some(row => row.id === id)))
  assert.deepEqual(reloaded.ranges, [{ start: '2026-01-02', end: '2026-12-05' }])
  assert.equal(new Set(reloaded.rows.map(row => row.id)).size, 3)
})

test('an updated credit keeps its identity and a known older export leaves it alone', () => {
  const months = new Map()
  const old = csv('3/2/2026,SEA-LAX AS10,Credited,100,0,100,100')
  const corrected = csv('3/2/2026,SEA-LAX AS10,Credited,100,0,100,150')
  upload(months, old)
  const id = months.get('2026-03').rows[0].id
  upload(months, corrected)
  upload(months, old)
  const saved = months.get('2026-03')
  assert.deepEqual(saved.rows.map(row => [row.id, row.points]), [[id, 150]])
  assert.deepEqual(saved.conflicts, [])
})

test('an export can contain two identical credits and an ambiguous correction awaits review', () => {
  const months = new Map()
  const ten = '3/2/2026,POINTS.COM LYFT,Credited,2,0,2,10'
  const twenty = '3/2/2026,POINTS.COM LYFT,Credited,2,0,2,20'
  upload(months, csv(ten, ten))
  upload(months, csv(ten, ten))
  upload(months, csv(twenty))
  upload(months, csv(twenty))
  const saved = months.get('2026-03')
  const [conflict] = saved.conflicts
  assert.equal(saved.conflicts.length, 1)
  assert.equal(conflict.candidates.length, 2)
  assert.deepEqual(saved.rows.map(row => row.points), [10, 10])
  const original = saved.rows[0]
  const resolved = resolveAlaskaOverlap(saved, conflict.id, original.id, conflict, original)
  assert.deepEqual(resolved.rows.map(row => row.points), [20, 10])
  assert.throws(() => resolveAlaskaOverlap(resolved, conflict.id, original.id, conflict, original), /overlap changed/)
  assert.deepEqual(resolveAlaskaOverlap(saved, conflict.id, 'add', conflict).rows.map(row => row.points), [10, 10, 20])
  months.set('2026-03', resolveAlaskaOverlap(saved, conflict.id, 'keep', conflict))
  upload(months, csv(twenty))
  assert.equal(months.get('2026-03').conflicts.length, 0)
})

test('a reviewed partner correction can update a previously imported tracker credit', () => {
  const months = new Map()
  upload(months, csv('3/2/2026,POINTS.COM LYFT,Credited,2,0,2,10'))
  upload(months, csv('3/2/2026,POINTS.COM LYFT,Credited,2,0,2,20'))
  const saved = months.get('2026-03')
  const [conflict] = saved.conflicts
  const [original] = saved.rows
  const confirmed = resolveAlaskaOverlap(saved, conflict.id, original.id, conflict, original)
  const activity = {
    id: 'tracker-credit', type: 'misc', date: original.date, description: original.label, statusPoints: 10,
    alaskaActivityKey: JSON.stringify([original.date, original.label, 10]),
  }
  const review = compareAlaskaActivity(alaskaAuditReport([confirmed]), [activity], { today: '2026-12-08' })
  assert.equal(review.rows[0].change.activity.id, activity.id)
  assert.equal(review.rows[0].change.data.statusPoints, 20)
})

test('disjoint coverage preserves card carry but excludes tracker points inside unsaved ranges', () => {
  const months = new Map()
  upload(months, csv('1/31/2026,ATMOS CARD 3182 STATUS POINTS,Credited,0,0,0,4'))
  upload(months, csv('3/31/2026,ATMOS CARD 3182 STATUS POINTS,Credited,0,0,0,5'))
  const report = alaskaAuditReport([...months.values()])
  const activities = [
    { type: 'card_spend', date: '2026-01-11', amount: 9 },
    { type: 'card_spend', date: '2026-02-10', amount: 2 },
    { type: 'card_spend', date: '2026-03-24', amount: 9 },
    { type: 'flight', importedFrom: 'gmail_sync', id: 'gap-flight', date: '2026-02-18', statusPoints: 100 },
  ].map(row => ({ ...row, year: 2026 }))
  const { totals, uncovered } = compareStatusTotals(report, activities, 2026, '2026-04-01')
  assert.equal(totals.tracker, 9)
  assert.equal(totals.alaska, 9)
  assert.equal(uncovered.card, 1)
  assert.equal(uncovered.flights, 100)
  const review = compareAlaskaActivity(report, activities, { today: '2026-04-01' })
  assert.deepEqual(review.trackerOnly, [])
  assert.deepEqual(review.cardRows.map(row => row.result), ['Match', 'Match'])
})

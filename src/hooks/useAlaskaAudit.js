import { useEffect, useState } from 'react'
import { collection, doc, documentId, getDocsFromServer, onSnapshot, query, runTransaction, serverTimestamp, where } from 'firebase/firestore'
import { db } from '../firebase'
import { demoDb, isDemoUid, subscribeDemo } from '../demo/demoStore'
import { alaskaAuditReport, linkEarlierAlaskaFile, mergeAlaskaMonth, removeAlaskaFileFromMonth, resolveAlaskaOverlap, splitAlaskaExport } from '../utils/alaskaAudit'
import { parseAlaskaActivity } from '../utils/alaskaReconciliation'

function assertMonthSize(month) {
  if (new TextEncoder().encode(JSON.stringify(month)).byteLength > 850_000) {
    throw new Error('One month has too much activity to save. The previous audit is still available.')
  }
}

function readAuditFile(snapshot) {
  const file = snapshot.data({ serverTimestamps: 'estimate' })
  return { ...file, id: snapshot.id, uploadedAt: file.uploadedAt?.toMillis() }
}

export function useAlaskaAudit(uid, year, enabled = true) {
  const [snapshot, setSnapshot] = useState(null)
  const [history, setHistory] = useState(null)
  const [loadAttempt, setLoadAttempt] = useState(null)
  const demo = isDemoUid(uid)
  const months = demo ? null : collection(db, 'users', uid, 'alaskaAuditMonths')
  const committed = loadAttempt?.year === year ? loadAttempt : null

  useEffect(() => {
    if (!enabled) return
    if (demo) {
      return subscribeDemo(state => {
        setSnapshot({
          year, loadAttempt,
          report: alaskaAuditReport(Object.entries(state.alaskaAuditMonths)
            .filter(([month]) => month.startsWith(`${year}-`)).map(([, data]) => data)),
        })
        setHistory({ year, loadAttempt, files: Object.values(state.alaskaAuditFiles).filter(file => file.years.includes(year)) })
      })
    }
    const collectionRef = collection(db, 'users', uid, 'alaskaAuditMonths')
    const fail = error => {
      if (!committed) setSnapshot({ year, loadAttempt, error })
    }
    const timer = setTimeout(() => fail('The connection is taking longer than expected.'), 12000)
    const unsubscribe = onSnapshot(query(collectionRef, where(documentId(), '>=', `${year}-01`), where(documentId(), '<=', `${year}-12`)),
      { includeMetadataChanges: true },
      data => {
        if (data.metadata.fromCache && (committed || data.empty)) return
        clearTimeout(timer)
        setSnapshot({ year, loadAttempt, report: alaskaAuditReport(data.docs.map(record => record.data())) })
      },
      error => { clearTimeout(timer); fail(error.message) },
    )
    const filesRef = collection(db, 'users', uid, 'alaskaAuditFiles')
    const failHistory = () => {
      if (!committed) setHistory({ year, loadAttempt, error: true })
    }
    const historyTimer = setTimeout(failHistory, 12000)
    const unsubscribeFiles = onSnapshot(query(filesRef, where('years', 'array-contains', year)),
      { includeMetadataChanges: true },
      data => {
        if (data.metadata.fromCache && (committed || data.empty)) return
        clearTimeout(historyTimer)
        setHistory({
          year, loadAttempt,
          files: data.docs.map(readAuditFile),
        })
      },
      () => { clearTimeout(historyTimer); failHistory() },
    )
    return () => { clearTimeout(timer); clearTimeout(historyTimer); unsubscribe(); unsubscribeFiles() }
  }, [uid, demo, year, loadAttempt, committed, enabled])

  async function importExport(contents, fileName, earlierFileId) {
    const report = parseAlaskaActivity(contents)
    const parts = [...splitAlaskaExport(report)]
    if (parts.length > 480) throw new Error('Choose a CSV with a shorter date range.')
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(contents))
    const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    if (earlierFileId && earlierFileId !== id) throw new Error('Choose the original CSV for this saved upload.')
    const years = [...new Set(parts.map(([month]) => Number(month.slice(0, 4))))]
    const file = { fileName, start: report.start, end: report.end, years, removable: true }
    const merge = saved => {
      const next = parts.map(([month, incoming], index) => {
        const result = mergeAlaskaMonth(month, saved[index], incoming, id)
        assertMonthSize(result.data)
        return result
      })
      const summary = next.reduce((counts, { added, updated }) => ({
        added: counts.added + added, updated: counts.updated + updated,
      }), { added: 0, updated: 0 })
      return { next, ...summary }
    }
    if (demo) {
      let result = { duplicate: true, years }
      demoDb.updateAlaskaAudit((saved, files) => {
        if (files[id]) return {}
        const { next, added, updated } = merge(parts.map(([month]) => saved[month]))
        result = { added, updated, years }
        return {
          alaskaAuditMonths: { ...saved, ...Object.fromEntries(parts.map(([month], index) => [month, next[index].data])) },
          alaskaAuditFiles: { ...files, [id]: { ...file, id, uploadedAt: Date.now() } },
        }
      })
      return result
    }

    const refs = parts.map(([month]) => doc(months, month))
    const fileRef = doc(db, 'users', uid, 'alaskaAuditFiles', id)
    if (earlierFileId) {
      const filesRef = collection(db, 'users', uid, 'alaskaAuditFiles')
      const candidates = await getDocsFromServer(query(filesRef, where('end', '>=', report.start)))
      const earlierOverlaps = candidates.docs.filter(record => record.id !== id && !record.data().removable && record.data().start <= report.end)
      return runTransaction(db, async transaction => {
        const stored = (await transaction.get(fileRef)).data()
        if (stored?.removable) return { linked: true }
        if (!stored || stored.start !== report.start || stored.end !== report.end) {
          throw new Error('This upload changed. Reopen the saved CSV list and try again.')
        }
        const overlaps = await Promise.all(earlierOverlaps.map(record => transaction.get(record.ref)))
        if (overlaps.some(record => record.exists() && !record.data().removable)) {
          throw new Error('Another earlier CSV covers some of these dates. The audit cannot tell which file supplied those credits.')
        }
        const saved = await Promise.all(refs.map(ref => transaction.get(ref)))
        saved.forEach((snapshot, index) => {
          const next = linkEarlierAlaskaFile(snapshot.data(), parts[index][1], id)
          assertMonthSize(next)
          transaction.set(refs[index], next)
        })
        transaction.update(fileRef, { removable: true })
        return { linked: true }
      })
    }
    const yearPrefix = `${year}-`
    const importedMonthIds = new Set(parts.map(([month]) => month))
    const otherMonths = Array.from({ length: 12 }, (_, index) => `${yearPrefix}${String(index + 1).padStart(2, '0')}`)
      .filter(month => !importedMonthIds.has(month)).map(month => doc(months, month))
    const result = await runTransaction(db, async transaction => {
      const savedFile = await transaction.get(fileRef)
      const saved = await Promise.all([...refs, ...otherMonths].map(ref => transaction.get(ref)))
      const auditMonths = new Map(saved.filter(snapshot => snapshot.exists() && snapshot.id.startsWith(yearPrefix))
        .map(snapshot => [snapshot.id, snapshot.data()]))
      if (savedFile.exists()) {
        return { duplicate: true, years, auditMonths: [...auditMonths.values()], auditFile: readAuditFile(savedFile) }
      }
      const result = merge(saved.map(snapshot => snapshot.data()))
      result.next.forEach(({ data }, index) => {
        if (JSON.stringify(data) !== JSON.stringify(saved[index].data())) transaction.set(refs[index], data)
        if (refs[index].id.startsWith(yearPrefix)) auditMonths.set(refs[index].id, data)
      })
      transaction.set(fileRef, { ...file, uploadedAt: serverTimestamp() })
      return { added: result.added, updated: result.updated, years, auditMonths: [...auditMonths.values()], auditFile: { ...file, id } }
    })
    const { auditMonths, auditFile, ...outcome } = result
    // A completed save already has every month in this year's report. Start a
    // fresh listener for later changes, keeping the report until it catches up.
    const knownFiles = currentHistory?.files ?? committed?.files
    const files = auditFile.years.includes(year)
      ? [...(knownFiles || []).filter(file => file.id !== id), auditFile] : knownFiles
    setLoadAttempt({ year, report: alaskaAuditReport(auditMonths), files })
    return outcome
  }

  async function removeExport(file) {
    const monthIds = [...splitAlaskaExport({ start: file.start, end: file.end, rows: [] }).keys()]
    const assertSameUpload = (stored, uploadedAt) => {
      if (!stored?.removable) throw new Error('The activity from this CSV cannot be separated from earlier uploads.')
      if (uploadedAt !== file.uploadedAt) throw new Error('This CSV was uploaded again. Review the saved uploads and try again.')
    }
    if (demo) {
      demoDb.updateAlaskaAudit((saved, files) => {
        assertSameUpload(files[file.id], files[file.id]?.uploadedAt)
        const alaskaAuditFiles = { ...files }
        delete alaskaAuditFiles[file.id]
        const alaskaAuditMonths = { ...saved }
        for (const month of monthIds) {
          const next = removeAlaskaFileFromMonth(saved[month], file.id)
          if (next) alaskaAuditMonths[month] = next
          else delete alaskaAuditMonths[month]
        }
        return { alaskaAuditMonths, alaskaAuditFiles }
      })
      return
    }

    const fileRef = doc(db, 'users', uid, 'alaskaAuditFiles', file.id)
    const refs = monthIds.map(month => doc(months, month))
    await runTransaction(db, async transaction => {
      const stored = (await transaction.get(fileRef)).data()
      assertSameUpload(stored, stored?.uploadedAt?.toMillis())
      const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)))
      snapshots.forEach((snapshot, index) => {
        const next = removeAlaskaFileFromMonth(snapshot.data(), file.id)
        if (next) {
          assertMonthSize(next)
          transaction.set(refs[index], next)
        } else transaction.delete(refs[index])
      })
      transaction.delete(fileRef)
    })
  }

  async function resolveOverlap(conflict, choice, expectedRow) {
    const month = conflict.incoming.date.slice(0, 7)
    const update = saved => {
      const data = resolveAlaskaOverlap(saved, conflict.id, choice, conflict, expectedRow)
      assertMonthSize(data)
      return data
    }
    if (demo) {
      demoDb.updateAlaskaAudit(saved => ({ alaskaAuditMonths: { ...saved, [month]: update(saved[month]) } }))
      return
    }
    const ref = doc(months, month)
    await runTransaction(db, async transaction => {
      const saved = await transaction.get(ref)
      transaction.set(ref, update(saved.data()))
    })
  }

  const current = snapshot?.year === year && snapshot.loadAttempt === loadAttempt ? snapshot : null
  const currentHistory = history?.year === year && history.loadAttempt === loadAttempt ? history : null
  return {
    report: current ? current.report : committed?.report, error: current?.error, loading: !current && !committed,
    files: currentHistory?.files ?? committed?.files, historyError: currentHistory?.error,
    retry: () => setLoadAttempt({}),
    importExport, removeExport, resolveOverlap,
  }
}

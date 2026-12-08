import { useEffect, useState } from 'react'
import { collection, doc, documentId, onSnapshot, query, runTransaction, where } from 'firebase/firestore'
import { db } from '../firebase'
import { demoDb, isDemoUid, subscribeDemo } from '../demo/demoStore'
import { alaskaAuditReport, mergeAlaskaMonth, resolveAlaskaOverlap, splitAlaskaExport } from '../utils/alaskaAudit'

function assertMonthSize(month) {
  if (new TextEncoder().encode(JSON.stringify(month)).byteLength > 850_000) {
    throw new Error('One month has too much activity to save. The previous audit is still available.')
  }
}

export function useAlaskaAudit(uid, year) {
  const [snapshot, setSnapshot] = useState(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const demo = isDemoUid(uid)
  const months = demo ? null : collection(db, 'users', uid, 'alaskaAuditMonths')

  useEffect(() => {
    if (demo) {
      return subscribeDemo(state => setSnapshot({
        year, loadAttempt,
        report: alaskaAuditReport(Object.entries(state.alaskaAuditMonths)
          .filter(([month]) => month.startsWith(`${year}-`)).map(([, data]) => data)),
      }))
    }
    const collectionRef = collection(db, 'users', uid, 'alaskaAuditMonths')
    const fail = error => setSnapshot({ year, loadAttempt, error })
    const timer = setTimeout(() => fail('The connection is taking longer than expected.'), 12000)
    const unsubscribe = onSnapshot(query(collectionRef, where(documentId(), '>=', `${year}-01`), where(documentId(), '<=', `${year}-12`)),
      { includeMetadataChanges: true },
      data => {
        if (data.metadata.fromCache && data.empty) return
        clearTimeout(timer)
        setSnapshot({ year, loadAttempt, report: alaskaAuditReport(data.docs.map(record => record.data())) })
      },
      error => { clearTimeout(timer); fail(error.message) },
    )
    return () => { clearTimeout(timer); unsubscribe() }
  }, [uid, demo, year, loadAttempt])

  async function importExport(report) {
    const parts = [...splitAlaskaExport(report)]
    if (parts.length > 480) throw new Error('Choose a CSV with a shorter date range.')
    const merge = saved => {
      const next = parts.map(([month, incoming], index) => {
        const result = mergeAlaskaMonth(month, saved[index], incoming)
        assertMonthSize(result.data)
        return result
      })
      const summary = next.reduce((counts, { added, updated }) => ({
        added: counts.added + added, updated: counts.updated + updated,
      }), { added: 0, updated: 0 })
      return { next, ...summary, years: [...new Set(parts.map(([month]) => Number(month.slice(0, 4))))] }
    }
    if (demo) {
      let result
      demoDb.updateAlaskaAudit(saved => {
        result = merge(parts.map(([month]) => saved[month]))
        return { ...saved, ...Object.fromEntries(parts.map(([month], index) => [month, result.next[index].data])) }
      })
      return result
    }

    const refs = parts.map(([month]) => doc(months, month))
    return runTransaction(db, async transaction => {
      const saved = await Promise.all(refs.map(ref => transaction.get(ref)))
      const result = merge(saved.map(snapshot => snapshot.data()))
      result.next.forEach(({ data }, index) => {
        if (JSON.stringify(data) !== JSON.stringify(saved[index].data())) transaction.set(refs[index], data)
      })
      return { added: result.added, updated: result.updated, years: result.years }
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
      demoDb.updateAlaskaAudit(saved => ({ ...saved, [month]: update(saved[month]) }))
      return
    }
    const ref = doc(months, month)
    await runTransaction(db, async transaction => {
      const saved = await transaction.get(ref)
      transaction.set(ref, update(saved.data()))
    })
  }

  const current = snapshot?.year === year && snapshot.loadAttempt === loadAttempt ? snapshot : null
  return {
    report: current?.report, error: current?.error, loading: !current,
    retry: () => setLoadAttempt(attempt => attempt + 1),
    importExport, resolveOverlap,
  }
}

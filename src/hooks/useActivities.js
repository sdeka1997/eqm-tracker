import { useState, useEffect } from 'react'
import {
  collection, addDoc, deleteDoc, updateDoc, doc, onSnapshot,
  serverTimestamp, runTransaction, deleteField,
} from 'firebase/firestore'
import { db } from '../firebase'
import { isDemoUid, subscribeDemo, demoDb } from '../demo/demoStore'
import { getCardMonths, getStatusBreakdown, getToday } from '../utils/calculations'

export function useActivities(uid, year) {
  const [allActivities, setActivities] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [loadAttempt, setLoadAttempt] = useState(0)

  function retryActivities() {
    setLoading(true)
    setError(null)
    setLoadAttempt(attempt => attempt + 1)
  }

  useEffect(() => {
    if (!uid) return
    setLoading(true)
    setError(null)
    if (isDemoUid(uid)) {
      return subscribeDemo(state => {
        const docs = [...state.activities]
        docs.sort((a, b) => (b.date || '').localeCompare(a.date || ''))
        setActivities(docs)
        setLoading(false)
      })
    }
    let receivedActivities = false
    const loadTimer = setTimeout(() => {
      setLoading(false)
      setError('The connection is taking longer than expected.')
    }, 12000)
    const unsub = onSnapshot(
      collection(db, 'users', uid, 'activities'),
      { includeMetadataChanges: true },
      (snap) => {
        if (!receivedActivities && snap.metadata.fromCache && snap.empty) return
        receivedActivities = true
        clearTimeout(loadTimer)
        const docs = snap.docs.map((d) => ({ ...d.data(), id: d.id }))
        // Sort client-side — avoids needing a Firestore composite index
        docs.sort((a, b) => (b.date || '').localeCompare(a.date || ''))
        setActivities(docs)
        setLoading(false)
        setError(null)
      },
      (err) => {
        clearTimeout(loadTimer)
        console.error('Firestore error:', err)
        setLoading(false)
        setError(err.message)
      },
    )
    return () => {
      clearTimeout(loadTimer)
      unsub()
    }
  }, [uid, loadAttempt])

  // An entry belongs to the status year of its own date, not the year being
  // viewed — otherwise a Dec 2025 entry added from the 2026 tab counts for 2026.
  function yearOf(data) {
    return data.date ? { year: parseInt(data.date.slice(0, 4)) } : {}
  }

  async function addActivity(data) {
    if (isDemoUid(uid)) return demoDb.add('activities', { year, ...data, ...yearOf(data) })
    await addDoc(collection(db, 'users', uid, 'activities'), {
      year, // fallback for entries without a date
      ...data,
      ...yearOf(data),
      createdAt: serverTimestamp(),
    })
  }

  async function importPlaidActivity(data) {
    const ref = doc(db, 'users', uid, 'activities', `plaid_${encodeURIComponent(data.plaidTxId)}`)
    return runTransaction(db, async transaction => {
      if ((await transaction.get(ref)).exists()) return false
      transaction.set(ref, { ...data, ...yearOf(data), createdAt: serverTimestamp() })
      return true
    })
  }

  async function applyCorrections(changes, previousBackupId, backupField) {
    const updatedIds = changes.flatMap(({ activity }) => activity ? [activity.id] : [])
    const creditKeys = changes.flatMap(({ data }) => [data.alaskaFlightKey, data.statementMatchKey].filter(Boolean))
    if (new Set(updatedIds).size !== updatedIds.length || new Set(creditKeys).size !== creditKeys.length) {
      throw new Error('Each transaction and match can be selected once.')
    }
    if (isDemoUid(uid)) {
      for (const { activity, data } of changes) {
        if (activity) await updateActivity(activity.id, data)
        else await addActivity(data)
      }
      return
    }
    const userRef = doc(db, 'users', uid)
    const backupId = crypto.randomUUID()
    const activityCollection = collection(db, 'users', uid, 'activities')
    const refs = await Promise.all(changes.map(async ({ activity, data }) => {
      if (activity) return doc(activityCollection, activity.id)
      const key = data.alaskaActivityKey || data.statementMatchKey
      if (!key) return doc(activityCollection)
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
      const id = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
      return doc(activityCollection, `${data.alaskaActivityKey ? 'alaska' : 'statement'}_${id}`)
    }))
    await runTransaction(db, async transaction => {
      const [user, ...snapshots] = await Promise.all([userRef, ...refs].map(ref => transaction.get(ref)))
      if ((user.data()?.[backupField]?.id ?? null) !== previousBackupId) {
        throw new Error('The saved backup changed. Review the current backup and try again.')
      }
      const entries = changes.map(({ activity, data }, index) => {
        const saved = snapshots[index].data()
        const after = { ...data, ...yearOf(data) }
        if (!activity) {
          if (saved) throw new Error('A new transaction already exists. Review the upload again.')
          return { id: refs[index].id, created: true, after }
        }
        const fields = activity.type === 'card_spend'
          ? ['type', 'date', 'amount', 'notes', 'postedDate', 'purchaseDate', 'excludedFromCardPoints', 'statementDuplicate', 'airlineTicketNumber', 'statementMatchKey', 'statementAccountKey', 'cardLast4']
          : ['type', 'date', 'statusPoints', 'flightNumber', 'origin', 'destination', 'countsTowardStatus', 'importedFrom', 'manuallyFlown', 'alaskaFlightKey']
        if (!saved || fields.some(field => saved[field] !== activity[field])
          || (activity.type === 'card_spend' && data.excludedFromCardPoints && !data.statementMatchKey && saved.plannedAs)) {
          throw new Error('A transaction changed while you were reviewing. Reload the upload and review again.')
        }
        const before = Object.fromEntries(Object.keys(after).filter(key => saved[key] !== undefined)
          .map(key => [key, saved[key]]))
        return { id: activity.id, type: activity.type, before, after }
      })
      // Replace the entire backup so entries from older cleanups cannot carry over.
      if (user.exists()) {
        transaction.update(userRef, { [backupField]: { id: backupId, savedAt: serverTimestamp(), entries } })
      } else {
        transaction.set(userRef, { [backupField]: { id: backupId, savedAt: serverTimestamp(), entries } })
      }
      entries.forEach(({ after, created }, index) => {
        if (created) transaction.set(refs[index], { ...after, createdAt: serverTimestamp() })
        else transaction.update(refs[index], after)
      })
    })
  }

  async function restoreCorrections(backupId, backupField) {
    const userRef = doc(db, 'users', uid)
    await runTransaction(db, async transaction => {
      const backup = (await transaction.get(userRef)).data()?.[backupField]
      if (backup?.id !== backupId) throw new Error('The saved backup changed. Review the current backup and try again.')

      const refs = backup.entries.map(({ id }) => doc(db, 'users', uid, 'activities', id))
      const snapshots = await Promise.all(refs.map(ref => transaction.get(ref)))
      backup.entries.forEach(({ before, after, created, type }, index) => {
        const saved = snapshots[index].data()
        if (saved?.type !== (type || after.type || 'card_spend') || Object.keys(after).some(key => saved[key] !== after[key])) {
          throw new Error('A backed-up transaction was edited or deleted. Restore stopped to protect your newer changes.')
        }
        if (created) {
          if (Object.keys(saved).some(key => key !== 'createdAt' && !Object.hasOwn(after, key))) {
            throw new Error('An added transaction changed after cleanup. Restore stopped to protect your newer changes.')
          }
          transaction.delete(refs[index])
          return
        }
        const original = Object.fromEntries(Object.keys(after).map(key =>
          [key, Object.hasOwn(before, key) ? before[key] : deleteField()]))
        transaction.update(refs[index], original)
      })
      transaction.update(userRef, { [backupField]: deleteField() })
    })
  }

  async function removeActivity(id) {
    if (isDemoUid(uid)) return demoDb.remove('activities', id)
    await deleteDoc(doc(db, 'users', uid, 'activities', id))
  }

  async function updateActivity(id, data) {
    if (isDemoUid(uid)) return demoDb.update('activities', id, { ...data, ...yearOf(data) })
    await updateDoc(doc(db, 'users', uid, 'activities', id), { ...data, ...yearOf(data) })
  }

  const [today, setToday] = useState(getToday)
  useEffect(() => {
    let timer
    function refreshDate() {
      const now = new Date()
      const nextDay = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
      setToday(getToday())
      timer = setTimeout(refreshDate, nextDay - now.getTime())
    }
    refreshDate()
    return () => clearTimeout(timer)
  }, [])

  const activities = allActivities.filter(a => a.year === year)
  const cardMonths = getCardMonths(allActivities, year, today)
  const statusBreakdown = getStatusBreakdown(activities, cardMonths, today)
  const earnedPoints = Object.values(statusBreakdown).reduce((sum, group) => sum + group.earned, 0)
  const plannedPoints = Object.values(statusBreakdown).reduce((sum, group) => sum + group.planned, 0)
  const totalPoints = earnedPoints + plannedPoints
  return { activities, allActivities, cardMonths, statusBreakdown, loading, error, retryActivities, earnedPoints, plannedPoints, totalPoints, addActivity, removeActivity, updateActivity, importPlaidActivity, applyCorrections, restoreCorrections }
}

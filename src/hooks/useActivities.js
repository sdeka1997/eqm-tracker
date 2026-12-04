import { useState, useEffect } from 'react'
import {
  collection, addDoc, deleteDoc, updateDoc, doc, onSnapshot,
  serverTimestamp,
} from 'firebase/firestore'
import { db } from '../firebase'
import { isDemoUid, subscribeDemo, demoDb } from '../demo/demoStore'
import { getCardCycles, getStatusBreakdown, getToday } from '../utils/calculations'

export function useActivities(uid, year, closingDay) {
  const [allActivities, setActivities] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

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
    const unsub = onSnapshot(
      collection(db, 'users', uid, 'activities'),
      (snap) => {
        const docs = snap.docs.map((d) => ({ ...d.data(), id: d.id }))
        // Sort client-side — avoids needing a Firestore composite index
        docs.sort((a, b) => (b.date || '').localeCompare(a.date || ''))
        setActivities(docs)
        setLoading(false)
        setError(null)
      },
      (err) => {
        console.error('Firestore error:', err)
        setLoading(false)
        setError(err.message)
      },
    )
    return unsub
  }, [uid])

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
  const cardCycles = getCardCycles(allActivities, year, closingDay)
  const statusBreakdown = getStatusBreakdown(activities, cardCycles, today)
  const earnedPoints = Object.values(statusBreakdown).reduce((sum, group) => sum + group.earned, 0)
  const plannedPoints = Object.values(statusBreakdown).reduce((sum, group) => sum + group.planned, 0)
  const totalPoints = earnedPoints + plannedPoints
  return { activities, allActivities, cardCycles, statusBreakdown, loading, error, earnedPoints, plannedPoints, totalPoints, addActivity, removeActivity, updateActivity }
}

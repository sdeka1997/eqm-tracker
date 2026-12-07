import { useState, useEffect } from 'react'
import {
  collection, addDoc, updateDoc, doc, onSnapshot,
  serverTimestamp, runTransaction, deleteField, getDocsFromServer, getDocFromServer, query, where,
} from 'firebase/firestore'
import { hasUnreviewedPlaidOverlap, plaidOverlapCandidates } from '../utils/cardStatement'
import { db } from '../firebase'
import { isDemoUid, subscribeDemo, demoDb } from '../demo/demoStore'
import { getCardMonths, getStatusBreakdown, getToday } from '../utils/calculations'

const cardReviewFields = ['type', 'date', 'amount', 'notes', 'postedDate', 'purchaseDate', 'excludedFromCardPoints',
  'statementDuplicate', 'airlineTicketNumber', 'statementMatchKey', 'statementAccountKey', 'cardLast4', 'plaidTxId',
  'plaidAccountId', 'plaidOriginalDescription', 'plaidName', 'plaidMerchantName', 'source']

function sameReviewedCard(saved, reviewed) {
  return saved && cardReviewFields.every(field => saved[field] === reviewed[field])
    && !!saved.plannedAs === !!reviewed.plannedAs
    && JSON.stringify(saved.plaidTxAliases || []) === JSON.stringify(reviewed.plaidTxAliases || [])
}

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

  async function loadPlaidLedger() {
    const userRef = doc(db, 'users', uid)
    const initial = (await getDocFromServer(userRef)).data()
    const snapshot = await getDocsFromServer(query(collection(userRef, 'activities'), where('type', '==', 'card_spend')))
    const current = (await getDocFromServer(userRef)).data()
    const revision = current?.cardSyncRevision || 0
    const backupId = current?.cardStatementBackup?.id ?? null
    if (revision !== (initial?.cardSyncRevision || 0) || backupId !== (initial?.cardStatementBackup?.id ?? null)) {
      throw new Error('Card spend changed while starting sync. Start the sync again.')
    }
    return { revision, backupId, ledger: snapshot.docs.map(record => ({ ...record.data(), id: record.id })) }
  }

  async function importPlaidActivity(data, match, reviewedIds = [], statementBackupId, expectedRevision) {
    const userRef = doc(db, 'users', uid)
    const activitiesRef = collection(userRef, 'activities')
    const ref = doc(activitiesRef, `plaid_${encodeURIComponent(data.plaidTxId)}`)
    const matchRef = match && doc(activitiesRef, match.id)
    return runTransaction(db, async transaction => {
      const [existing, user] = await Promise.all([transaction.get(ref), transaction.get(userRef)])
      if (existing.exists()) return false
      if ((user.data()?.cardStatementBackup?.id ?? null) !== statementBackupId) {
        throw new Error('Statement review changed during sync. Start the sync again.')
      }
      const revision = user.data()?.cardSyncRevision || 0
      if (expectedRevision !== undefined && revision !== expectedRevision) {
        throw new Error('Another sync changed card spend. Start the sync again.')
      }
      const posted = { ...data, ...yearOf(data), createdAt: serverTimestamp() }
      if (matchRef) {
        const saved = (await transaction.get(matchRef)).data()
        if (!reviewedIds.includes(match.id) || !sameReviewedCard(saved, match)
          || !plaidOverlapCandidates(data, [saved]).length) {
          throw new Error('A ledger match changed during sync. Start the sync again.')
        }
        if (saved.source === 'bank_statement' && !saved.plaidTxId && !saved.plaidTxAliases?.length) {
          // Keep the Plaid entry for undo while the statement entry remains the ledger record.
          transaction.set(ref, { ...posted, type: 'plaid_statement_link', linkedStatementId: match.id })
          transaction.update(matchRef, { plaidTxId: data.plaidTxId })
        } else {
          // Record the new Plaid ID without counting a second copy or replacing the existing ledger entry.
          transaction.set(ref, { ...posted, type: 'plaid_transaction_link', linkedActivityId: match.id })
          const metadata = Object.fromEntries(['plaidOriginalDescription', 'plaidName', 'plaidMerchantName', 'airlineTicketNumber', 'cardLast4']
            .filter(field => !saved[field] && data[field]).map(field => [field, data[field]]))
          transaction.update(matchRef, { ...metadata, plaidAccountId: data.plaidAccountId,
            plaidTxAliases: [...(saved.plaidTxAliases || []), data.plaidTxId] })
        }
      } else {
        transaction.set(ref, posted)
      }
      transaction.set(userRef, { cardSyncRevision: revision + 1 }, { merge: true })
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
    const cardAdditions = backupField === 'cardStatementBackup' ? changes.filter(change => !change.activity) : []
    const updated = new Set(updatedIds)
    const duplicateKeeps = [...new Map(changes.flatMap(({ duplicateKeeps = [] }) => duplicateKeeps)
      .filter(activity => !updated.has(activity.id)).map(activity => [activity.id, activity])).values()]
    const ledgerRevision = cardAdditions.length ? (await getDocFromServer(userRef)).data()?.cardSyncRevision || 0 : null
    if (cardAdditions.length) {
      const snapshot = await getDocsFromServer(query(activityCollection, where('source', '==', 'plaid')))
      const plaidRows = snapshot.docs.map(record => ({ ...record.data(), id: record.id }))
      if (hasUnreviewedPlaidOverlap(changes, plaidRows)) {
        throw new Error('A proposed addition overlaps a Plaid charge. Reload the statement and review the match.')
      }
    }
    await runTransaction(db, async transaction => {
      const [user, ...snapshots] = await Promise.all([userRef, ...refs].map(ref => transaction.get(ref)))
      const keeps = await Promise.all(duplicateKeeps.map(({ id }) => transaction.get(doc(activityCollection, id))))
      if ((user.data()?.[backupField]?.id ?? null) !== previousBackupId) {
        throw new Error('The saved backup changed. Review the current backup and try again.')
      }
      if (ledgerRevision !== null && (user.data()?.cardSyncRevision || 0) !== ledgerRevision) {
        throw new Error('Card sync changed the ledger during review. Reload the statement and review again.')
      }
      if (keeps.some((snapshot, index) => !sameReviewedCard(snapshot.data(), duplicateKeeps[index]))) {
        throw new Error('A transaction you planned to keep changed. Review the duplicate copies again.')
      }
      const entries = changes.map(({ activity, data }, index) => {
        const saved = snapshots[index].data()
        const after = { ...data, ...yearOf(data) }
        if (!activity) {
          if (saved) throw new Error('A new transaction already exists. Review the upload again.')
          return { id: refs[index].id, created: true, after }
        }
        const unchanged = activity.type === 'card_spend' ? sameReviewedCard(saved, activity)
          : saved && ['type', 'date', 'statusPoints', 'flightNumber', 'origin', 'destination', 'countsTowardStatus',
            'importedFrom', 'manuallyFlown', 'alaskaFlightKey'].every(field => saved[field] === activity[field])
        if (!unchanged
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
      const plaidLinks = await Promise.all(snapshots.map(async (snapshot, index) => {
        const id = snapshot.data()?.plaidTxId
        if (!backup.entries[index].created || !id || backupField !== 'cardStatementBackup') return null
        const ref = doc(db, 'users', uid, 'activities', `plaid_${encodeURIComponent(id)}`)
        return transaction.get(ref)
      }))
      backup.entries.forEach(({ before, after, created, type }, index) => {
        const saved = snapshots[index].data()
        if (saved?.type !== (type || after.type || 'card_spend') || Object.keys(after).some(key => saved[key] !== after[key])) {
          throw new Error('A backed-up transaction was edited or deleted. Restore stopped to protect your newer changes.')
        }
        if (created) {
          if (Object.keys(saved).some(key => key !== 'createdAt' && !(key === 'plaidTxId' && plaidLinks[index]) && !Object.hasOwn(after, key))) {
            throw new Error('An added transaction changed after cleanup. Restore stopped to protect your newer changes.')
          }
          const link = plaidLinks[index]
          if (link) {
            const imported = link.data()
            if (imported?.type !== 'plaid_statement_link' || imported.linkedStatementId !== refs[index].id) {
              throw new Error('The saved Plaid link changed. Restore stopped.')
            }
            transaction.update(link.ref, { type: 'card_spend', linkedStatementId: deleteField() })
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
    const ref = doc(db, 'users', uid, 'activities', id)
    await runTransaction(db, async transaction => {
      const current = (await transaction.get(ref)).data()
      const aliases = await Promise.all((current?.plaidTxAliases || []).map(txId =>
        transaction.get(doc(db, 'users', uid, 'activities', `plaid_${encodeURIComponent(txId)}`))))
      if (current?.source === 'bank_statement' && current.plaidTxId) {
        const linkRef = doc(db, 'users', uid, 'activities', `plaid_${encodeURIComponent(current.plaidTxId)}`)
        const link = (await transaction.get(linkRef)).data()
        if (link?.type === 'plaid_statement_link' && link.linkedStatementId === id) {
          transaction.update(linkRef, { type: 'card_spend', linkedStatementId: deleteField() })
        }
      }
      for (const alias of aliases) {
        const link = alias.data()
        if (link?.type === 'plaid_transaction_link' && link.linkedActivityId === id) transaction.delete(alias.ref)
      }
      transaction.delete(ref)
    })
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
      const nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime()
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
  return { activities, allActivities, cardMonths, statusBreakdown, loading, error, retryActivities, earnedPoints, plannedPoints, totalPoints, addActivity, removeActivity, updateActivity, loadPlaidLedger, importPlaidActivity, applyCorrections, restoreCorrections }
}

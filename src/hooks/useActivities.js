import { useState, useEffect, useMemo } from 'react'
import {
  collection, addDoc, updateDoc, doc, onSnapshot,
  serverTimestamp, runTransaction, deleteField, getDocsFromServer, getDocFromServer, query, where,
} from 'firebase/firestore'
import { hasUnreviewedPlaidOverlap, plaidOverlapCandidates } from '../utils/cardStatement'
import { db } from '../firebase'
import { planFlightBonuses } from '../utils/flightBonuses'
import { isDemoUid, subscribeDemo, demoDb } from '../demo/demoStore'
import { getCardMonths, getStatusBreakdown, getToday, projectionSnapshot } from '../utils/calculations'
import { activeStatementLedger, archivedPlannedPurchases, canRestorePlaidPostingDate, confirmedCardFields, coveredByStatement, coveredPlaidDate, isBankImport, isStatementBacked, maxCardAssignments,
  planStatementImport, statementEntryId, statementPeriodType, statementReviewKey } from '../utils/statementCoverage'

const cardReviewFields = ['type', 'date', 'amount', 'notes', 'postedDate', 'purchaseDate', 'excludedFromCardPoints',
  'statementDuplicate', 'airlineTicketNumber', 'statementMatchKey', 'statementAccountKey', 'cardLast4', 'plaidTxId',
  'plaidAccountId', 'plaidOriginalDescription', 'plaidName', 'plaidMerchantName', 'source', 'cardAssignmentConfirmed']

function sameReviewedCard(saved, reviewed) {
  return saved && cardReviewFields.every(field => saved[field] === reviewed[field])
    && !!saved.plannedAs === !!reviewed.plannedAs
    && JSON.stringify(saved.plaidTxAliases || []) === JSON.stringify(reviewed.plaidTxAliases || [])
}

export function useActivities(uid, year) {
  const [records, setActivities] = useState([])
  const allActivities = useMemo(() => activeStatementLedger(records), [records])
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
    const snapshot = await getDocsFromServer(query(collection(userRef, 'activities'), where('type', 'in', ['card_spend', statementPeriodType])))
    const current = (await getDocFromServer(userRef)).data()
    const revision = current?.cardSyncRevision || 0
    const backupId = current?.cardStatementBackup?.id ?? null
    if (revision !== (initial?.cardSyncRevision || 0) || backupId !== (initial?.cardStatementBackup?.id ?? null)) {
      throw new Error('Card spend changed while starting sync. Start the sync again.')
    }
    const records = snapshot.docs.map(record => ({ ...record.data(), id: record.id }))
    return { revision, backupId, ledger: records.filter(record => record.type === 'card_spend'),
      periods: records.filter(record => record.type === statementPeriodType) }
  }

  async function saveStatementImport(statements, previewKey) {
    const { revision, backupId, periods, ledger } = await loadPlaidLedger()
    const plan = planStatementImport([...periods, ...ledger], statements)
    if (plan.unknown.length || !plan.periods.length || statementReviewKey(plan) !== previewKey) {
      throw new Error('The card ledger changed. Review the refreshed import before saving.')
    }
    const userRef = doc(db, 'users', uid)
    await runTransaction(db, async transaction => {
      const user = (await transaction.get(userRef)).data()
      if ((user?.cardSyncRevision || 0) !== revision || (user?.cardStatementBackup?.id ?? null) !== backupId) {
        throw new Error('The card ledger changed. Review the refreshed import before saving.')
      }
      for (const { id, ...period } of plan.periods) {
        transaction.set(doc(userRef, 'activities', id), { ...period, createdAt: serverTimestamp() })
      }
      transaction.set(userRef, {
        cardSyncRevision: revision + 1,
        statementImportCoverage: [...periods, ...plan.periods].map(({ id, accountLast4, start, end }) => ({ id, accountLast4, start, end })),
        statementImportBackup: { id: crypto.randomUUID(), periodIds: plan.periods.map(({ id }) => id), savedAt: serverTimestamp() },
      }, { merge: true })
    })
  }

  async function saveCardAssignments(entries, card, coverageIds) {
    if (!/^\d{4}$/.test(card.last4) || !entries.length || entries.length > maxCardAssignments
      || new Set(entries.map(entry => entry.id)).size !== entries.length) {
      throw new Error('Choose a card and review the selected entries again.')
    }
    const after = confirmedCardFields(card)
    const userRef = doc(db, 'users', uid)
    const refs = entries.map(entry => doc(userRef, 'activities', entry.id))
    await runTransaction(db, async transaction => {
      const [userSnap, ...snapshots] = await Promise.all([userRef, ...refs].map(ref => transaction.get(ref)))
      const user = userSnap.data()
      const savedCoverage = (user?.statementImportCoverage || []).map(period => period.id).sort()
      if (JSON.stringify(savedCoverage) !== JSON.stringify([...coverageIds].sort())) {
        throw new Error('Saved statement dates changed. Review the card assignment again.')
      }
      const changes = snapshots.map((snapshot, index) => {
        const current = snapshot.data()
        if (!sameReviewedCard(current, entries[index]) || !isBankImport(current)
          || current.statementAccountKey || current.cardAssignmentConfirmed
          || (current.cardLast4 && current.cardLast4 !== card.last4)) {
          throw new Error('A selected entry changed. Review the card assignment again.')
        }
        const before = Object.fromEntries(Object.keys(after).filter(field => Object.hasOwn(current, field))
          .map(field => [field, current[field]]))
        return { id: snapshot.id, before }
      })
      refs.forEach(ref => transaction.update(ref, after))
      transaction.set(userRef, {
        cardSyncRevision: (user?.cardSyncRevision || 0) + 1,
        cardAssignmentBackup: { id: crypto.randomUUID(), after, changes, coverageIds: savedCoverage },
      }, { merge: true })
    })
  }

  async function undoCardAssignments(backupId) {
    const userRef = doc(db, 'users', uid)
    await runTransaction(db, async transaction => {
      const user = (await transaction.get(userRef)).data()
      const backup = user?.cardAssignmentBackup
      if (backup?.id !== backupId) throw new Error('The card assignment backup changed. Reopen Fix data.')
      const latestCoverage = (user.statementImportCoverage || []).filter(period => !backup.coverageIds.includes(period.id))
      const snapshots = await Promise.all(backup.changes.map(({ id }) => transaction.get(doc(userRef, 'activities', id))))
      snapshots.forEach((snapshot, index) => {
        const entry = snapshot.data()
        if (!entry || Object.keys(backup.after).some(key => entry[key] !== backup.after[key])) {
          throw new Error('An assigned entry changed. Reopen Fix data before making more changes.')
        }
        if (coveredPlaidDate(entry, latestCoverage)) {
          throw new Error('A newer statement uses this card assignment. Remove that statement first.')
        }
        const { before } = backup.changes[index]
        transaction.update(snapshot.ref, Object.fromEntries(Object.keys(backup.after)
          .map(key => [key, Object.hasOwn(before, key) ? before[key] : deleteField()])))
      })
      transaction.update(userRef, { cardSyncRevision: (user.cardSyncRevision || 0) + 1, cardAssignmentBackup: deleteField() })
    })
  }

  async function removeStatementImport(statement) {
    const userRef = doc(db, 'users', uid)
    const activitiesRef = collection(userRef, 'activities')
    const statementRef = doc(activitiesRef, statement.id)
    await runTransaction(db, async transaction => {
      const [userSnapshot, statementSnapshot] = await Promise.all([transaction.get(userRef), transaction.get(statementRef)])
      const user = userSnapshot.data()
      const saved = statementSnapshot.data()
      if (saved?.type !== statementPeriodType || saved.fingerprint !== statement.fingerprint
        || saved.createdAt?.valueOf() !== statement.createdAt?.valueOf()) {
        throw new Error('This statement changed. Review the saved statements again.')
      }

      // Inherited links remain on the bank charges. Restore only purchases linked directly to statement rows.
      const purchases = saved.rows.flatMap(row => row.plannedAs ? [row.plannedAs] : [])
      // The statement delete and coverage update use the other two transaction writes.
      if (purchases.length > 498) {
        throw new Error('Unmatch some planned purchases from this statement before removing it.')
      }
      for (const purchase of purchases) {
        transaction.set(doc(activitiesRef), { ...purchase, ...yearOf(purchase), createdAt: serverTimestamp() })
      }

      const backup = user?.statementImportBackup
      const remainingPeriodIds = backup?.periodIds?.filter(id => id !== statement.id)
      transaction.delete(statementRef)
      transaction.set(userRef, {
        cardSyncRevision: (user?.cardSyncRevision || 0) + 1,
        statementImportCoverage: (user?.statementImportCoverage || []).filter(period => period.id !== statement.id),
        ...(remainingPeriodIds && remainingPeriodIds.length !== backup.periodIds.length && {
          statementImportBackup: remainingPeriodIds.length ? { ...backup, periodIds: remainingPeriodIds } : deleteField(),
        }),
      }, { merge: true })
    })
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
      const coverage = user.data()?.statementImportCoverage || []
      if (coverage.length && (!data.cardLast4 || coveredPlaidDate(data, coverage))) {
        throw new Error('Start sync again to check which dates are covered by saved statements.')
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
      if (backupField === 'cardStatementBackup' && user.data()?.statementImportCoverage?.length) {
        throw new Error('Verified statements now determine spend for their covered dates. Reopen statement review.')
      }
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
            'importedFrom', 'manuallyFlown', 'alaskaFlightKey', 'alaskaActivityKey', 'statusPointsSource', 'description', 'linkedFlightId']
            .every(field => saved[field] === activity[field])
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
      const user = (await transaction.get(userRef)).data()
      const backup = user?.[backupField]
      if (backup?.id !== backupId) throw new Error('The saved backup changed. Review the current backup and try again.')
      if (backupField === 'cardStatementBackup' && user.statementImportCoverage?.length) {
        throw new Error('Undo the verified statement import before restoring a previous CSV review.')
      }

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
    if (statementEntryId(id)) throw new Error('Use the statement import backup to undo verified charges.')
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

  async function updateActivity(id, data, reviewedFlight) {
    if (statementEntryId(id)) throw new Error('Verified statement dates and amounts are set by the PDF.')
    const changes = { ...data, ...yearOf(data) }
    if (isDemoUid(uid)) return demoDb.update('activities', id, changes)
    const ref = doc(db, 'users', uid, 'activities', id)
    if (reviewedFlight && ['statusPoints', 'date', 'distanceMiles', 'alaskaFlightKey'].some(field => Object.hasOwn(data, field))) {
      return runTransaction(db, async transaction => {
        const saved = (await transaction.get(ref)).data()
        const reviewedFields = ['type', 'date', 'flightNumber', 'origin', 'destination', 'distanceMiles', 'bookingType', 'fareOption', 'manuallyFlown',
          'statusPoints', 'statusPointsSource', 'alaskaFlightKey']
        if (!saved || reviewedFields.some(field => saved[field] !== reviewedFlight[field])) {
          throw new Error('This flight changed while you were editing. Reopen it and try again.')
        }
        transaction.update(ref, changes)
      })
    }
    await updateDoc(ref, changes)
  }

  async function saveFlightDetails(flight, data, drafts, originals) {
    const changes = planFlightBonuses(flight.id, drafts, originals)
    const flightFields = ['type', 'date', 'flightNumber', 'origin', 'destination', 'distanceMiles',
      'bookingType', 'fareOption', 'statusPoints', 'statusPointsSource', 'alaskaFlightKey', 'flightBonusRevision']
    const bonusFields = ['type', 'date', 'description', 'statusPoints', 'linkedFlightId', 'alaskaActivityKey']
    const same = (saved, reviewed, fields) => saved && fields.every(field => saved[field] === reviewed[field])
    if (isDemoUid(uid)) {
      await updateActivity(flight.id, { ...data, flightBonusRevision: (flight.flightBonusRevision || 0) + 1 })
      for (const { original, data: bonus } of changes) {
        if (original) await updateActivity(original.id, bonus)
        else await addActivity(bonus)
      }
      return
    }
    const activitiesRef = collection(db, 'users', uid, 'activities')
    const flightRef = doc(activitiesRef, flight.id)
    const writes = changes.map(change => ({ ...change,
      ref: change.original ? doc(activitiesRef, change.original.id) : doc(activitiesRef) }))
    await runTransaction(db, async transaction => {
      const savedFlight = (await transaction.get(flightRef)).data()
      const savedBonuses = await Promise.all(writes.map(write => write.original ? transaction.get(write.ref) : null))
      if (!same(savedFlight, flight, flightFields) || writes.some((write, index) => write.original &&
        !same(savedBonuses[index]?.data(), write.original, bonusFields))) {
        throw new Error('The flight or a bonus changed while you were editing. Reopen the flight.')
      }
      transaction.update(flightRef, { ...data, ...yearOf(data), flightBonusRevision: (savedFlight.flightBonusRevision || 0) + 1 })
      writes.forEach(write => {
        if (write.original) transaction.update(write.ref, write.data)
        else transaction.set(write.ref, { ...write.data, createdAt: serverTimestamp() })
      })
    })
  }

  async function correctCardPostingDate(activity, date, { excludedFromCardPoints, plaidMatch } = {}) {
    const parsed = new Date(date)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(+parsed) ||
      parsed.toISOString().slice(0, 10) !== date || date > getToday()) {
      throw new Error('Enter the posting date shown by your bank.')
    }
    if (activity.type !== 'card_spend' || statementEntryId(activity.id) || isStatementBacked(activity)) {
      throw new Error('Verified statement charges use the posting date printed on the PDF.')
    }
    const changes = { date, postedDate: date }
    if (excludedFromCardPoints !== undefined) {
      changes.excludedFromCardPoints = excludedFromCardPoints
      if (!excludedFromCardPoints && activity.statementDuplicate) changes.statementDuplicate = false
    }
    if (isDemoUid(uid)) return updateActivity(activity.id, changes)

    const userRef = doc(db, 'users', uid)
    const ref = doc(userRef, 'activities', activity.id)
    await runTransaction(db, async transaction => {
      const [user, snapshot] = await Promise.all([transaction.get(userRef), transaction.get(ref)])
      const saved = snapshot.data()
      if (!sameReviewedCard(saved, activity)) {
        throw new Error('This transaction changed. Close the editor and review it again.')
      }
      const coverage = user.data()?.statementImportCoverage || []
      const dates = [saved.postedDate || saved.date, date]
      if (plaidMatch) {
        if (date !== plaidMatch.postedDate || !canRestorePlaidPostingDate(saved, plaidMatch, coverage)) {
          throw new Error('This Plaid date can no longer be restored. Run sync again.')
        }
      } else if (isBankImport(saved) && coverage.some(period => (!saved.cardLast4 || saved.cardLast4 === period.accountLast4) &&
        dates.some(day => day >= period.start && day <= period.end))) {
        throw new Error('Use the saved bank statement to review this card and date range. The posting date was not changed.')
      }
      transaction.update(ref, { ...changes, ...yearOf(changes) })
      transaction.set(userRef, { cardSyncRevision: (user.data()?.cardSyncRevision || 0) + 1 }, { merge: true })
    })
  }

  async function updateStatementProjection(id, projection) {
    const { periodId, index } = statementEntryId(id)
    const activitiesRef = collection(db, 'users', uid, 'activities')
    const periodRef = doc(activitiesRef, periodId)
    const projectionRef = projection ? doc(activitiesRef, projection.id) : doc(activitiesRef)
    await runTransaction(db, async transaction => {
      const period = (await transaction.get(periodRef)).data()
      const row = period?.rows?.[index]
      if (period?.type !== statementPeriodType || !row) throw new Error('The statement changed. Reopen the transaction.')
      const sourceRef = row.plannedSourceId && doc(activitiesRef, row.plannedSourceId)
      const source = sourceRef && (await transaction.get(sourceRef)).data()
      const original = projection && (await transaction.get(projectionRef)).data()
      const inheritedPurchase = source?.plannedAs && coveredByStatement({ ...source, id: sourceRef.id }, [period]) && source.plannedAs
      const linkedPurchase = row.plannedAs || inheritedPurchase
      if (projection ? linkedPurchase || original?.type !== 'card_projection' : !linkedPurchase) {
        throw new Error('The planned purchase changed. Reopen the transaction.')
      }
      const plannedAs = original ? projectionSnapshot(original) : null
      transaction.update(periodRef, { rows: period.rows.map((item, i) => i === index ? { ...item, plannedAs, plannedSourceId: null } : item) })
      if (projection) transaction.delete(projectionRef)
      else {
        if (inheritedPurchase) transaction.update(sourceRef, { plannedAs: null })
        transaction.set(projectionRef, { ...linkedPurchase, ...yearOf(linkedPurchase), createdAt: serverTimestamp() })
      }
    })
  }

  async function unlinkArchivedCardProjection(activity) {
    const { ledger, periods, revision } = await loadPlaidLedger()
    if (!archivedPlannedPurchases([...ledger, ...periods]).some(entry => entry.id === activity.id)) {
      throw new Error('The archived purchase changed. Review it again.')
    }
    const userRef = doc(db, 'users', uid)
    const sourceRef = doc(userRef, 'activities', activity.id)
    const projectionRef = doc(collection(userRef, 'activities'))
    await runTransaction(db, async transaction => {
      const [user, snapshot] = await Promise.all([transaction.get(userRef), transaction.get(sourceRef)])
      const saved = snapshot.data()
      if ((user.data()?.cardSyncRevision || 0) !== revision || !saved?.plannedAs || !sameReviewedCard(saved, activity)) {
        throw new Error('The archived purchase changed. Review it again.')
      }
      transaction.update(sourceRef, { plannedAs: null })
      transaction.set(projectionRef, { ...saved.plannedAs, ...yearOf(saved.plannedAs), createdAt: serverTimestamp() })
    })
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
  const statusBreakdown = getStatusBreakdown(activities, cardMonths, today, allActivities)
  const livePoints = Object.values(statusBreakdown).reduce((sum, group) => sum + group.earned, 0)
  const earnedPoints = livePoints - statusBreakdown.card.live
  const plannedPoints = Object.values(statusBreakdown).reduce((sum, group) => sum + group.planned, 0)
  const totalPoints = livePoints + plannedPoints
  return { activities, allActivities, records, cardMonths, statusBreakdown, loading, error, retryActivities, earnedPoints, livePoints, plannedPoints, totalPoints, saveFlightDetails, addActivity, removeActivity, updateActivity, correctCardPostingDate, updateStatementProjection, unlinkArchivedCardProjection, loadPlaidLedger, importPlaidActivity, applyCorrections, restoreCorrections, saveStatementImport, removeStatementImport, saveCardAssignments, undoCardAssignments }
}

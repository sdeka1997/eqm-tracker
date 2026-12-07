import { useState } from 'react'
import { getCardMonths, isProjectionAwaitingMatch, isProjectionOverdue, getToday, projectionSnapshot, rankChargeSuggestions } from '../utils/calculations'
import MatchPicker, { dayGapLabel, FlagNote } from './MatchPicker'
import Modal from './Modal'
import { useEscapeClose } from '../hooks/useEscapeClose'
import ModalFooter from './ModalFooter'
import { useUndoDelete } from '../hooks/useUndoDelete'
import UndoToasts from './UndoToasts'
import { isBankImport, isStatementBacked } from '../utils/statementCoverage'

const cardMonthFormat = new Intl.DateTimeFormat('en-US', { month: 'long', timeZone: 'UTC' })

function EditDateModal({ activity, onSave, onUnmatch, onDelete, onClose }) {
  const isBonus = activity.type === 'anniversary_bonus'
  const fromStatement = !!activity.statementPeriodId || activity.archivedProjection
  const canEditDate = !fromStatement && !isStatementBacked(activity)
  const [date, setDate] = useState(activity.date || '')
  const [excluded, setExcluded] = useState(!!activity.excludedFromCardPoints)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const close = () => { if (!saving) onClose() }
  useEscapeClose(close)

  async function save(action) {
    setSaving(true)
    setError('')
    try {
      await action()
    } catch (error) {
      setError(error.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal onClose={close} maxWidth="max-w-sm">
        <div className="p-5 border-b border-slate-100">
          <h3 className="font-semibold text-slate-800">{activity.archivedProjection ? 'Archived card charge'
            : fromStatement ? 'Verified statement charge' : isBonus ? 'Anniversary Bonus' : 'Edit Posting Date'}</h3>
          <p className="text-xs text-slate-400 mt-0.5 truncate">{isBonus ? `+${(activity.statusPoints || 0).toLocaleString()} SP` : activity.notes || 'Card Spend'}</p>
        </div>
        <div className="p-5 space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-500 mb-1.5">{isBonus ? 'Date' : 'Posting date'}</label>
            <input
              type="date"
              value={date}
              disabled={!canEditDate || saving}
              onChange={e => setDate(e.target.value)}
              className="w-full border border-slate-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-alaska-blue"
              autoFocus={canEditDate}
            />
          </div>
          {!isBonus && <label className="flex items-center gap-2 text-sm text-slate-600">
            <input type="checkbox" checked={excluded} disabled={fromStatement || saving} onChange={event => setExcluded(event.target.checked)} />
            Exclude from status points
          </label>}
          {activity.plannedAs && (
            <div className="flex items-center justify-between gap-3 text-xs bg-green-50 rounded-lg px-3 py-2">
              <span className="text-green-700 min-w-0">
                ✓ Matched to <span className="font-medium">{activity.plannedAs.notes || 'projected spend'}</span>
                <span className="text-green-600/70"> · ${(activity.plannedAs.amount || 0).toLocaleString()} · {activity.plannedAs.date}</span>
              </span>
              <button onClick={() => save(onUnmatch)} disabled={saving} className="shrink-0 text-alaska-blue hover:underline font-medium">Unmatch</button>
            </div>
          )}
          {date !== activity.date && (
            <p className="text-xs text-amber-600 bg-amber-50 rounded-lg px-3 py-2">
              Moving from {activity.date} → {date}
            </p>
          )}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        </div>
        {fromStatement ? (
          <button type="button" onClick={close} className="w-full border-t border-slate-100 py-3 text-sm font-medium text-alaska-blue">Close</button>
        ) : <ModalFooter onDelete={saving ? undefined : onDelete} onCancel={close} onSave={() => save(() => onSave(date, excluded))} saveDisabled={!date || saving} />}
    </Modal>
  )
}

function ProjectionModal({ projection, transactions, onSave, onMatch, onDelete, onClose }) {
  const [notes, setNotes] = useState(projection.notes || '')
  const [amount, setAmount] = useState(String(projection.amount ?? ''))
  const [date, setDate] = useState(projection.date || '')
  useEscapeClose(onClose)

  // Suggestions follow the amount and date being edited, so fixing either re-ranks the list.
  const target = parseFloat(amount) || 0
  const suggestions = rankChargeSuggestions({ amount: target, date }, transactions)
  const searchPool = [...transactions].sort((a, b) => b.date.localeCompare(a.date))
  const money = n => `$${(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

  function describe(t) {
    const diff = (t.amount || 0) - target
    const amountPart = Math.abs(diff) < 0.005 ? 'same amount' : `${diff > 0 ? '+' : '−'}$${Math.abs(diff).toLocaleString('en-US', { maximumFractionDigits: 0 })}`
    return {
      title: t.notes || 'Card spend',
      subtitle: [t.date, amountPart, dayGapLabel(t.date, date)].filter(Boolean).join(' · '),
      right: money(t.amount),
    }
  }

  const inputCls = 'w-full border border-slate-200 rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-alaska-blue'

  return (
    <Modal onClose={onClose} maxWidth="max-w-sm">
      <div className="p-5 border-b border-slate-100">
        <h3 className="font-semibold text-slate-800">Projected purchase</h3>
        <p className="text-xs text-slate-400 mt-0.5">Counts as planned before its expected date. Once that date arrives, match it to the posted charge.</p>
      </div>
      <div className="p-5 space-y-3">
        <input className={inputCls} value={notes} onChange={e => setNotes(e.target.value)} placeholder="What is it?" />
        <div className="grid grid-cols-2 gap-3">
          <input className={inputCls} type="number" min="0" step="0.01" value={amount} onChange={e => setAmount(e.target.value)} />
          <input className={inputCls} type="date" value={date} onChange={e => setDate(e.target.value)} />
        </div>
        {isProjectionOverdue(projection) && (
          <FlagNote>More than a week past its date with no matching charge.</FlagNote>
        )}
        <MatchPicker
          label="Already posted? Pick the real charge:"
          suggestions={suggestions}
          searchPool={searchPool}
          searchText={t => `${t.notes || ''} ${(t.amount || 0).toFixed(2)}`}
          describe={describe}
          onMatch={onMatch}
          emptyText="No charges within two weeks of this date. Try searching."
        />
      </div>
      <ModalFooter
        onDelete={onDelete}
        onCancel={onClose}
        onSave={() => onSave({ notes: notes.trim(), amount: parseFloat(amount) || 0, date })}
        saveDisabled={!(parseFloat(amount) > 0) || !date}
      />
    </Modal>
  )
}

export default function CardSpendSection({ months, year, cardCharges, archivedPurchases = [], onAdd, onDelete, onUpdate, onCorrectDate,
  onStatementProjection, onUnlinkArchived, onAddManual, onSync, onImportStatements, cardConnected }) {
  const [expanded, setExpanded] = useState(null)
  const [editingActivity, setEditingActivity] = useState(null)

  const cardItems = months.flatMap(month => month.items)
  const { requestDelete, undo, queue: undoQueue, pendingIds, deleteError } = useUndoDelete(onDelete, cardItems)
  const deleteItem = a => requestDelete(a.id, a.type === 'anniversary_bonus' ? 'Anniversary bonus' : a.notes || 'Card spend')

  const [editingProjection, setEditingProjection] = useState(null)
  const today = getToday()
  const visibleMonths = pendingIds.size ? getCardMonths(
    cardItems.filter(item => !pendingIds.has(item.id)), year, today,
  ) : months
  const hasCardItems = visibleMonths.length > 0
  const showSync = onSync && (hasCardItems || cardConnected)

  async function handleSaveDate(newDate, excluded) {
    if (newDate !== editingActivity.date && isBankImport(editingActivity)) {
      await onCorrectDate(editingActivity, newDate, { excludedFromCardPoints: excluded })
      setEditingActivity(null)
      return
    }
    const data = {}
    if (newDate !== editingActivity.date) {
      data.date = newDate
      if (editingActivity.type === 'card_spend') data.postedDate = newDate
    }
    if (editingActivity.type === 'card_spend' && excluded !== !!editingActivity.excludedFromCardPoints) {
      data.excludedFromCardPoints = excluded
      if (!excluded && editingActivity.statementDuplicate) data.statementDuplicate = false
    }
    if (Object.keys(data).length) await onUpdate(editingActivity.id, data)
    setEditingActivity(null)
  }

  return (
    <>
      <div className="bg-white rounded-2xl shadow-sm border border-slate-100 p-5">
        <div className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h2 className="font-semibold text-slate-800">Card Spend</h2>
              <button onClick={onAddManual} className="text-xs text-alaska-blue hover:underline font-medium">+ Add</button>
            </div>
            {(onImportStatements || showSync) && (
              <div className="flex shrink-0 items-center gap-1.5 whitespace-nowrap">
                {showSync && (
                  <button type="button" onClick={onSync}
                    className="text-xs border border-slate-200 text-slate-500 hover:border-alaska-teal hover:text-alaska-teal px-2.5 py-0.5 rounded-full transition-colors">
                    💳 Plaid
                  </button>
                )}
                {onImportStatements && (
                  <button type="button" onClick={onImportStatements}
                    className="text-xs border border-slate-200 text-slate-500 hover:border-alaska-teal hover:text-alaska-teal px-2.5 py-0.5 rounded-full transition-colors">
                    <span aria-hidden="true">📄</span> Statements
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        <UndoToasts queue={undoQueue} onUndo={undo} error={deleteError} />

        {archivedPurchases.length > 0 && (
          <details className="mb-3 rounded-lg border border-slate-200 p-3 text-sm">
            <summary className="cursor-pointer font-medium text-slate-700">Planned purchases linked to archived charges</summary>
            <ul className="mt-2 divide-y divide-slate-100">
              {archivedPurchases.map(activity => (
                <li key={activity.id}>
                  <button type="button" onClick={() => setEditingActivity({ ...activity, archivedProjection: true })}
                    className="w-full py-2 text-left text-xs text-alaska-blue hover:underline">
                    {activity.plannedAs.notes || 'Planned purchase'} · {activity.date} · {activity.notes || 'Archived charge'}
                  </button>
                </li>
              ))}
            </ul>
          </details>
        )}

        {!hasCardItems ? (
          <div className="text-center py-8 space-y-3">
            <p className="text-sm text-slate-400">No transactions yet</p>
            {onSync && !cardConnected && (
              <button
                onClick={onSync}
                className="bg-alaska-teal hover:bg-teal-700 text-white px-5 py-2.5 rounded-xl text-sm font-semibold transition-colors"
              >
                Set up card sync
              </button>
            )}
          </div>
        ) : (
        <div className="space-y-2">
          {visibleMonths.map(({ key, close, items: monthItems, spend, points }) => {
            const items = [...monthItems].sort((a, b) => (b.type === 'card_projection') - (a.type === 'card_projection'))
            const overdueCount = items.filter(a => a.type === 'card_projection' && isProjectionOverdue(a, today)).length
            const isOpen = expanded === key || (expanded === null && key === visibleMonths[0].key)

            return (
              <div key={key} className="border border-slate-100 rounded-xl overflow-hidden">
                <button
                  onClick={() => setExpanded(isOpen ? '' : key)}
                  className="w-full flex items-center justify-between px-4 py-3 hover:bg-slate-50 transition-colors text-left"
                >
                  <div className="flex items-center gap-3">
                    <span className="text-sm font-semibold text-slate-800">{close ? cardMonthFormat.format(new Date(close)) : 'No date'}</span>
                    {spend > 0 && (
                      <span className="text-xs text-slate-400">
                        ${spend.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    )}
                    {overdueCount > 0 && (
                      <span className="text-xs font-medium text-amber-700 bg-amber-100 px-2 py-0.5 rounded-full">{overdueCount} overdue</span>
                    )}
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="whitespace-nowrap text-sm font-bold text-alaska-blue">{points > 0 ? '+' : ''}{points.toLocaleString()} SP</span>
                    <span className="text-slate-300 text-xs">{isOpen ? '▲' : '▼'}</span>
                  </div>
                </button>

                {isOpen && (
                  <div className="border-t border-slate-100 divide-y divide-slate-50">
                    {items.map(a => a.type === 'card_projection' ? (
                      <div
                        key={a.id}
                        onClick={() => setEditingProjection(a)}
                        className={`flex items-center gap-3 px-4 py-2.5 cursor-pointer transition-colors ${isProjectionOverdue(a, today) ? 'bg-slate-100/70 hover:bg-slate-100' : 'hover:bg-slate-50'}`}
                      >
                        <span className="text-base opacity-50">🗓️</span>
                        <div className="flex-1 min-w-0">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-xs font-medium text-slate-600 truncate">{a.notes || 'Projected spend'}</span>
                          </div>
                          <div className="text-xs text-slate-400">
                            {a.date}
                            {isProjectionOverdue(a, today) && <span className="text-amber-600"> · Overdue</span>}
                            {isProjectionAwaitingMatch(a, today) && <span className="text-amber-600"> · Awaiting match</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <div className={`text-xs font-medium border border-dashed rounded px-1.5 py-0.5 ${a.date <= today ? 'text-slate-300 border-slate-200 line-through' : 'text-slate-500 border-slate-300'}`}>
                            -${(a.amount || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div
                        key={a.id}
                        onClick={() => setEditingActivity(a)}
                        className="flex items-center gap-3 px-4 py-2.5 cursor-pointer hover:bg-slate-50"
                      >
                        <span className="text-base">{a.type === 'anniversary_bonus' ? '🎉' : '💳'}</span>
                        <div className="flex-1 min-w-0">
                          <div className="text-xs font-medium text-slate-700 truncate">
                            {a.type === 'anniversary_bonus' ? 'Anniversary Bonus' : a.notes || 'Card Spend'}
                          </div>
                          <div className="text-xs text-slate-400">
                            {a.date}
                            {isStatementBacked(a) && (
                              <span className="ml-1.5 inline-flex align-middle text-alaska-blue" role="img"
                                aria-label="Verified by bank statement" title="Verified by bank statement">
                                <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none"
                                  stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                                  <circle cx="8" cy="8" r="6.25" />
                                  <path d="m5.2 8 1.9 1.9 3.7-3.7" />
                                </svg>
                              </span>
                            )}
                            {a.excludedFromCardPoints && <span> · {a.statementDuplicate ? 'Duplicate · Excluded from SP' : 'Excluded from SP'}</span>}
                            {a.plannedAs && <span className="ml-1.5 text-green-600" title={`Matched to ${a.plannedAs.notes || 'projected spend'}`}>✓</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <div className="text-right">
                            {a.amount != null && a.amount !== 0 && (
                              <div className={`text-xs font-medium px-1.5 py-0.5 rounded ${a.amount < 0 ? 'text-green-700 bg-green-50' : 'text-red-400 bg-red-50'}`}>
                                {a.amount < 0 ? '+' : '-'}${Math.abs(a.amount).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </div>
                            )}
                            {a.type === 'anniversary_bonus' && (
                              <div className="text-xs font-bold text-alaska-blue">+{(a.statusPoints || 0).toLocaleString()} SP</div>
                            )}
                          </div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )
          })}
        </div>
        )}
      </div>

      {editingProjection && (
        <ProjectionModal
          projection={editingProjection}
          transactions={cardCharges.filter(a => !a.plannedAs && !pendingIds.has(a.id))}
          onSave={async data => { await onUpdate(editingProjection.id, data); setEditingProjection(null) }}
          onDelete={() => { deleteItem(editingProjection); setEditingProjection(null) }}
          onMatch={async tx => {
            const p = editingProjection
            if (tx.statementPeriodId) await onStatementProjection(tx.id, p)
            else {
              await onUpdate(tx.id, { plannedAs: projectionSnapshot(p) })
              await onDelete(p.id)
            }
            setEditingProjection(null)
          }}
          onClose={() => setEditingProjection(null)}
        />
      )}

      {editingActivity && (
        <EditDateModal
          activity={editingActivity}
          onSave={handleSaveDate}
          onDelete={() => { deleteItem(editingActivity); setEditingActivity(null) }}
          onUnmatch={async () => {
            if (editingActivity.archivedProjection) await onUnlinkArchived(editingActivity)
            else if (editingActivity.statementPeriodId) await onStatementProjection(editingActivity.id)
            else {
              // Put the planned purchase back exactly as it was, then clear the link.
              const { plannedAs } = editingActivity
              await onAdd(plannedAs)
              await onUpdate(editingActivity.id, { plannedAs: null })
            }
            setEditingActivity(null)
          }}
          onClose={() => setEditingActivity(null)}
        />
      )}
    </>
  )
}

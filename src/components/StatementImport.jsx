import { useMemo, useState } from 'react'
import ReconciliationUpload from './ReconciliationUpload'
import { getCardMonths } from '../utils/calculations'
import { readBankOfAmericaStatement } from '../utils/bankOfAmericaStatement'
import { activeStatementLedger, planStatementImport, statementPeriodType, statementReviewKey } from '../utils/statementCoverage'

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

function netSpend(rows) {
  return rows.reduce((sum, row) => sum + (row.excludedFromCardPoints || row.statementDuplicate ? 0 : Math.round(row.amount * 100)), 0) / 100
}

export default function StatementImport({ records, year, backup, onSave, onUndo, onLegacyReview }) {
  const [files, setFiles] = useState([])
  const [selected, setSelected] = useState(new Set())
  const [kept, setKept] = useState(null)
  const [reading, setReading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [undoing, setUndoing] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const saved = records.filter(record => record.type === statementPeriodType)
  const { plan, conflict } = useMemo(() => {
    try {
      return { plan: files.length ? planStatementImport(records, files, selected) : null }
    } catch (error) {
      return { conflict: error.message }
    }
  }, [records, files, selected])
  const unknown = plan?.unknown || []
  const remaining = unknown.filter(entry => !selected.has(entry.id))
  const selectedCount = unknown.length - remaining.length
  const remainingKey = JSON.stringify(remaining.map(({ id }) => id).sort())
  const cardReviewComplete = remaining.length === 0 || kept === remainingKey
  const statementRows = plan?.periods.flatMap(({ rows }) => rows) || []
  const points = ledger => getCardMonths(activeStatementLedger(ledger), year).reduce((sum, month) => sum + month.spendPoints, 0)
  const showImpact = plan?.periods.length > 0 && cardReviewComplete
  const currentPoints = showImpact ? points(records) : 0
  const savedPoints = showImpact ? points([...records, ...plan.periods]) : 0
  const pointsDelta = savedPoints - currentPoints

  async function upload(event) {
    const input = Array.from(event.target.files)
    event.target.value = ''
    if (!input.length) return
    setFiles([])
    setSelected(new Set())
    setKept(null)
    setError('')
    setNotice('')
    setReading(true)
    try {
      const [{ getDocument, GlobalWorkerOptions }, { default: workerUrl }] = await Promise.all([
        import('pdfjs-dist/legacy/build/pdf.mjs'),
        import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
      ])
      GlobalWorkerOptions.workerSrc = workerUrl
      const verified = []
      for (const file of input) {
        try {
          if (!/\.pdf$/i.test(file.name)) throw new Error('Choose a Bank of America PDF.')
          const statement = await readBankOfAmericaStatement(new Uint8Array(await file.arrayBuffer()), getDocument)
          if (verified[0] && verified[0].accountKey !== statement.accountKey) {
            throw new Error('Upload statements for one card at a time.')
          }
          const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(statement.rows)))
          const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
          verified.push({ ...statement, fingerprint })
        } catch (error) {
          throw new Error(`${file.name}: ${error.message}`)
        }
      }
      setFiles(verified.sort((a, b) => a.start.localeCompare(b.start)))
    } catch (error) {
      setError(error.message)
    } finally {
      setReading(false)
    }
  }

  async function apply(undo = false) {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      if (undo) await onUndo(backup.id)
      else await onSave(files, [...selected], statementReviewKey(plan))
      setFiles([])
      setUndoing(false)
      setNotice(undo ? 'Undid the last statement import.' : 'Statements saved. Covered estimates were archived.')
    } catch (error) {
      setError(error.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-4 text-sm">
      <div className={files.length ? 'flex justify-end' : undefined}>
        <ReconciliationUpload label={files.length ? 'Change statements' : 'Choose statements'}
          description="Bank of America PDFs for one card" busyLabel="Verifying statements…"
          reading={reading} disabled={saving} compact={files.length > 0} accept=".pdf,application/pdf" multiple onChange={upload} />
      </div>
      {(error || conflict) && <p role="alert" className="text-red-700">{error || conflict}</p>}
      {notice && <p role="status" className="text-emerald-700">{notice}</p>}
      {plan && plan.periods.length === 0 && <p role="status" className="text-slate-600">These statements are already saved.</p>}
      {plan?.periods.length > 0 && (
        <section className="space-y-3 rounded-xl border border-slate-200 p-3" aria-label="Statement import preview">
          <h3 className="font-semibold text-slate-800">Card ending in {plan.periods[0].accountLast4}</h3>
          <details className="text-xs text-slate-600">
            <summary className="cursor-pointer">{plan.periods.length} verified {plan.periods.length === 1 ? 'statement' : 'statements'} · {plan.periods[0].start} to {plan.periods.at(-1).end}</summary>
            <ul className="mt-1 space-y-1">
              {plan.periods.map(period => <li key={period.id}>{period.start} to {period.end}</li>)}
            </ul>
          </details>
          <p className="text-xs text-slate-600">
            Saving uses the statements for the dates they cover. The bank imports they replace stop counting and can be restored with Undo.
          </p>
          <dl className="space-y-1 text-xs text-slate-700">
            <div className="flex justify-between gap-2"><dt>Import {statementRows.length} statement transactions</dt><dd>{currency.format(netSpend(statementRows))} eligible spend</dd></div>
            <div className="flex justify-between gap-2"><dt>Archive {plan.archived.length} ledger entries{!cardReviewComplete && ' identified so far'}</dt><dd>{currency.format(netSpend(plan.archived))} eligible spend</dd></div>
          </dl>
          {plan.manual.length > 0 && <p className="text-xs text-slate-600">The covered dates include {plan.manual.length} manually entered {plan.manual.length === 1 ? 'charge' : 'charges'} that will still count.</p>}
          {unknown.length > 0 && (
            <section className="space-y-2 border-t border-slate-200 pt-3" aria-label="Unassigned bank imports">
              <p className="font-medium text-slate-800">Confirm the card for {unknown.length} older {unknown.length === 1 ? 'entry' : 'entries'}</p>
              <p className="text-xs text-slate-600">The saved card details are incomplete. Select the entries from this card to archive them on Save.</p>
              <label className="flex items-start gap-2 font-medium text-slate-800">
                <input type="checkbox" className="mt-0.5 h-4 w-4 shrink-0" disabled={saving} checked={remaining.length === 0}
                  ref={input => { if (input) input.indeterminate = selectedCount > 0 && remaining.length > 0 }}
                  onChange={event => {
                    setSelected(new Set(event.target.checked ? unknown.map(({ id }) => id) : []))
                    setKept(null)
                  }} />
                <span>{unknown.length === 1 ? 'This entry belongs' : `All ${unknown.length} belong`} to card {plan.periods[0].accountLast4}</span>
              </label>
              <details className="text-xs text-slate-600">
                <summary className="cursor-pointer py-1">Review individual entries · {selectedCount} of {unknown.length} selected</summary>
                <ul className="mt-2 max-h-52 divide-y divide-slate-100 overflow-auto">
                  {unknown.map(entry => (
                    <li key={entry.id} className="py-1.5">
                      <label className="flex items-start gap-2">
                        <input type="checkbox" disabled={saving} checked={selected.has(entry.id)} onChange={event => {
                          const checked = event.target.checked
                          setKept(null)
                          setSelected(current => {
                            const next = new Set(current)
                            if (checked) next.add(entry.id)
                            else next.delete(entry.id)
                            return next
                          })
                        }} />
                        <span>{entry.postedDate || entry.date} · {entry.notes || 'Bank transaction'} · {currency.format(entry.amount)}</span>
                      </label>
                    </li>
                  ))}
                </ul>
              </details>
              <label className={`flex items-start gap-2 text-xs ${remaining.length ? 'text-slate-700' : 'text-slate-400'}`}>
                <input type="checkbox" className="mt-0.5" disabled={saving || remaining.length === 0}
                  checked={remaining.length > 0 && kept === remainingKey}
                  onChange={event => setKept(event.target.checked ? remainingKey : null)} />
                <span>Keep any unselected entries as separate charges</span>
              </label>
            </section>
          )}
          {showImpact ? (
            <div role="status" className="space-y-1 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700 tabular-nums">
              <p className="font-medium">Estimated {year} card spend points</p>
              <p>{currentPoints.toLocaleString()} SP now · {savedPoints.toLocaleString()} SP after saving · {pointsDelta > 0 ? '+' : ''}{pointsDelta.toLocaleString()} SP change</p>
            </div>
          ) : <p className="text-xs text-slate-600">Finish reviewing the older entries to see the points change.</p>}
          <div className="flex justify-end">
            <button type="button" disabled={saving || undoing || backup === undefined || !cardReviewComplete}
              onClick={() => apply()} className="rounded-xl bg-alaska-blue px-4 py-2 font-semibold text-white disabled:opacity-40">
              {saving ? 'Saving…' : `Save ${plan.periods.length} ${plan.periods.length === 1 ? 'statement' : 'statements'}`}
            </button>
          </div>
        </section>
      )}
      {saved.length > 0 && (
        <details className="border-t border-slate-200 pt-3 text-xs text-slate-600">
          <summary className="cursor-pointer">Saved statements · {saved.length}</summary>
          <ul className="mt-2 space-y-1">
            {saved.map(period => <li key={period.id}>Card ending in {period.accountLast4} · {period.start} to {period.end}</li>)}
          </ul>
        </details>
      )}
      {backup && (undoing ? (
        <div className="space-y-2 text-xs text-slate-600">
          <p>Restore the ledger estimates for the last imported statements?</p>
          <button type="button" disabled={saving} onClick={() => apply(true)} className="mr-3 font-semibold text-alaska-blue">Confirm undo</button>
          <button type="button" disabled={saving} onClick={() => setUndoing(false)}>Cancel</button>
        </div>
      ) : <button type="button" disabled={saving || reading} onClick={() => setUndoing(true)} className="block text-xs text-alaska-blue hover:underline">Undo last statement import</button>)}
      {!saved.length && !files.length && onLegacyReview && (
        <button type="button" disabled={reading || saving} onClick={onLegacyReview} className="block text-xs text-alaska-blue hover:underline">Use a prepared CSV or restore a previous review</button>
      )}
    </div>
  )
}

import { useEffect, useMemo, useState } from 'react'
import FixData from './FixData'
import ImportInstructions from './ImportInstructions'
import FileUpload from './FileUpload'
import { getCardMonths } from '../utils/calculations'
import { readBankOfAmericaStatement } from '../utils/bankOfAmericaStatement'
import { activeStatementLedger, groupSavedStatements, planStatementImport, statementPeriodType, statementReviewKey } from '../utils/statementCoverage'

const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })
const statementDates = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' })

function netSpend(rows) {
  return rows.reduce((sum, row) => sum + (row.excludedFromCardPoints || row.statementDuplicate ? 0 : Math.round(row.amount * 100)), 0) / 100
}

export default function StatementImport({ records, year, onSave, onRemove, onLegacyReview, fixing, onFixData,
  onBackToImport, cardAssignmentBackup, onAssignCards, onUndoCardAssignment }) {
  const [files, setFiles] = useState([])
  const [verification, setVerification] = useState(null)
  const reading = verification !== null
  const compactUpload = files.length > 0 || verification?.replacing
  const [saving, setSaving] = useState(false)
  const [removal, setRemoval] = useState(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const saved = records.filter(record => record.type === statementPeriodType)
  const cards = groupSavedStatements(saved)
  const gapCount = cards.reduce((count, card) => count + card.gapCount, 0)
  useEffect(() => {
    if (removal && !records.some(record => record.id === removal.id)) setRemoval(null)
  }, [records, removal])

  const { plan, conflict } = useMemo(() => {
    try {
      return { plan: files.length ? planStatementImport(records, files) : null }
    } catch (error) {
      return { conflict: error.message }
    }
  }, [records, files])
  const unknown = plan?.unknown || []
  const cardReviewComplete = unknown.length === 0
  const statementRows = plan?.periods.flatMap(({ rows }) => rows) || []
  const points = ledger => getCardMonths(activeStatementLedger(ledger), year).reduce((sum, month) => sum + month.spendPoints, 0)
  const showImpact = plan?.periods.length > 0 && cardReviewComplete
  const currentPoints = showImpact ? points(records) : 0
  const savedPoints = showImpact ? points([...records, ...plan.periods]) : 0
  const pointsDelta = savedPoints - currentPoints

  async function upload(input) {
    const replacing = files.length > 0
    setFiles([])
    setError('')
    setNotice('')
    setVerification({ current: 1, total: input.length, replacing })
    try {
      const [{ getDocument, GlobalWorkerOptions }, { default: workerUrl }] = await Promise.all([
        import('pdfjs-dist/legacy/build/pdf.mjs'),
        import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'),
      ])
      GlobalWorkerOptions.workerSrc = workerUrl
      const verified = []
      for (const file of input) {
        setVerification({ current: verified.length + 1, total: input.length, replacing })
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
      setVerification(null)
    }
  }

  async function save() {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await onSave(files, statementReviewKey(plan))
      setFiles([])
      setNotice('Statements saved. Covered estimates were archived.')
    } catch (error) {
      setError(error.message)
    } finally {
      setSaving(false)
    }
  }

  async function remove() {
    setSaving(true)
    setError('')
    setNotice('')
    try {
      await onRemove(removal)
      setRemoval(null)
      setNotice('Statement removed.')
    } catch (error) {
      setError(error.message)
    } finally {
      setSaving(false)
    }
  }

  if (fixing) {
    const statement = files[0]
    return <FixData records={records} entries={unknown} year={year}
      verifiedCard={statement && { last4: statement.accountLast4, accountKey: statement.accountKey }}
      backup={cardAssignmentBackup} onSave={onAssignCards} onUndo={onUndoCardAssignment} onBack={onBackToImport} />
  }

  return (
    <div className="space-y-4 text-sm" data-wide-review={plan?.periods.length > 0 || verification?.replacing ? '' : undefined}>
      {!compactUpload && (
        <ImportInstructions title="What this does">
          <p>Use the bank’s posted transactions for the dates your statements cover.</p>
          <ol className="list-decimal space-y-1 pl-4">
            <li>In Bank of America, open your card’s <strong>Statements &amp; Documents</strong>.</li>
            <li>Download the statement PDFs for one card and upload them here.</li>
            <li>Review the import before saving.</li>
          </ol>
        </ImportInstructions>
      )}
      <div className={compactUpload ? 'flex justify-end' : undefined}>
        <FileUpload label={compactUpload ? 'Change statements' : 'Choose statements'}
          dropLabel="Drop PDFs here or click to browse" description="Bank of America statement PDFs"
          busyLabel={reading && verification.total > 1 ? `Verifying statement ${verification.current} of ${verification.total}…` : 'Verifying statement…'}
          reading={reading} disabled={saving || Boolean(removal)} compact={compactUpload} accept=".pdf,application/pdf" multiple onFiles={upload} />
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
            Saving uses the statements for the dates they cover. Removing a saved statement lets the earlier bank imports count again.
          </p>
          <dl className="space-y-1 text-xs text-slate-700">
            <div className="flex justify-between gap-2"><dt>Import {statementRows.length} statement transactions</dt><dd>{currency.format(netSpend(statementRows))} eligible spend</dd></div>
            <div className="flex justify-between gap-2"><dt>Archive {plan.archived.length} ledger entries{!cardReviewComplete && ' identified so far'}</dt><dd>{currency.format(netSpend(plan.archived))} eligible spend</dd></div>
          </dl>
          {plan.manual.length > 0 && <p className="text-xs text-slate-600">The covered dates include {plan.manual.length} manually entered {plan.manual.length === 1 ? 'charge' : 'charges'} that will still count.</p>}
          {unknown.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
              <p className="text-xs text-slate-700">{unknown.length} older {unknown.length === 1 ? 'import needs' : 'imports need'} a card assignment before saving.</p>
              <button type="button" onClick={onFixData} className="text-xs font-semibold text-alaska-blue hover:underline">Fix data</button>
            </div>
          )}
          {showImpact ? (
            <div role="status" className="space-y-1 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-700 tabular-nums">
              <p className="font-medium">Estimated {year} card spend points</p>
              <p>{currentPoints.toLocaleString()} SP now · {savedPoints.toLocaleString()} SP after saving · {pointsDelta > 0 ? '+' : ''}{pointsDelta.toLocaleString()} SP change</p>
            </div>
          ) : null}
          <div className="flex justify-end">
            <button type="button" disabled={saving || Boolean(removal) || !cardReviewComplete}
              onClick={save} className="rounded-xl bg-alaska-blue px-4 py-2 font-semibold text-white disabled:opacity-40">
              {saving && !removal ? 'Saving…' : `Save ${plan.periods.length} ${plan.periods.length === 1 ? 'statement' : 'statements'}`}
            </button>
          </div>
        </section>
      )}
      {saved.length > 0 && (
        <details className="border-t border-slate-200 pt-3 text-xs text-slate-600">
          <summary className="cursor-pointer">Saved statements · {saved.length} uploaded · {gapCount === 0 ? 'No gaps' : `${gapCount} ${gapCount === 1 ? 'gap' : 'gaps'}`}</summary>
          <div className="mt-3 space-y-3">
            {cards.map(({ key, last4, entries, latestEnd }) => (
              <section key={key} className="rounded-lg border border-slate-200 px-3 py-2">
                <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1 py-1">
                  <h3 className="font-semibold text-slate-800">Card ending in {last4}</h3>
                  <p className="text-slate-500">Latest statement ends {statementDates.format(new Date(latestEnd))}</p>
                </div>
                <ul className="divide-y divide-slate-100">
                  {entries.map(({ start, end, period }) => (
                    <li key={period?.id ?? start} className="py-0.5">
                      <div className="flex min-h-7 items-center justify-between gap-2">
                        <span>{statementDates.formatRange(new Date(start), new Date(end))}</span>
                        {period ? (
                          <button type="button" disabled={saving || reading || Boolean(removal)}
                            onClick={() => { setRemoval(period); setError(''); setNotice('') }}
                            aria-label={`Remove statement for card ${last4}, ${start} to ${end}`}
                            title="Remove statement"
                            className="grid h-7 w-7 shrink-0 place-items-center rounded-md text-lg text-slate-500 hover:bg-slate-50 hover:text-red-600 disabled:opacity-40">
                            <span aria-hidden="true">×</span>
                          </button>
                        ) : <span className="shrink-0 font-medium text-amber-800">Missing coverage</span>}
                      </div>
                      {period && removal?.id === period.id && (
                        <div className="mb-2 space-y-2 rounded-lg bg-slate-50 p-2">
                          <p>Remove this statement? Earlier bank transactions for these dates will count again if available.</p>
                          <div className="flex flex-wrap items-center gap-3">
                            <button type="button" disabled={saving} onClick={() => setRemoval(null)}
                              className="font-medium text-slate-600 hover:underline disabled:opacity-40">Cancel</button>
                            <button type="button" disabled={saving} onClick={remove}
                              className="font-semibold text-red-700 hover:underline disabled:opacity-40">
                              {saving ? 'Removing…' : 'Remove statement'}
                            </button>
                          </div>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </details>
      )}
      {!saved.length && !files.length && onLegacyReview && (
        <button type="button" disabled={reading || saving} onClick={onLegacyReview} className="block text-xs text-alaska-blue hover:underline">Use a prepared CSV or restore a previous review</button>
      )}
    </div>
  )
}

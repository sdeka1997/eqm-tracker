import { useState } from 'react'

export default function FlightPointsBreakdown({ flightId, date, basePoints, drafts, onChange, originals, verifiedIds }) {
  const [editing, setEditing] = useState(null)
  const update = (index, data) => onChange(drafts.map((draft, i) => i === index ? { ...draft, ...data } : draft))
  const inputClass = 'w-full min-w-0 rounded-lg border border-slate-200 bg-transparent px-2 py-1.5 text-sm text-slate-800'
  const check = <span className="ml-1 text-alaska-blue" title="Verified by Alaska activity">✓</span>
  return (
    <section aria-label="Flight status points breakdown" className="space-y-3 border-y border-slate-100 py-3">
      <div className="flex justify-between text-sm text-slate-700">
        <span>Base SP{verifiedIds?.has(flightId) && check}</span>
        <span className="font-semibold tabular-nums">{basePoints.toLocaleString()}</span>
      </div>
      {drafts.map((item, index) => {
        const verified = verifiedIds?.has(item.id) && originals.some(original => original.id === item.id
          && original.date === item.date && original.description === item.description && original.statusPoints === Number(item.statusPoints))
        const label = /GLOBAL LOCALS/i.test(item.description) ? 'Global Locals' : item.description
        return <div key={item.id || `new-${index}`} className="space-y-2">
          <button type="button" aria-label={`Edit bonus ${index + 1}`} aria-expanded={editing === index}
            onClick={() => setEditing(editing === index ? null : index)}
            className="flex w-full items-start justify-between gap-4 text-left text-sm text-slate-700 hover:text-alaska-blue">
            <span className="min-w-0"><span>Bonus SP{verified && check}</span>
              {label && <span className="mt-0.5 block truncate text-xs text-slate-500" title={item.description}>{label}</span>}
            </span>
            <span className="shrink-0 font-semibold tabular-nums">{(Number(item.statusPoints) || 0).toLocaleString()} <span className="ml-1 text-xs font-normal text-alaska-blue">Edit</span></span>
          </button>
          {editing === index && <div className="space-y-2 rounded-lg bg-slate-50 p-3">
            <label className="block text-xs text-slate-500">Description
              <input aria-label={`Bonus ${index + 1} description`} placeholder="e.g. Global Locals" className={`${inputClass} mt-1`}
                value={item.description} onChange={e => update(index, { description: e.target.value })} />
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-xs text-slate-500">Bonus SP
                <input aria-label={`Bonus ${index + 1} SP`} type="number" min="1" step="1" className={`${inputClass} mt-1`}
                  value={item.statusPoints} onChange={e => update(index, { statusPoints: e.target.value })} />
              </label>
              <label className="block text-xs text-slate-500">Credit date
                <input aria-label={`Bonus ${index + 1} credit date`} type="date" className={`${inputClass} mt-1`}
                  value={item.date} onChange={e => update(index, { date: e.target.value })} />
              </label>
            </div>
            <div className="flex items-center justify-between text-xs">
              <button type="button" className="text-slate-500 hover:text-red-600"
                title={item.id ? 'Move this credit to Miscellaneous without changing your total' : undefined}
                onClick={() => { onChange(drafts.filter((_, i) => i !== index)); setEditing(null) }}>{item.id ? 'Unlink' : 'Remove'}</button>
              <button type="button" className="font-medium text-alaska-blue" onClick={() => setEditing(null)}>Done</button>
            </div>
          </div>}
        </div>
      })}
      <button type="button" className="text-xs font-medium text-alaska-blue hover:underline"
        onClick={() => { setEditing(drafts.length); onChange([...drafts, { description: '', statusPoints: '', date, linkedFlightId: flightId }]) }}>+ Add bonus</button>
    </section>
  )
}

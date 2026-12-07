import Spinner from './Spinner'

export function SyncProgress({ label, current, total = 0 }) {
  return (
    <div role="status" className="space-y-3 py-8 text-center">
      <Spinner color="teal" className="mx-auto" />
      <p className="text-sm font-medium text-slate-700">{label}</p>
      {total > 0 && (
        <div className="mx-auto max-w-xs">
          <div className="h-1.5 w-full rounded-full bg-slate-100">
            <div className="h-1.5 rounded-full bg-alaska-teal transition-all duration-200"
              style={{ width: `${Math.round((current / total) * 100)}%` }} />
          </div>
          <p className="mt-1 text-xs text-slate-400">{current} / {total}</p>
        </div>
      )}
    </div>
  )
}

export function SyncResult({ title, summary, onDone, children }) {
  return (
    <div className="space-y-4">
      <div role="status" className="space-y-2 py-4 text-center">
        <div aria-hidden="true" className="mb-3 text-4xl">📋</div>
        <p className="font-semibold text-slate-800">{title}</p>
        {summary}
      </div>
      {children}
      <button type="button" onClick={onDone} className="w-full rounded-xl bg-alaska-teal px-6 py-2 text-sm font-medium text-white">Done</button>
    </div>
  )
}

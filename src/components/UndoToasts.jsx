export default function UndoToasts({ queue, onUndo, error }) {
  return (
    <>
      {error && <p role="alert" className="mb-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {queue.map(entry => (
        <div key={entry.id} className="mb-2 flex items-center justify-between rounded-xl bg-slate-800 px-4 py-3 text-sm text-white">
          <span role="status" className="text-slate-300">
            {entry.status === 'saving' ? 'Deleting' : 'Removed'} <span className="font-medium text-white">{entry.label}</span>
          </span>
          {entry.status === 'queued' && (
            <button type="button" onClick={() => onUndo(entry.id)} className="ml-4 shrink-0 font-semibold text-alaska-teal">Undo</button>
          )}
        </div>
      ))}
    </>
  )
}

export default function SyncActions({ onCancel, onSync, disabled, label }) {
  return (
    <div className="flex gap-2">
      <button type="button" onClick={onCancel}
        className="flex-1 rounded-xl border border-slate-200 py-2.5 text-sm font-medium text-slate-600 hover:bg-slate-50">
        Cancel
      </button>
      <button type="button" onClick={onSync} disabled={disabled}
        className="flex-1 rounded-xl bg-alaska-teal py-2.5 text-sm font-semibold text-white transition-colors hover:bg-teal-700 disabled:opacity-40">
        {label}
      </button>
    </div>
  )
}

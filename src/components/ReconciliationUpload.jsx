export default function ReconciliationUpload({ label, description, busyLabel, reading, disabled, compact, ...inputProps }) {
  return (
    <label className={compact ? 'inline-flex shrink-0' : 'block rounded-xl border border-slate-200 bg-slate-50 p-4 text-center sm:p-6'}>
      <input type="file" className="peer sr-only" aria-label={label} disabled={disabled || reading} {...inputProps} />
      {reading ? (
        <span role="status" className="inline-flex items-center gap-2 rounded-lg bg-slate-100 px-4 py-2 text-sm font-medium text-slate-600">
          <span aria-hidden="true" className="h-4 w-4 shrink-0 rounded-full border-2 border-slate-400 border-t-transparent motion-safe:animate-spin" />
          {busyLabel}
        </span>
      ) : (
        <span className={`inline-flex cursor-pointer rounded-lg text-sm font-semibold peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-disabled:cursor-default peer-disabled:opacity-60 ${compact ? 'px-2 py-1 text-alaska-blue hover:underline' : 'bg-alaska-blue px-4 py-2 text-white'}`}>
          {label}
        </span>
      )}
      {!compact && <span className="mt-2 block text-sm text-slate-600">{description}</span>}
    </label>
  )
}

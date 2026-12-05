export default function ReconciliationUpload({ label, description, busyLabel, reading, disabled, ...inputProps }) {
  return (
    <label className="block rounded-xl border border-slate-200 bg-slate-50 p-4 text-center sm:p-6">
      <input type="file" className="peer sr-only" aria-label={label} disabled={disabled || reading} {...inputProps} />
      <span className="inline-flex cursor-pointer rounded-lg bg-alaska-blue px-4 py-2 text-sm font-semibold text-white peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-disabled:cursor-default peer-disabled:opacity-60">
        {reading ? busyLabel : label}
      </span>
      <span className="mt-2 block text-sm text-slate-600">{description}</span>
      {reading && <span role="status" className="sr-only">{busyLabel}</span>}
    </label>
  )
}

export default function FileUpload({ label, dropLabel, description, busyLabel, reading, disabled, compact, accept, multiple, onFiles }) {
  const unavailable = disabled || reading

  function selectFiles(files) {
    if (unavailable || !files.length) return
    onFiles(multiple ? Array.from(files) : [files[0]])
  }

  return (
    <label className={compact ? 'inline-flex shrink-0' : `block rounded-xl border-2 border-dashed border-slate-200 p-8 text-center transition-colors ${unavailable ? '' : 'cursor-pointer hover:border-alaska-blue hover:bg-alaska-blue/5'}`}
      onDragOver={event => event.preventDefault()}
      onDrop={event => { event.preventDefault(); selectFiles(event.dataTransfer.files) }}>
      <input type="file" className="peer sr-only" aria-label={label} accept={accept} multiple={multiple} disabled={unavailable}
        onChange={event => {
          const input = event.currentTarget
          selectFiles(input.files)
          input.value = ''
        }} />
      {reading ? (
        <span role="status" className="inline-flex items-center gap-2 rounded-lg bg-slate-100 px-4 py-2 text-sm font-medium text-slate-600">
          <span aria-hidden="true" className="h-4 w-4 shrink-0 rounded-full border-2 border-slate-400 border-t-transparent motion-safe:animate-spin" />
          {busyLabel}
        </span>
      ) : (
        <span className={`rounded text-sm font-medium peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-disabled:opacity-60 ${compact ? 'inline-flex px-2 py-1 text-alaska-blue hover:underline' : 'block text-slate-600'}`}>
          {compact ? label : dropLabel || (multiple ? 'Drop files here or click to browse' : 'Drop a file here or click to browse')}
        </span>
      )}
      {!compact && !reading && description && <span className="mt-1 block text-xs text-slate-400">{description}</span>}
    </label>
  )
}

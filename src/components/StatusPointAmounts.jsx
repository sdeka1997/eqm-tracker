function signed(points) {
  return `${points > 0 ? '+' : ''}${points.toLocaleString()}`
}

export default function StatusPointAmounts({ earned, live = 0, planned = 0, className = 'text-slate-600' }) {
  return (
    <span className="flex flex-wrap items-baseline justify-end gap-x-1 text-right tabular-nums">
      <span className={`whitespace-nowrap ${className}`}>{signed(earned)} SP</span>
      {live !== 0 && <span className="whitespace-nowrap text-xs font-medium text-slate-600">· {signed(live)} live</span>}
      {planned !== 0 && <span className="whitespace-nowrap text-xs text-slate-400">· {signed(planned)} planned</span>}
    </span>
  )
}

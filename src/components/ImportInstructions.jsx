export default function ImportInstructions({ title, children }) {
  return (
    <div className="space-y-1.5 rounded-xl bg-slate-50 p-4 text-sm text-slate-600">
      <p className="font-semibold text-slate-800">{title}</p>
      {children}
    </div>
  )
}

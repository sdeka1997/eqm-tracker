import { useState } from 'react'

const modes = ['system', 'light', 'dark']
const labels = { system: 'System', light: 'Light', dark: 'Dark' }

export default function AppearanceToggle() {
  const [mode, setMode] = useState(() => document.documentElement.dataset.appearance || 'system')
  const next = modes[(modes.indexOf(mode) + 1) % modes.length]
  const label = `Appearance: ${labels[mode]}. Switch to ${labels[next]}.`

  function cycle() {
    document.documentElement.dataset.appearance = next
    setMode(next)
    try {
      if (next === 'system') localStorage.removeItem('atmosColorMode')
      else localStorage.setItem('atmosColorMode', next)
    } catch {
      // The preference still applies for this page when browser storage is unavailable.
    }
  }

  return (
    <button type="button" onClick={cycle} aria-label={label} title={label}
      className="grid h-8 w-8 shrink-0 place-items-center rounded-lg border border-white/20 text-white hover:bg-white/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
      <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
        strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        {mode === 'system' && <><rect x="3" y="4" width="18" height="13" rx="2" /><path d="M8 21h8m-4-4v4" /></>}
        {mode === 'light' && <><circle cx="12" cy="12" r="4" /><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5" /></>}
        {mode === 'dark' && <path d="M20.9 13.4a9 9 0 0 1-10.3-10.3A9 9 0 1 0 20.9 13.4Z" />}
      </svg>
    </button>
  )
}

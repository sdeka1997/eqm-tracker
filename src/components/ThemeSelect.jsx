import { useEffect, useState } from 'react'

const themeKey = 'atmos_theme'

function readTheme() {
  try {
    const saved = localStorage.getItem(themeKey)
    if (saved === 'light' || saved === 'dark') return saved
  } catch {
    // The theme still works for this page when browser storage is unavailable.
  }
  return 'system'
}

export default function ThemeSelect() {
  const [theme, setTheme] = useState(readTheme)

  useEffect(() => {
    const system = window.matchMedia('(prefers-color-scheme: dark)')
    function applyTheme() {
      document.documentElement.dataset.theme = theme === 'system'
        ? (system.matches ? 'dark' : 'light')
        : theme
    }
    applyTheme()
    if (theme === 'system') {
      system.addEventListener('change', applyTheme)
      return () => system.removeEventListener('change', applyTheme)
    }
  }, [theme])

  function changeTheme(event) {
    const choice = event.target.value
    setTheme(choice)
    try {
      if (choice === 'system') localStorage.removeItem(themeKey)
      else localStorage.setItem(themeKey, choice)
    } catch {
      // The state above applies the choice without persisting it.
    }
  }

  return (
    <select aria-label="Appearance" value={theme} onChange={changeTheme}
      className="theme-select max-w-full rounded-lg border px-1.5 py-1 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
      <option value="system">System</option>
      <option value="light">Light</option>
      <option value="dark">Dark</option>
    </select>
  )
}

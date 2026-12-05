import { useState, useEffect } from 'react'
import { onAuthStateChanged, signInWithPopup, signOut, GoogleAuthProvider } from 'firebase/auth'
import { auth, googleProvider } from './firebase'
import Dashboard from './components/Dashboard'
import Spinner from './components/Spinner'
import ThemeSelect from './components/ThemeSelect'
import { DEMO_USER, resetDemo } from './demo/demoStore'

const DEMO_KEY = 'atmos_demo'

// Demo mode can be entered from the sign-in page or with a ?demo link.
function initialDemo() {
  if (new URLSearchParams(window.location.search).has('demo')) return true
  try { return sessionStorage.getItem(DEMO_KEY) === '1' } catch { return false }
}

export default function App() {
  const [user, setUser] = useState(undefined)
  const [calendarToken, setCalendarToken] = useState(() => sessionStorage.getItem('cal_token') || null)
  const [demo, setDemo] = useState(initialDemo)

  useEffect(() => {
    return onAuthStateChanged(auth, setUser)
  }, [])

  async function handleSignIn() {
    try {
      const result = await signInWithPopup(auth, googleProvider)
      const credential = GoogleAuthProvider.credentialFromResult(result)
      if (credential?.accessToken) {
        setCalendarToken(credential.accessToken)
        sessionStorage.setItem('cal_token', credential.accessToken)
      }
    } catch (err) {
      console.error('Sign-in error', err)
    }
  }

  function enterDemo() {
    sessionStorage.setItem(DEMO_KEY, '1')
    setDemo(true)
  }

  function exitDemo() {
    sessionStorage.removeItem(DEMO_KEY)
    resetDemo()
    const url = new URL(window.location.href)
    url.searchParams.delete('demo')
    window.history.replaceState(null, '', url)
    setDemo(false)
  }

  async function handleRefreshGmailToken() {
    try {
      const result = await signInWithPopup(auth, googleProvider)
      const credential = GoogleAuthProvider.credentialFromResult(result)
      if (credential?.accessToken) {
        setCalendarToken(credential.accessToken)
        sessionStorage.setItem('cal_token', credential.accessToken)
        return credential.accessToken
      }
    } catch (err) {
      console.error('Token refresh error', err)
    }
    return null
  }

  // Demo mode wins even when signed in, so the ?demo link always shows the demo.
  // It never touches the signed-in account; Exit demo returns to it.
  if (demo) {
    return <Dashboard key="demo" user={DEMO_USER} onSignOut={exitDemo} />
  }

  if (user === undefined) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100">
        <Spinner size="xl" />
      </div>
    )
  }

  if (!user) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-alaska-navy to-alaska-blue">
        <div className="relative bg-white rounded-2xl shadow-2xl p-10 max-w-sm w-full mx-4 text-center">
          <div className="absolute right-3 top-3"><ThemeSelect /></div>
          <div className="text-5xl mb-4">✈️</div>
          <h1 className="text-2xl font-bold text-alaska-navy mb-1">Atmos Tracker</h1>
          <p className="text-slate-500 text-sm mb-8">See where your Alaska status will land, counting the trips you've already booked</p>
          <button
            onClick={handleSignIn}
            className="w-full bg-alaska-blue hover:bg-alaska-navy text-white font-semibold py-3 px-6 rounded-xl transition-colors flex items-center justify-center gap-3"
          >
            <svg className="w-5 h-5" viewBox="0 0 24 24">
              <path fill="currentColor" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
              <path fill="currentColor" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
              <path fill="currentColor" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
              <path fill="currentColor" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
            </svg>
            Sign in with Google
          </button>
          <button
            onClick={enterDemo}
            className="w-full mt-3 border border-slate-200 hover:border-alaska-blue hover:text-alaska-blue text-slate-600 font-semibold py-3 px-6 rounded-xl transition-colors"
          >
            Try the demo
          </button>
          <p className="text-xs text-slate-400 mt-3">No sign-in needed. Explore with sample data — nothing is saved.</p>
        </div>
      </div>
    )
  }

  return (
    <Dashboard
      key={user.uid}
      user={user}
      calendarToken={calendarToken}
      onSignOut={() => { signOut(auth); sessionStorage.removeItem('cal_token') }}
      onRefreshGmailToken={handleRefreshGmailToken}
    />
  )
}

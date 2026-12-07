import { initializeApp } from 'firebase/app'
import { getAuth, GoogleAuthProvider } from 'firebase/auth'
import { getFirestore } from 'firebase/firestore'
import { getFunctions, httpsCallable } from 'firebase/functions'

const firebaseConfig = {
  apiKey:            import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain:        import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId:         import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket:     import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId:             import.meta.env.VITE_FIREBASE_APP_ID,
}

const app = initializeApp(firebaseConfig)
export const auth = getAuth(app)
export const db = getFirestore(app)
export const functions = getFunctions(app)
const fetchPlaidTransactions = httpsCallable(functions, 'getPlaidTransactions')
export const getPlaidTransactions = options => fetchPlaidTransactions({
  ...options,
  requireSelectedAccounts: true,
  includeOriginalDescriptions: true,
})

export const googleProvider = new GoogleAuthProvider()
// Gmail: read confirmation emails to extract fare class
googleProvider.addScope('https://www.googleapis.com/auth/gmail.readonly')

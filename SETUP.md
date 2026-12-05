# Atmos Tracker — Setup

## Firebase Setup (one-time, ~5 min)

1. Go to [console.firebase.google.com](https://console.firebase.google.com) → New project (name it anything, e.g. `atmos-tracker`)
2. **Authentication** → Get Started → Sign-in method → Enable **Google**
3. **Firestore Database** → Create database → Start in **production mode** → pick a region (us-central1 is fine)
4. **Firestore Rules** — paste this and publish:
   ```
   rules_version = '2';
   service cloud.firestore {
     match /databases/{database}/documents {
       match /users/{uid}/{document=**} {
         allow read, write: if request.auth != null && request.auth.uid == uid;
       }
     }
   }
   ```
5. **Project Settings** (gear icon) → Your apps → Add app → Web → register it → copy the config values

## Fill in credentials

Open `.env.local` and paste your values:
```
VITE_FIREBASE_API_KEY=...
VITE_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com
VITE_FIREBASE_PROJECT_ID=your-project-id
VITE_FIREBASE_STORAGE_BUCKET=your-project.appspot.com
VITE_FIREBASE_MESSAGING_SENDER_ID=...
VITE_FIREBASE_APP_ID=...
```

## Run

```bash
npm run dev
```

Open http://localhost:5173 — sign in with Google and start tracking.

## Deploy (optional)

```bash
npm run build
# then deploy dist/ to Firebase Hosting, Vercel, Netlify, etc.
```

---

## How it works

| Feature | Details |
|---|---|
| **Flight SP** | Auto-calculates route distance from IATA codes. Distance method: 1 SP/mi (Alaska), 1.5x domestic partner premium, 2.5x intl partner premium. Saver fares: 0.3x |
| **Card spend** | Summit card: 1 SP per $2 spent |
| **Anniversary bonus** | 10,000 SP — add via Card Spend → + Add → Anniversary bonus |
| **Planned purchases** | Card Spend → + Add: a purchase you expect to make. Counts as planned until you tap it and match it to the synced charge; stops counting a week after its date if unmatched |
| **Manual flights** | Real flights come from Gmail sync or Flighty. A flight added by hand is a placeholder for a trip you haven't booked: match it to the synced flight (or tick "Replace" on the review card), or it stops counting once its date passes |
| **Earning method** | Saved in browser — switch between distance / spend / segment |
| **Tiers** | Silver 20K · Gold 40K · Platinum 80K · Titanium 135K (2026 thresholds) |

## Google sign-in on Vercel PR previews

The **Authorize Vercel previews** GitHub Action registers the branch URL from Vercel's **Preview** link in Firebase. It accepts ready previews for this Vercel project on open branches in this repo. It uses Google Cloud Workload Identity Federation, which gives it a short-lived access token.

A Google Cloud project administrator can run the one-time setup below in Cloud Shell or with an authenticated `gcloud` CLI.

```bash
project=atmos-tracker-11612
pool=github-preview-auth
provider=github
account="vercel-preview-auth@${project}.iam.gserviceaccount.com"
workflow_ref=sdeka1997/eqm-tracker/.github/workflows/authorize-vercel-previews.yml@refs/heads/main

gcloud services enable identitytoolkit.googleapis.com iam.googleapis.com iamcredentials.googleapis.com sts.googleapis.com --project="$project"
project_number=$(gcloud projects describe "$project" --format='value(projectNumber)')

gcloud iam service-accounts create vercel-preview-auth --project="$project"
gcloud iam roles create vercelPreviewAuth --project="$project" \
  --title='Vercel preview authorization' \
  --permissions=firebaseauth.configs.get,firebaseauth.configs.update
gcloud projects add-iam-policy-binding "$project" \
  --member="serviceAccount:$account" --role="projects/$project/roles/vercelPreviewAuth"

gcloud iam workload-identity-pools create "$pool" --project="$project" --location=global
gcloud iam workload-identity-pools providers create-oidc "$provider" \
  --project="$project" --location=global --workload-identity-pool="$pool" \
  --issuer-uri=https://token.actions.githubusercontent.com \
  --attribute-mapping='google.subject=assertion.sub,attribute.repository_id=assertion.repository_id' \
  --attribute-condition="assertion.repository_id == '1213154798' && assertion.ref == 'refs/heads/main' && assertion.workflow_ref == '$workflow_ref'"
gcloud iam service-accounts add-iam-policy-binding "$account" --project="$project" \
  --role=roles/iam.workloadIdentityUser \
  --member="principalSet://iam.googleapis.com/projects/$project_number/locations/global/workloadIdentityPools/$pool/attribute.repository_id/1213154798"

printf 'PREVIEW_AUTH_WORKLOAD_IDENTITY_PROVIDER=projects/%s/locations/global/workloadIdentityPools/%s/providers/%s\n' "$project_number" "$pool" "$provider"
printf 'PREVIEW_AUTH_SERVICE_ACCOUNT=%s\n' "$account"
```

Add the two printed values as repository **Variables** under **Settings → Secrets and variables → Actions**. After the workflow is on `main`, manually run **Authorize Vercel previews** once to authorize previews on existing open PRs. New ready previews are picked up when Vercel posts or updates its PR comment. Open the **Preview** link in that comment after the action succeeds.

The workflow preserves existing Firebase authorized domains. Remove stale preview hostnames in Firebase Authentication settings as needed.

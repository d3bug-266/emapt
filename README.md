# eMAPT Tracker (website)

Track your eMAPT course, Hextree Android courses and Mobile Hacking Lab labs. Sign in with Google and your progress is the same on Windows, Linux and your phone. Tick something on one device and it appears on the others within seconds.

It is a static website (no server of your own): the files in `public/` are hosted on GitHub Pages, and your data lives in your own Firebase project (Google sign-in + Firestore).

## 1. Create the Firebase project (once, about 5 minutes)

1. Go to https://console.firebase.google.com, create a project, then **Add app > Web** and copy the config object.
2. Open `web/firebase-config.js` and paste the values (apiKey, authDomain, projectId, appId, ...). They identify the project and are **not secrets**. Never put a service-account key or a token in this project, and revoke any token you shared elsewhere.
3. **Build > Authentication > Sign-in method**: enable **Google**.
4. **Build > Firestore Database**: create a database (production mode), open the **Rules** tab, paste the contents of `firestore.rules`, and publish.

## 2. Put it on GitHub Pages

1. Create a GitHub repository and push this folder to the `main` branch.
2. Repository **Settings > Pages > Source: GitHub Actions**. Every push to `main` runs `.github/workflows/pages.yml`, which tests, builds and publishes the site.
3. Your address will be `https://<your-username>.github.io/<repo-name>/`.
4. **Important:** in Firebase console > Authentication > Settings > **Authorized domains**, add `<your-username>.github.io`. Without this, Google sign-in shows "domain not authorised".

Open the address on every device, sign in with the same Google account, and on phones use "Install app" / "Add to Home Screen".

## Run it locally

Requires Node.js 20+.

```bash
npm install
npm run build
npm run serve        # http://localhost:5173
npm test
```

Until `web/firebase-config.js` has real values, the site works in browser-only mode (no sign-in, no sync).

## How syncing works

- Lectures, notes, labs, tracks and settings are saved in the browser first (so everything works offline) and then uploaded to `users/<your uid>/data/progress`.
- Every open device receives changes live.
- **No overwrites:** if two devices changed things before they could sync, the data is merged. Completed lectures from both are kept (earliest time wins), a Hextree/MHL item keeps its most advanced status, labs and custom items are combined, longer notes win. The one thing a merge cannot do is carry an un-tick across a conflict: if you un-tick on one device while another device ticked something at the same time, the ticks are kept.
- First sign-in on a device that already has local progress merges it with your account instead of replacing it. A brand-new device just downloads your account data.
- Settings, such as your daily goal, follow your account. The reminder schedule, snooze and focus session stay on each device so two devices never fight.
- Settings > Account shows sync status and has **Sync now** and **Sign out**. Use **Export progress** from time to time for a backup file.

## Reminders on the web

- New Day, random nudges, evening recap and the focus timer run **while the page is open** (a pinned tab or the installed app). A website cannot wake itself when the browser is closed.
- Each reminder plays a sound and shows an in-page card with Start session, Snooze and Mark as done. If you allow system notifications, background tabs also get one.
- Browsers only allow sound after one click or key press on the page, so the first reminder after loading may be silent. The card tells you when that happens.
- Use Settings > **Remind me on this device** to turn pop-ups off on a device (for example your work PC).
- iPhone/iPad need the site added to the Home Screen before notifications work.

## Project layout

```
web/        index.html, app.js (UI), styles.css, web.css, web-boot.js (browser adapter, storage, sync, reminders),
            src/backend.js (Firebase), sw.js (offline + notification clicks), manifest, firebase-config.js
shared/     core.js (pure logic), store-core.js (data store + merge), scheduler-core.js (reminders), service.js (operations)
data/       emapt_course_data.json, tracks.json (Hextree + Mobile Hacking Lab)
scripts/    build-web.js, serve-web.js, copy-fonts.js, make-sounds.js, make-web-icons.js
tests/      Vitest suites (core logic, scheduler, tracks, service, merge)
firestore.rules, .github/workflows/pages.yml
```

## Features

Dashboard (progress ring, per-section bars, streak, daily goal, finish estimate, continue card, 14-day chart, exam countdown, focus timer), searchable course checklist with notes and keyboard navigation, Tracks for Hextree and Mobile Hacking Lab, Labs log, light/dark theme, import/export, installable offline PWA.

## Assumptions and limits

1. Durations like "59:02" are minutes:seconds; progress is by watch time and hours/minutes are truncated.
2. A day's activity uses the local date of the completion time; the streak counts consecutive days with a completion and survives through today if you did something yesterday.
3. Hextree and MHL starting progress was read from your screenshots and applied once; the 4th "enrolled" MHL lab was not visible, so set it yourself.
4. The Firebase and GitHub parts could not be tested against real services in the build environment; the sync logic was tested against a simulated backend with several devices, including simultaneous edits.
5. Firebase config is public by design. Access is protected by `firestore.rules` (each user can only touch their own document), so keep those rules published.
6. The app icon is a generated placeholder; replace `assets/icon.png` and rebuild.

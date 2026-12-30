# SAT.ai phone app (iPhone and Android)

A small, simple version of SAT.ai for phones. One home screen, three big buttons:

- **Report a problem:** tap what's wrong, take a photo, send. Location fills itself in (or type the city).
- **Dangerous driving:** reckless, drunk or wrong-way driving, or a crash, sent to the police for that road as an anonymous tip. While the phone moves faster than about 10 mph, only **Call 911** and **Mark this spot** show (Pennsylvania's hands-free law, 75 Pa.C.S. 3316.1, counts more than one tap as using the phone). A passenger can unlock it.
- **My reports:** the reports sent from this phone and where each one stands.

It talks to the same server as the website (`server/`), using `POST /api/incidents`, `GET /api/incidents/:code` and `GET /api/places/search`. No accounts, no navigation library, no analytics: five runtime packages on top of Expo.

Signed reports (name, signature, police follow-up), Report a crime, vendor and agency screens stay on the website.

## Run it

```bash
cd mobile
npm install
echo "EXPO_PUBLIC_API_URL=http://<your computer's LAN IP>:3000" > .env   # the SAT.ai server from ../server
npx expo start          # scan the QR code with Expo Go on a phone
npm test                # checks the app's forms against the server's own rules (Node 22+)
npm run check           # builds the Android and iOS JavaScript bundles
```

Android emulator reaches your computer at `http://10.0.2.2:3000`, the iOS simulator at `http://localhost:3000`.

## Demo mode

Until `expo.extra.apiUrl` in `app.json` holds a real server address (it starts as a `REPLACE-...` placeholder), the app runs in demo mode: a pretend server on the phone (`src/demo.js`) takes the reports, keeps them on the phone, sends nothing anywhere, and moves each one a step forward about every 15 seconds. The home screen says so. Setting `expo.extra.demo` to `true` turns demo mode on with a real address too. Put the live server's address in `apiUrl` before a store build.

## Before the stores

1. **Host the server.** The GitHub Pages preview has no real server behind it, so the store app needs the SAT.ai server running at a public HTTPS address with a disk that keeps its SQLite file and uploads. Put that address in `app.json` under `expo.extra.apiUrl`. For App Review, a separate test server whose agency emails are off keeps review reports away from real offices.
2. **Pick the app's permanent ID.** `app.json` uses `com.valmar100.satai` for both the iOS bundle ID and the Android package. It can't change after the first upload.
3. **Contact email:** valmar8992@gmail.com is on the privacy page and in the store listing.

## Build from GitHub with a free Expo account (no computer needed)

1. Make a free account at expo.dev, then go to Account settings > Access tokens and create a token.
2. In this GitHub repository: Settings > Secrets and variables > Actions > New repository secret, name `EXPO_TOKEN`, paste the token.
3. Actions tab > **Phone app builds** > Run workflow. Choose **try-it** and **android** first.
4. The build runs on Expo (the free plan allows 15 Android and 15 iOS builds a month, and can queue at busy times). When it's done, the build page on expo.dev has an install link and QR code for the Android app.

A try-it iPhone build only runs in Apple's simulator. Putting it on a real iPhone, TestFlight or the App Store needs Apple's paid developer account. The app can't send reports until `expo.extra.apiUrl` in `app.json` points at a live SAT.ai server.

## Build and submit from a computer (EAS, Expo's build service)

```bash
npm install -g eas-cli
eas login                      # a free Expo account
eas build:configure
npm run build:preview          # Android .apk and iOS simulator build to try first
npm run build:store            # Android .aab and iOS .ipa for the stores
npm run submit                 # uploads both (Google: internal testing track first)
```

EAS signs the iOS build with the Apple Developer account and makes the Android upload key; iPhone builds need no Mac. Store text, screenshots and privacy answers are in `store/`.

**Status:** checked with Expo SDK 58 (React Native 0.88.2): both JavaScript bundles build (about 1.6 MB each), `expo prebuild` produces clean native projects (Android asks only for camera and location; no microphone, background location or overlay permission), the form tests pass against the server's own validation, and every screen was run in a phone-sized browser to make the screenshots. Not yet run on a physical phone or as a store build.

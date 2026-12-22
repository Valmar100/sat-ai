# SAT.ai mobile (iOS + Android)

Source for the citizen app: report with camera/video/GPS, then follow the report live to contractor payout.
It uses Expo so one codebase builds for both stores. Versions are intentionally not pinned here: let Expo pick compatible ones.

```bash
npx create-expo-app@latest sat-ai-mobile --template blank
cd sat-ai-mobile
# copy App.js and src/ from this folder over the template, and merge the "plugins", "ios" and "android" blocks of app.json
npx expo install expo-image-picker expo-location @react-native-async-storage/async-storage react-native-safe-area-context
echo "EXPO_PUBLIC_API_URL=http://<your computer's LAN IP>:3000" > .env
npx expo start
```

- Android emulator reaches your computer at `http://10.0.2.2:3000`; the iOS simulator at `http://localhost:3000`; a physical phone needs your LAN IP or a deployed HTTPS URL.
- Replace the placeholder bundle id / package name in `app.json` (`com.example.satai`).
- Build store binaries with EAS Build (`npx eas build`).

**Status:** checked with Expo SDK 58 (React Native 0.88), set up exactly as above: the Android bundle builds, and the web build was run against the SAT.ai server to send a report with the device location and follow it in the tracker. It has not yet been run on a physical phone or a store build. The image-picker API has changed across Expo SDK versions (this uses the `mediaTypes: ['images','videos']` form); if your SDK is older, use `MediaTypeOptions.All`. Pop-up messages (`Alert`) don't appear in a web browser, only on phones.

**Drivers report tab:** report reckless, drunk or wrong-way driving and crashes (`src/DriversScreen.js`). While the phone moves faster than about 10 mph the form is locked and shows only two one-tap buttons, *Call 911* and *Mark this spot* (saves the place and time on the phone to finish later); a passenger can unlock it with one tap. Not yet run on a phone.

**Not included yet:** the Report a crime form (web only for now); push notifications on status changes (Expo push + a server hook on `incident_events`), offline queueing of reports made without signal, and true streaming (the tracker polls every 4 s because React Native has no built-in `EventSource`; the server's SSE endpoint is ready for `react-native-sse`).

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

**Status:** source only. It has been syntax-checked but not run on a device or simulator. The image-picker API has changed across Expo SDK versions (this uses the `mediaTypes: ['images','videos']` form); if your SDK is older, use `MediaTypeOptions.All`.

**Not included yet:** the Report a crime form (web only for now); push notifications on status changes (Expo push + a server hook on `incident_events`), offline queueing of reports made without signal, and true streaming (the tracker polls every 4 s because React Native has no built-in `EventSource`; the server's SSE endpoint is ready for `react-native-sse`).

# SAT.ai store listing

Ready to paste into App Store Connect and Google Play Console. Limits are each store's character limits.

## Both stores

- **App name (30):** SAT.ai: Report City Problems
- **Short name on the phone:** SAT.ai
- **Category:** Utilities (Apple: Utilities, second category Navigation is optional; Google: Maps & Navigation or Tools)
- **Price:** Free, no in-app purchases, no ads
- **Contact email:** valmar8992@gmail.com (shown on both store pages)
- **Privacy policy URL:** https://valmar100.github.io/sat-ai/privacy.html once this branch is merged (the live server also serves it at /privacy.html)
- **Support URL (Apple needs one):** the SAT.ai website address, or a page with the contact email

## Apple App Store

- **Subtitle (30):** Snap it, send it, get it fixed
- **Promotional text (170):** See a pothole, a broken streetlight or a dangerous driver? Tap, snap a photo and send. SAT.ai gets it to the office that can fix it.
- **Keywords (100):** pothole,311,city,report,streetlight,graffiti,trash,dumping,road,repair,police,traffic,civic,local
- **Description:**

  See something wrong? Just Send About That.

  SAT.ai is the fastest way to report a problem in your city or town and see it get fixed.

  REPORT A PROBLEM IN THREE TAPS
  Tap what's wrong (pothole, light out, trash, graffiti, water leak, broken sign), take a photo and send. Your location fills itself in, and SAT.ai sends the report to the city or county office responsible for that spot.

  DANGEROUS DRIVING
  Report a reckless, drunk or wrong-way driver, or a crash, to the police for that road. Reports are sent as anonymous tips, and hidden location data is removed from photos. While you're driving, the app shows only two big buttons, Call 911 and Mark this spot, so you can finish the report once you've stopped.

  FOLLOW YOUR REPORT
  Every report gets a code. My reports shows where each one stands, from received to resolved.

  SIMPLE AND LIGHT
  No account, no ads, no tracking. Works in all 50 states and DC.

  SAT.ai doesn't replace 911. In an emergency, call 911.

- **Age rating answers:** no violence, no mature content, no gambling, no user-to-user chat. Users submit text and photos that go to government offices, not to other users (choose "No" for user-generated content shared with other users). Expected rating: 4+.
- **App Privacy ("nutrition label"):**
  - Data used to track you: none.
  - Data linked to you: none (there are no accounts).
  - Data not linked to you: Precise Location (App Functionality), Photos or Videos (App Functionality), Other User Content: report text (App Functionality).
- **Export compliance:** the app uses only standard HTTPS, already declared in app.json (`usesNonExemptEncryption: false`).
- **Notes for the reviewer:** "SAT.ai sends civic problem reports to local government offices. No sign-in. To test, tap Report a problem, pick Pothole, and send; the report code appears and My reports shows its progress. Reports sent during review go to a test server and reach no real office." (Only true if the review build points at a test server: see the README.)
- **Screenshots:** screenshots/iphone-6.9/ (1320 x 2868, the size Apple asks for). iPad isn't supported, so no iPad screenshots are needed.

## Google Play

- **Short description (80):** Snap a photo of a pothole, broken light or dangerous driver and send it.
- **Full description (4000):** use the Apple description above.
- **App icon:** play-icon-512.png (512 x 512)
- **Feature graphic:** play-feature-1024x500.png (1024 x 500)
- **Phone screenshots:** screenshots/android-phone/ (1080 x 1920)
- **Content rating questionnaire:** reference category "Utility, productivity, communication or other"; no violence, no sexual content, no gambling; users can't talk to each other; location is shared with government offices as part of the report.
- **Target audience:** 18 and over (keeps it out of the Families program).
- **Data safety form:**
  - Collected: Location (precise), Photos and videos, Other user-generated content (report text). Purpose: App functionality. Not optional for a report; the city search can replace location.
  - Shared: reports go to the government office or police the person chose to report to. Google treats a transfer the user starts and expects as not "sharing", so answer No for sharing.
  - Encrypted in transit: Yes. Account creation: none. Deletion requests: by email with the report code.
- **News, government or health declarations:** answer No to government app (SAT.ai is not run by a government) unless that changes.

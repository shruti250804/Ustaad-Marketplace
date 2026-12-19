# Verification report – revision 4 (3 November 2026)

This revision fixes defects found by reading and exercising the project. What was and was not verified is stated plainly.

## Checks that ran

| Check | Result |
|---|---|
| AI service pytest (`python -m pytest -q`) | 3 passed |
| Backend TypeScript compile excluding errors that only come from the missing generated Prisma client | No errors |
| Browser app (`web_builds/*/ustaad.js`) syntax check | Passed |
| Browser app end-to-end in headless Chromium against an in-memory mock of the API: wrong-password message, phone OTP, saved-address search, provider detail, booking, provider onboarding to live, accept, confirm, chat, completion OTP, transparent access-token refresh, administrator sign-in via the provider app, verification decision, complaints tab, readable registration validation error | All passed, no uncaught JavaScript errors |
| `docker-compose.yml` validity (`docker compose config`) | Passed |

## Checks that could NOT run here

- Prisma engine downloads are blocked in this environment, so the Prisma client could not be generated. The backend Jest suites, the opt-in database workflow suite, migrations and a live backend start were not run. Please run on your machine: `docker compose up --build -d`, then `cd backend && npm ci && npx prisma generate && npm run typecheck && npm test` (and `RUN_DB_TESTS=1 npm test` against an isolated seeded database).
- Docker itself, the Flutter apps and Android/iOS builds were not exercised.

## Defects fixed in this revision

Backend
- Request validation failures from `validate()` (registration, login, OTP, refresh) returned HTTP 500 "unexpected error" instead of 400; they now return 400 with the field message.
- Validation messages are now specific (for example `email: Use a real, non-disposable email address`).
- Providers could never go live from the browser app: approval required both an approved identity and an approved skill document although DigiLocker is documented as optional, and no screen existed for working hours or certificate upload. Listing now happens automatically when phone, profile with address, one active service and working hours exist; verification only adds ranking badges. Applies to profile save, service changes, availability changes, phone verification and administrator decisions.
- The completion OTP expired 48 hours after acceptance, so bookings scheduled further ahead could not be completed; it now expires 48 hours after the later of acceptance and the appointment time.
- Administrator dispute resolution to COMPLETED failed or crashed when the booking had no unused OTP; the OTP is now consumed only on the provider's OTP-verified completion.
- Address geocoding (an external call of up to 8 s) ran inside a database transaction with a 5 s default timeout, so slow lookups made booking creation fail; it now runs before the transaction and the transaction timeout is raised.
- `GET /bookings/:id` now includes the service so detail screens can show its name.
- API rate limit of 120 requests/minute per IP was easily exceeded by two polling browser apps; raised to 600.
- The opt-in database workflow test was stale (it omitted the required work address); updated.

Browser apps (customer and provider; one shared script)
- Sessions died after 15 minutes because the refresh token was never used; tokens now refresh automatically.
- Missing screens added: chat, cancel/dispute/no-show actions, notifications, working hours, services catalogue/edit/pause, listing pause, certificate upload, onboarding checklist, phone verification, saved-address removal, administrator dashboard (verifications with evidence viewer, complaints, bookings/disputes, suspend provider).
- Browser `prompt()` dialogs replaced by proper forms; provider data is no longer embedded in inline JavaScript.
- API address no longer hardcoded to 127.0.0.1.

Docker / scripts
- `start-docker-windows.bat` had a PowerShell syntax error (`};` before `catch`) that made the health check always fail.
- Compose: database URL and JWT secrets now follow `.env` overrides; AI service has a health check that the backend waits for; a seed failure no longer stops the backend; `restart: unless-stopped` added; `.env.example` added.

## Remaining boundaries

Live SMS, email, DigiLocker, FCM push, production storage and hosted HTTPS require real credentials. Payment remains outside the platform. Passing tests reduces risk; it is not a guarantee of zero defects.

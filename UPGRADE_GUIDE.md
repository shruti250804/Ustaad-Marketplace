> **V4 supersedes this historical document on provider identity, UI and language support. Start with [MARKETPLACE_V4_GUIDE.md](MARKETPLACE_V4_GUIDE.md).** The old optional DigiLocker flow is retired; every provider needs photo ID and selfie approval.

> Current checkout/workspace revision: see [MARKETPLACE_V3_GUIDE.md](MARKETPLACE_V3_GUIDE.md). This document covers the previous registration and identity upgrade.

# Ustaad Marketplace — redesigned browser edition

## Run on Windows (local development)
1. Extract the whole ZIP into a new folder. Open Docker Desktop.
2. Double-click `start-docker-windows.bat`, or run `docker compose up --build -d` in the extracted folder. The new PostgreSQL migration is applied at startup. Do not delete database volumes just to update the app.
3. Open http://127.0.0.1:8080 (customer) and http://127.0.0.1:8081 (provider). If you see the old UI, press Ctrl+F5. API docs: http://127.0.0.1:4000/api-docs.
4. To stop: `docker compose down`. If port conflicts occur because an old copy of the project is running, stop the old stack first in its folder.

## What changed
- Both Docker-served browser portals: warm cream/forest-green editorial visual system, responsive layout, custom line illustration, role-specific login, persistent navigation, cleaner forms, overview metrics and appointment lists. New booking tabs (all, active, pending and history), customer service shortcuts and identity status panel. Provider metrics include active/completed work, pending requests and recorded job amounts (not confirmed payments).
- Shared TypeScript backend: mandatory phone challenge **before** customer/provider account creation. Six-digit codes are randomly generated, bcrypt-hashed, expire in five minutes, bound to phone and role, consumed transactionally once, and limited to five guesses, 60-second resend cooldown and five sends/hour/phone. Authenticated legacy phone-verification endpoints bind the challenge to the existing account. Registration does not accept a client-provided `phoneVerifiedAt`.
- Customer identity review: masked Aadhaar or alternate photo ID + separate recent selfie + consent; JPEG/PNG, each <= 2 MB. Uploads are encrypted using AES-256-GCM. Reviewer-only evidence endpoints, statuses, decision notifications, resubmission, and a backend booking gate requiring approval. Evidence fields are cleared after decision or expiration, and hourly cleanup is scheduled. Backups can retain prior ciphertext under the operator's backup policy. Identical bytes are rejected; this is NOT face matching or a liveness check.
- Dashboard endpoint scoped to the signed-in customer/provider. Existing booking, services, schedules, search/ranking, notifications, chat, disputes and reviews retained. Python AI scoring service is unchanged.
- Flutter source registration and legacy OTP payloads updated for the new API; native Flutter apps were not rebuilt, and the new identity upload/admin views and visual redesign are browser-only. New browser strings are primarily English; existing Hindi translations remain partial.

## Test a registration
In the default local `SMS_MODE=demo`, request a code on the registration page and enter the explicitly displayed test code. **No SMS is sent.** Use only fictitious account data and synthetic identity images. The provider proceeds to onboarding; the customer sees identity review. Customers with existing accounts must also complete identity review before making new bookings. Already-created bookings remain available.

### Actual phone SMS
This project includes Twilio Messaging and an HTTPS SMS webhook adapter. The credentials and gateway are NOT included, and live SMS delivery has NOT been tested. Copy `.env.example` to `.env` and set one of these options:

```
SMS_MODE=twilio
TWILIO_ACCOUNT_SID=AC...   # use your actual account SID
TWILIO_AUTH_TOKEN=...     # keep secret; do not share or commit
TWILIO_MESSAGING_SERVICE_SID=MG...
SMS_OTP_TEMPLATE="Your Ustaad verification code is {otp}. Valid for 5 minutes."
```

Use an approved messaging service/sender and exact approved template for the destination. India SMS routing can require DLT registration and additional carrier/provider configuration; consult https://www.twilio.com/en-us/guidelines/in/sms. A gateway acceptance response does not guarantee handset delivery. Recreate the backend: `docker compose up --build -d backend`. The browser no longer receives the OTP in the API response in live modes. If the gateway rejects the request, the API returns an error rather than pretending a code was delivered.

Alternative: set `SMS_MODE=webhook`, `SMS_WEBHOOK_URL=https://your-approved-gateway.example/send` and `SMS_WEBHOOK_TOKEN=...`. The server sends a bearer-authenticated JSON POST with `{to, otp, template, expiresInSeconds}`; the gateway must actually send the code via SMS and return a 2xx on acceptance. The generic template key is `ustaad_registration_otp`. Use a secure, trusted gateway; never log OTP values.

## Customer identity review
1. After registration choose Masked Aadhaar (first eight digits hidden) or a passport/driving licence as an alternative, and upload two separate images. Consent is required. Do not upload real identity data to the default local demo.
2. Admin signs in through either portal; the seeded local demo account is `admin@ustaad.local` / `UstaadDev123!` (local testing only). Go to **Customer ID reviews**, open both photos, and compare the portraits. In a real service, the administrator must verify authenticity using the legally appropriate trusted method, including UIDAI secure QR digital-signature verification for Aadhaar. The app does not perform that verification itself. For a synthetic demo, use mock documents and treat the decision as a mock review only.
3. A reviewer can approve only after explicitly confirming both portrait comparison and document checks. Reject with a reason when they do not match or authenticity cannot be established; the customer can resubmit. Booking creation returns 403 until approval. A reviewer can still make a mistaken or dishonest attestation; visual review cannot guarantee identity. No automated facial recognition, liveness detection or UIDAI government authentication is included. No government data source is connected.
4. Image files are checked for allowed MIME signature, base64 and size; this is not full image decoding or malware scanning. Masking is user-attested, not OCR-enforced. Before using real customer data, obtain appropriate legal/UIDAI review, implement a proper document authenticity/QR and consent workflow with alternative ID, use an approved verification service if appropriate, configure HTTPS, access audits, retention/backups, abuse controls and a dedicated encryption key. UIDAI references: https://uidai.gov.in/en/aadhaar-act and https://www.uidai.gov.in/en/about-uidai/legal-framework/regulations.html.

## Deployment cautions
This Docker Compose stack is for local testing, not production. In production mode demo OTP is disabled, local seed is skipped and the backend requires a 64-character hexadecimal `IDENTITY_ENCRYPTION_KEY` for identity storage (e.g. `openssl rand -hex 32`). Replace both JWT secrets and database credentials, remove any preexisting demo accounts, enforce TLS and secure session handling, configure real email/booking completion delivery separately, review CORS, and provision administrator access securely. Existing password reset and provider DigiLocker development simulations were not converted to live integrations. Keep keys out of source control.

## Validation performed for this upgrade
- Both browser scripts passed Node syntax checking. TypeScript source and test files passed syntax transpilation using a globally installed compiler (not a full typecheck).
- Both portals passed an isolated Chromium browser smoke test using mocked API responses: login render, registration OTP request and payload, customer identity entry screen, dashboard, booking filter and mobile width. Screenshots are under `test-previews/`. These are mock-data previews, not evidence of live database/SMS operation.
- npm dependencies were unavailable in the execution environment (offline cache missing and online install failed); Docker and Flutter SDK were unavailable. Full Prisma generation, TypeScript typechecking, database migration, server integration and actual SMS delivery were not run. The database integration tests were updated for the new workflow but remain unexecuted.
- After startup on your PC, run `docker compose logs backend` and `docker compose ps` to confirm migration and startup. For backend tests in an environment with dependencies installed and a seeded test database: `cd backend`, `npm ci`, `npx prisma generate`, `npm run typecheck`, `npm test`, and `RUN_DB_TESTS=1 npm test` (PowerShell: `$env:RUN_DB_TESTS='1'; npm test`). Use a disposable test database, not production.

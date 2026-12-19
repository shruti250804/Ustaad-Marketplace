> **V4 supersedes this historical document on provider identity, UI and language support. Start with [MARKETPLACE_V4_GUIDE.md](MARKETPLACE_V4_GUIDE.md).** The old optional DigiLocker flow is retired; every provider needs photo ID and selfie approval.

# Start here — marketplace workspace and checkout

**Read [MARKETPLACE_V3_GUIDE.md](MARKETPLACE_V3_GUIDE.md) first.** The notes below are historical baseline instructions; the newest guide takes precedence.

# Start here — Ustaad verified registration upgrade

**Read [UPGRADE_GUIDE.md](UPGRADE_GUIDE.md) first.** This is the current setup and test guide. The older notes below describe the baseline project and may contain outdated registration instructions.

# Ustaad Marketplace — corrected development project

## V3 upgrade

Run these commands from this new folder:

```cmd
docker compose down
docker compose up --build -d
docker compose ps
```

Confirm all six services are up, then open Customer at http://localhost:8080 and Provider at http://localhost:8081. Press Ctrl+F5 once after upgrading to clear the previous frontend cache.

This archive contains two independent Flutter applications, the shared TypeScript API, and the Python scoring service. The booking workflow is preserved:

PENDING → ACCEPTED → CONFIRMED → PROVIDER_ON_THE_WAY → IN_PROGRESS → AWAITING_CUSTOMER_CONFIRMATION → COMPLETED → REVIEWED.

The provider accepts and the customer receives a private completion OTP. After confirmation and arrival, the provider starts work, supplies the final amount, then enters the customer's OTP to complete the booking. The customer may optionally review or raise a complaint. The existing rejection, cancellation, no-show and dispute paths remain. Payment was outside the platform in this baseline; use the new guide for the current checkout workflow.

## Browser apps (what the Docker stack serves)

The apps on ports 8080 (customer) and 8081 (provider) are the lightweight browser apps in `web_builds/*` (`ustaad.js`, no build step). They support registration/sign-in with automatic token refresh, phone verification, saved addresses, search, booking, booking chat, completion OTP, reviews, complaints, notifications, provider onboarding, services, working hours, optional verification and the administrator dashboard, in English and Hindi. The API address is derived from the page host (`http://<host>:4000`). The Flutter projects are separate; their OTP request/registration payloads have been updated but the full UI redesign and identity-upload/admin screens are in the browser portals. Native Flutter builds were not verified.

## Quick start with Docker Desktop

From the folder containing docker-compose.yml:

```bash
docker compose up --build -d
```

Migrations and demo seed data run automatically when the backend container starts. Wait for the API to finish applying migrations. API: http://localhost:4000/api/v1. API documentation: http://localhost:4000/api-docs. AI health: http://localhost:8000/health. Use `docker compose logs backend` if startup fails. The Compose configuration is explicitly for local development. Docker itself was not available in the verification environment; see TEST_REPORT.md for the exact checks that ran.

## Run both apps in a browser

Flutter 3.32.8 / Dart 3.8.1 was used for verification. Run these commands in separate terminals:

```bash
cd customer_app
flutter pub get
flutter run -d chrome --web-port=8080 --dart-define=API_BASE_URL=http://localhost:4000/api/v1
```

```bash
cd ustaad_app
flutter pub get
flutter run -d chrome --web-port=8081 --dart-define=API_BASE_URL=http://localhost:4000/api/v1
```

The included `web_builds/customer` and `web_builds/provider` folders are compiled browser builds configured for http://127.0.0.1:4000/api/v1. With the backend running, serve them in separate terminals:

```bash
python -m http.server 8080 --directory web_builds/customer
python -m http.server 8081 --directory web_builds/provider
```

Open http://127.0.0.1:8080 and http://127.0.0.1:8081. Use localhost or HTTPS for secure token storage. Keep these ports, or add your frontend origins to CORS_ORIGINS in the backend configuration.

## Android and iOS

Android emulator: `flutter run -d <device-id>` uses the default API address http://10.0.2.2:4000/api/v1. Debug Android builds allow local HTTP; release builds require HTTPS. A physical device needs your computer's reachable LAN address using `--dart-define=API_BASE_URL=http://YOUR_COMPUTER_IP:4000/api/v1`, firewall access, and suitable development network settings. iOS needs macOS, Xcode, signing, and an API address reachable from that device. Native builds and physical-device behaviour were not verified here.

## Demonstration accounts

The seed runs automatically when the Docker backend starts. All seeded passwords are `UstaadDev123!`.

| Role | Email |
|---|---|
| Customer | customer1@ustaad.local |
| Provider | provider1@ustaad.local |
| Administrator | admin@ustaad.local |

The administrator can sign in through either browser app and gets the verification, complaints and bookings dashboard (including dispute resolution). Other accounts must use their matching app. The seed also creates provider2/provider3, customer2, and a pending provider. These accounts contain invented data and must never be used as real production accounts.

## Demonstrate a complete booking

1. Sign into the customer app. Enter a normal address/locality and a service phrase such as “cleaner” or “sweeper.” Choose a nearby matching provider.
2. Request a future appointment inside the provider's working hours. Seeded providers work 09:00–18:00 Asia/Kolkata daily. The appointment picker uses the device's local timezone. Enter the complete address and problem description.
3. Sign into the matching provider account. Open My bookings and accept the request.
4. Customer: confirm the accepted booking. Both participants can now use booking chat.
5. Provider: mark “I am on the way,” then start work. The customer keeps the acceptance-generated completion OTP private.
6. Provider: submit the final amount. When satisfied that work is complete, the customer gives the OTP to the provider. The provider enters it to complete the booking. The customer may optionally review or complain.
7. Both apps refresh booking lists/status automatically. Chat refreshes every four seconds; notifications have a refresh control. These are status updates, not GPS location tracking.

For new providers (browser app), the home screen shows a checklist: verify phone, complete the professional profile (title, description, work address), add at least one service, and set working hours. The listing goes live automatically as soon as all four are done. DigiLocker and certificate verification are optional: an administrator reviews them (administrator tab in either browser app) and approved requests add badges that rank the provider higher.

Booking time conflicts use one-hour slots because the original schema has no job-duration field. Availability is evaluated in Asia/Kolkata, the original project's initial India service region. Adjust this policy deliberately if you introduce variable-duration jobs; it is not inferred from problem text.

## Development integrations and live-service boundaries

- Phone verification creates random expiring single-use challenges with attempt limits. The code is displayed in development mode; no SMS is actually sent. Production requests fail clearly until real SMS delivery is implemented.
- DigiLocker consent is explicitly a development simulation; it never claims that a real government identity was verified. Live DigiLocker credentials, consent handling and callback integration still require the actual service setup. Production simulation endpoints are disabled.
- Password recovery uses expiring, single-use hashed tokens. Development exposes the token for local testing. Production email delivery needs a real provider integration.
- In-app notifications are persisted. Device push/FCM delivery is not configured.
- Certificate and problem-photo files use private local disk storage. The Compose volume preserves them across container restarts. Evidence expires after seven days; the administrator cleanup API removes expired evidence. Schedule that cleanup in a deployed environment. Production storage, backup/retention policy, malware scanning and delivery services require deployment-specific setup.
- Sentiment analysis uses the project's deterministic explainable implementation. If the AI service is unavailable, the review is saved with neutral pending sentiment. Automatic sentiment retry is not implemented; keep the service available during the demonstration.
- Normal addresses are geocoded automatically (see V3 notes in README). Provider public search exposes approximate distance rather than exact coordinates.

These requirements depend on external accounts, credentials, deployment and device testing. The archive is a tested development implementation, not a certified production release or a promise that no defects exist.

## Run without Docker

Install PostgreSQL 16+, Redis 7, Node.js 22, Python 3.12 and Flutter. Create the database/role matching backend/.env.example; copy that example to backend/.env and set your secrets/URLs. Then:

```bash
cd backend
npm ci
npx prisma generate
npx prisma migrate deploy
npm run prisma:seed
npm run build
npm start
```

In a separate terminal:

```bash
cd ai-service
python -m venv .venv
# Activate .venv using the command for your operating system.
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --host 0.0.0.0 --port 8000
```

PostgreSQL, Redis and the AI service must be reachable at their configured URLs. Never use the local Compose secrets or demonstration accounts on a public deployment.

## Re-run verification

Backend: `npm run typecheck`, `npm run build`, `npm test`. Database scenarios are opt-in: use an isolated seeded test database and set RUN_DB_TESTS=1 when running npm test. They create test users/bookings/uploads and suspend their generated test provider; do not point them at live customer data.

Each Flutter app: `flutter analyze`, `flutter test`, and `flutter build web --no-tree-shake-icons --no-web-resources-cdn --dart-define=API_BASE_URL=http://127.0.0.1:4000/api/v1`.

AI service: `python -m pytest -q`.

## V5 changes
Read MARKETPLACE_V5_GUIDE.md before starting. Existing providers require background approval before going live.

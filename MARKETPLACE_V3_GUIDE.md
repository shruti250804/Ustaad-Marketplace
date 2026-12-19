> **V4 supersedes this historical document on provider identity, UI and language support. Start with [MARKETPLACE_V4_GUIDE.md](MARKETPLACE_V4_GUIDE.md).** The old optional DigiLocker flow is retired; every provider needs photo ID and selfie approval.

# Ustaad Marketplace — checkout and workspace upgrade

## Start (Windows / local development)

1. Extract this ZIP to a new folder. Open Docker Desktop. In a terminal in the project root, stop the old project first if it uses the same ports (`docker compose down` **from the old directory**). Do not use `down -v` if you need its database. Docker Compose normally uses the directory name for its project/volume names; a new directory starts with a new database unless you intentionally reuse the original Compose project name. Back up your database before upgrading an existing deployment.
2. Copy `.env.example` to `.env` if you wish to customize settings. With default settings, both SMS and payments run in labelled local-only demo mode.
3. Run `docker compose up --build -d` or use `start-docker-windows.bat`. Check `docker compose ps` and `docker compose logs backend` if a container fails. The new migration adds two tables without deleting existing records.
4. Open http://localhost:8080 (customer), http://localhost:8081 (provider) and http://localhost:4000/api-docs (API docs). Press Ctrl+F5 if cached assets are visible. The browser portals are the redesigned applications. The native Flutter sources remain in the project and do not implement these new UI/payment screens.
5. For local customer onboarding: request a registration code, use the explicitly displayed demo code, submit a synthetic masked ID and separate synthetic portrait for development testing, and have a local administrator review them. Never use real identity records in public demonstrations. Local admin credentials are documented in UPGRADE_GUIDE.md; change/remove seeded accounts and secrets before production.

## Features added

- Responsive desktop sidebar and mobile scrolling navigation, neutral background, white surfaces, restrained green accents, service icons and redesigned login panels.
- Customer shortlist persisted in PostgreSQL, with save/remove actions and unavailable professional state.
- Pending request rescheduling: ownership, future time, provider availability, conflict check, database advisory lock and conditional update; provider receives a notification. Accepted or confirmed appointments cannot be rescheduled through this feature; arrange cancellation and rebooking instead.
- Book again opens the original professional/service booking form if still offered. Confirmed appointments can be downloaded as an ICS calendar file (a one-hour slot, not a live calendar integration).
- Starting estimate recorded from the provider's service price at booking time. Final amount remains the provider's submitted amount and must have at most two decimal places. Displayed estimates are not invoices.
- Payments after COMPLETED or REVIEWED, when a positive final amount exists. One payment record per booking, server-derived amount in integer paise; checkout supports INR up to ₹10,00,000 in this implementation. Zero-cost jobs have no checkout. Existing bookings are not automatically marked paid, even if previously settled offline. The customer and provider should confirm legacy payment status before using checkout on older bookings.
- Role-scoped payment history, capture/refund status, browser checkout, gateway reconciliation, signed webhook, downloadable HTML receipt (print to PDF), notifications to both parties. History is limited to the most recent 100 records; demo/test entries never contribute to live collection totals. Admins can view recent payment records. Providers can also file a post-service complaint.

## Demonstrate checkout without a real charge

Keep `PAYMENT_MODE=demo` and `NODE_ENV=development`. Use a customer and a provider to complete a normal booking: accept, confirm, mark on the way, start work, submit final amount, complete using the customer's booking OTP. Open the completed booking on the customer portal. Choose **Simulate payment** and confirm. The payment record should display Paid with a demo label and a receipt that explicitly says no real funds. On the provider side open Payments; the simulated payment should appear in history but not in live collections. Repeat the order request; the same record should be returned. A different account should be denied access. Demo is not available in production.

## Razorpay test checkout

Create your own Razorpay account, enable test mode and generate test keys. Add these to the root `.env` (do not share it, commit it or put the secret into frontend code):

```dotenv
PAYMENT_MODE=razorpay
RAZORPAY_KEY_ID=rzp_test_your_key_id
RAZORPAY_KEY_SECRET=your_test_secret
RAZORPAY_WEBHOOK_SECRET=your_own_webhook_secret
```

Recreate the backend: `docker compose up --build -d backend`. Enable automatic payment capture in your Razorpay dashboard. Open a **new completed booking** without a previous demo order, click Pay securely, and use Razorpay's official test payment methods. Test and demo orders are intentionally isolated; do not switch a booking's existing payment to a different gateway mode. A configured test key does not move real money. Checkout is loaded from Razorpay and requires internet access. Available payment methods (UPI, cards, net banking, etc.) depend on merchant configuration and gateway eligibility. The application does not collect raw payment credentials.

The API creates an order through `https://api.razorpay.com/v1/orders`. The callback verifies HMAC using the stored order identifier and validates captured payment, exact amount, INR currency, order and refund range against the gateway. A successful browser callback alone never marks a payment paid. If capture is pending or the browser closes, use **Refresh payment status** on the booking. The reconciliation endpoint fetches payments for the original order. Webhook retries and repeated verification are designed to avoid duplicate records/notifications using database uniqueness and a transaction lock.

## Webhooks and refunds

For external delivery, expose your backend via an approved public HTTPS deployment or secure test tunnel. Configure Razorpay to send `payment.captured`, `order.paid`, `refund.processed` events to `https://YOUR-API-HOST/api/v1/payments/webhook`. Set the same webhook secret in the dashboard and backend. The webhook validates the exact raw request body before fetching current gateway payment state. Localhost cannot receive external webhooks directly. Enable appropriate network restrictions/rate limits and monitoring in production. If a webhook is missed, use reconciliation. Refunds must be initiated by the merchant through Razorpay's dashboard after support resolves the issue; the app reflects processed partial/full refunds on webhook/reconciliation. There is no automatic refund or second checkout after a refund, no cash settlement tracking, and no connected-account payouts/split settlement. In-flight gateway orders can still settle if a booking is later disputed; reconcile and handle through support. Payment records are not GST invoices or bank settlement records.

## Live deployment is not ready out of the box

Live payments require an activated merchant account, live keys, webhook secret, HTTPS, proper merchant/marketplace agreement and payout arrangements, production secret management, deployment security review, and verified end-to-end tests. A provider's collection history is not a payout balance. Do not accept real payments until those checks are complete. To enable real OTP SMS, configure your own Twilio credentials or SMS webhook adapter according to UPGRADE_GUIDE.md. Customer document/selfie comparison still requires authorized manual review; no automated facial recognition, liveness check or official UIDAI authentication is implemented. Production SMS, database migrations, external Razorpay checkout, webhooks, refunds, Flutter builds and full API integration have not been executed in this environment. Newly added UI wording is English; the prior Hindi support is retained where present but the new screens are not fully localized.

## Tests

See TEST_REPORT.md. For your full stack: `docker compose up --build -d`, inspect logs, then in a locally configured backend run `npm ci`, `npx prisma generate`, `npm run typecheck`, `npm test` and apply migrations on a test database. Review the existing integration suite configuration before running against any database; never test against live identity/payment data. See `backend/tests/payment-core.test.ts` for pure payment validation assertions.

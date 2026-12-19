# Ustaad Marketplace

Ustaad connects customers with local service professionals. It is a college-project prototype with dedicated customer, provider and administrator portals.

## Local demo

The repository is intended to be run locally with Docker Compose. Registration uses a generated six-digit **demo OTP displayed on screen**, and payments are simulated. No SMS is sent, no real money is transferred, and no external payment or SMS credentials are needed.

Use fictional accounts and synthetic identity documents throughout the demonstration. This build is not configured for public production hosting.

### Getting started

Install Docker Desktop with Docker Compose v2 and Git.

Clone the repository, or extract the project files into a folder containing `docker-compose.yml`. Open a terminal in that folder.

On Windows (PowerShell), if there is no local configuration file yet:

```powershell
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
docker compose up --build -d
docker compose ps
```

On macOS or Linux:

```bash
test -f .env || cp .env.example .env
docker compose up --build -d
docker compose ps
```

The initial AI build downloads pretrained OpenCV models and installs OCR dependencies. It needs an internet connection. Allow time for the containers, database migrations and seed initialization to complete.

| Portal | Local URL |
| --- | --- |
| Customer | http://localhost:8080 |
| Provider | http://localhost:8081 |
| Administrator | http://localhost:8082 |
| Backend API docs | http://localhost:4000/api-docs |
| AI API docs | http://localhost:8000/docs |

Local seeded admin: `admin@ustaad.local` / `UstaadDev123!`. These credentials are intentionally public **demo credentials**. All published service ports bind to localhost only. Never deploy the demo stack directly to a public network.

To stop the stack while retaining the local database:

```bash
docker compose down
```

### Demo workflow

1. Register a customer and provider using different fictional numbers and emails.
2. Copy the displayed registration OTP into the verification field.
3. Submit synthetic ID and selfie images. The optional AI review checks portrait similarity, OCR readability, and basic camera motion.
4. Review evidence using the admin portal. Final approval is manual. AI scores do not authenticate a government identity and basic motion is not secure liveness.
5. Complete provider onboarding and required checks, then create, accept and complete a service booking.
6. Simulate payment, view receipts, review the service and explore trust and safety features.

## Architecture

- Customer and provider browser portals: HTML, CSS and JavaScript
- Administrator: dedicated browser portal
- Backend: Node.js, Express, TypeScript and Prisma
- Data: PostgreSQL and Redis
- AI: Python, FastAPI, OpenCV (YuNet and SFace), Tesseract OCR
- Deployment for local demo: Docker Compose and Nginx
- Native Flutter projects are included from the original implementation; the latest screens are the browser portals.

## Repository hygiene

Do not commit local `.env` files, API credentials, private uploads, actual identity evidence, local database exports or real screenshots. The example environment file specifies local demo values. The supplied Compose file enforces demo SMS and payment mode and does not pass Twilio or Razorpay secrets to the backend.

Live integrations remain in source for future development. A production deployment would require a separate secure and compliant configuration, authorized identity verification, production-grade secrets, real communication and payment accounts, validated models, hosting, access controls and operational testing. GitHub stores the project source; GitHub Pages cannot run the API, AI service and databases.

## Previous revisions and limitations

- `MARKETPLACE_V5_GUIDE.md` describes the original trust-and-safety revision.
- `V6_PATCH_README.md` describes the V6 identity assistance upgrade where present.
- `OTP_PRESENTATION_SETUP.md` describes the optional real OTP integration in an earlier revision where present; it is not needed in this demo.
- Older guides may refer to previous settings. Follow this README for the local demo.
- The GitHub preparation update has been checked for Compose syntax and ignored file rules; an end-to-end Docker build and deployment still require local testing.

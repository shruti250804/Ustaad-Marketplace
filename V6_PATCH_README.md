# Ustaad V5 → V6: identity-assistance update (replacement files only)

## Install (Windows / Docker Desktop)

This is a patch, not a standalone project. Start with **Ustaad-Marketplace-V5**.
1. Make a backup of your V5 folder and database before applying the update.
2. Extract this ZIP **into the existing V5 project's root**, the same folder containing docker-compose.yml. Allow replacement of the matching files. The folders in this ZIP are relative to that root.
3. Keep your existing .env file. The update does not contain one, does not overwrite secrets, and does not change your configured payment or SMS mode.
4. Start Docker Desktop and open PowerShell/VS Code terminal in that same V5 root.

```powershell
docker compose up --build -d
docker compose ps
docker compose logs -f backend ai
```

The first AI build installs OpenCV and Tesseract and downloads ~37 MB of pretrained YuNet/SFace model data from OpenCV Zoo on GitHub. It also downloads dependencies, so an internet connection is required for the build. If the build reports a model download or pip/apt error, fix the internet access and retry; do not try to bypass model validation. Docker automatically applies the included Prisma migration. Do not use `docker compose down -v` unless you intend to delete the database. If using an old project directory, stop those old containers from their own root first. Open in a fresh browser tab or use Ctrl+F5.

- Customer: http://localhost:8080
- Provider: http://localhost:8081
- **New dedicated admin portal:** http://localhost:8082 (local host only)
- API: http://localhost:4000/api-docs
- AI: http://localhost:8000/docs (local host only)

The seeded development admin signs in with `admin@ustaad.local` / `UstaadDev123!`. Never deploy these demo credentials. The admin portal uses session storage and admits admin roles only; the existing backend authorization still controls every admin API. V5 approvals, bookings, payments and provider background-review requirements remain in effect.

## Identity review

Both customer and provider can upload a synthetic masked ID and a selfie, or optionally capture a selfie using the browser camera. Camera capture works at localhost or HTTPS with browser permission. The first camera frame is the selfie; optionally capture a second frame after moving sideways. Choose either the selfie file or camera, not both. Enable the optional AI-analysis consent checkbox before submission to run assistance. Without it the existing manual process still works.

- **Face similarity:** YuNet face detection and SFace cosine comparison. One adequate-quality face required per image. Illustrative high/uncertain/low score bands are not calibrated for Indian identity documents. Scores are not probabilities.
- **OCR:** English/Hindi Tesseract checks whether any text is readable. Full text, name, ID number and face embeddings are not returned or stored. It is not document authenticity verification.
- **Camera movement:** compares the face in two frames and checks horizontal/scale movement. This is a basic motion signal, NOT secure liveness or proof the camera was present. Printed/video/replayed faces can defeat it. Second frame is processed in memory but not persisted by the application.
- User sees AI status and pending admin decision. Admin sees summary and score in both review queues. Admin opens both images and must independently compare portraits and check document authenticity, or reject with a reason. Neither an unavailable model nor high score auto-approves a request. A low score is flagged, not an automated rejection. Existing pending requests remain manually reviewable.
- Existing encrypted image storage and expiry remain. New bounded analysis summary is removed from active review rows after decision, expiry or account deactivation. Backups and system-level retention are separate.

This is a local synthetic-data demonstration, not official Aadhaar authentication, a certified biometric/liveness system, nor a production KYC implementation. Do not use real Aadhaar or other personal ID documents. Genuine identity verification needs a separate authorized workflow, consent/privacy safeguards, validated anti-spoofing, and compliance/security evaluation. External identity and provider background verification remain manual attestation workflows in V5. Native Flutter apps are not changed by this patch.

## OTP (both portals)

Demo mode remains enabled unless you already configured live SMS. For a demonstration leave `SMS_MODE=demo`; it generates a test OTP and explicitly states no SMS was sent. To send actual messages, set the existing root .env variables with your real approved SMS service configuration, never with dummy keys:

```dotenv
SMS_MODE=twilio
TWILIO_ACCOUNT_SID=your_actual_value
TWILIO_AUTH_TOKEN=your_actual_value
TWILIO_MESSAGING_SERVICE_SID=your_actual_value
SMS_OTP_TEMPLATE="Your Ustaad verification code is {otp}. Valid for 5 minutes."
```

Alternatively use the existing HTTPS gateway adapter described in UPGRADE_GUIDE.md. Actual credentials, sender and destination support are required; do not share your secrets. Keep `PAYMENT_MODE=demo` if you do not need real money movement. Recreate backend after editing .env:

```powershell
docker compose up -d --force-recreate backend
```

The AI service token is shared internally by Compose. For local testing it defaults to a development value; you may set `IDENTITY_AI_TOKEN` in .env to a private random value. The backend intentionally disables this experimental analysis in NODE_ENV=production.

## Tests and checks

Static JavaScript syntax checks and Python syntax checks passed, and Compose YAML and patch paths were verified. This execution environment did not have working Docker, installed OpenCV models or a functioning Chromium executable. The complete Docker build, database migration, real camera and model inference, real SMS delivery and browser integration are **not verified here**. Run these checks locally after building:

```powershell
docker compose exec ai python -m pytest tests/test_identity.py -q
docker compose exec backend npm run typecheck
docker compose logs --tail=80 ai backend
```

Try a registration with the demo OTP. Submit two different synthetic sample images with optional AI consent; open the admin portal, select the correct review queue, inspect the AI summary and both images, and reject or approve the synthetic test according to its evidence. Refresh the user's status. Also try refusing camera permission and submitting without AI consent (manual fallback), and verify a non-admin account cannot enter the admin portal.

Model sources: OpenCV Zoo YuNet and SFace, downloaded during build under their respective model licenses:
- https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet
- https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface

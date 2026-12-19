# Ustaad V6 — real SMS OTP setup for the presentation

This is a small replacement-file update for the already installed V6. Extract the ZIP into the project root containing docker-compose.yml. Replace matching files. The V6 compose file is included; if you made further changes to your compose or environment config, merge the Verify variable instead. Do not replace your .env.

## First prove Twilio can send to your phone
1. Sign in to https://console.twilio.com/.
2. Open Identity > Verify > Overview, then Try out Verify (for an eligible trial). Use the verified phone number with +91. Send a test code and enter it in the Console. If SMS doesn't arrive, open Verify Logs and resolve sending permissions before modifying the app.
3. Use/create a Verify Service under Identity > Verify > Services as available on your account. On trial you may use the provided service SID shown on the Try out Verify API request. Copy the VA-prefixed service SID. Keep code length six digits.
4. Copy the Account SID (AC...) and Auth Token from your Twilio Console. Keep secrets private.

The trial allows up to 40 successful Verify operations and verified recipient restrictions. Upgrade if necessary; check prices and account approval requirements before committing to any charges. Live delivery depends on Twilio eligibility, country and carrier routing. No delivery is guaranteed by this patch. Programmatic requests on an eligible trial use the Twilio-provided OTP template.

## Edit your existing root .env
```env
SMS_MODE=twilio_verify
TWILIO_ACCOUNT_SID=AC_your_real_value
TWILIO_AUTH_TOKEN=your_real_token
TWILIO_VERIFY_SERVICE_SID=VA_your_real_value
PAYMENT_MODE=demo
```

Leave the existing unrelated variables and secrets unchanged. No Messaging Service SID or custom OTP body is needed in Verify mode.

## Run
```powershell
docker compose up --build -d backend
docker compose ps
```

Customer http://localhost:8080, provider http://localhost:8081, admin http://localhost:8082. Refresh and register with a verified, available number. No real OTP is returned to the frontend. Existing OTPs issued before installing the patch require resending. If you recently requested a code, wait 60 seconds.

Test both roles before the 22nd using different available verified phone numbers if registration requires unique numbers. Test a wrong code as well as the correct code and check the Twilio console logs. Ensure your live SMS quota or balance is adequate. If real SMS fails during the presentation, explain that carrier/gateway access is unavailable and demonstrate local labelled demo mode by setting SMS_MODE=demo and running docker compose up -d --force-recreate backend. Demo mode never silently substitutes for a failed live request. Use synthetic identity documents.

The replacement keeps the existing customer/provider registration and account-phone OTP paths, rate limits, database schema, admin portal and payment configuration. Twilio Verify owns generation and checking, and the app retains a local challenge tied to the purpose and recipient. No new npm dependency or database migration required.

Validation performed: TypeScript syntax via Node's type stripping; mocked Twilio REST start/check including wrong code, approved code, wrong recipient, expired verification. Full TypeScript build, database flow and real SMS not tested in this environment; build and run locally before presentation.

Official references:
https://www.twilio.com/docs/usage/trials/try-out-verify
https://www.twilio.com/docs/verify/api/verification
https://www.twilio.com/docs/verify/api/verification-check
https://www.twilio.com/en-us/verify/pricing

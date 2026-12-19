# V4 test report

Executed successfully:
- JavaScript syntax checks for both portals and the locale script.
- TypeScript transpile/syntax diagnostics for 63 source, seed and test files. This is not a full typecheck.
- Headless Chromium with mocked REST APIs: both portals' registration OTP, identity screens, dashboard, booking filters, logout, and mobile 390px layout.
- Headless Chromium with mocked REST APIs: both portals' billing, demo payment, receipt download, history and demo exclusion from live totals; customer saved professionals and rescheduling.
- Headless Chromium with mocked REST APIs: provider identity upload payload, pending state, rejection and resubmission availability, approved state; three-language switching and form/file preservation; administrator opening both images and approving with checked flags. The test uses synthetic files, not actual identity evidence.
- Actual browser screenshots generated using synthetic/mock data, saved in test-previews.

Not executed: Docker, PostgreSQL, Redis, Prisma generation/migration apply, complete TypeScript typechecking, Jest integration suite, real face matching/liveness, UIDAI verification, live SMS/payment and Flutter build. The server-side rules and migration were edited and syntax-checked but were not tested against a running database. Production readiness is not established.

Run browser tests from root with Python, Playwright, Pillow and Chromium (`python browser-tests/registration_smoke.py`, `python browser-tests/marketplace_smoke.py`, `python browser-tests/identity_language_smoke.py`). Tests currently use `/usr/bin/chromium`; adjust executable path for other systems. Prior V3 results remain historical in previous guides.

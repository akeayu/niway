# MYFIN API

This is the MYFIN identity, organization and subscription-state API runtime. It is a Node.js 22+ service backed by PostgreSQL.

## Run locally
1. Provision a PostgreSQL database and apply no manual SQL; the service applies the checked-in migrations on startup.
2. Copy `.env.example` to a private environment file or configure the variables in the hosting platform.
3. Set `DATABASE_URL`, distinct random `AUTH_TOKEN_SECRET` and `CHALLENGE_CODE_PEPPER` values of at least 32 bytes, EMAIL_PROVIDER=brevo, BREVO_API_KEY, BREVO_FROM_EMAIL and optional BREVO_SENDER_NAME (or SMTP host/port/user/password/from for compatible hosts), and exact allowed browser origins.
4. Install dependencies with `npm install`.
5. Start with `npm run start:api`.
6. Check `GET /health`.

## Email delivery
- Set `EMAIL_PROVIDER=brevo` on Render. Configure `BREVO_API_KEY` as a secret and `BREVO_FROM_EMAIL` to an address verified in the Brevo account; `BREVO_SENDER_NAME` is optional.
- The Brevo adapter uses the HTTPS v3 API, validates credentials with `GET /v3/account` before the production listener opens, and sends verification/recovery messages through `POST /v3/smtp/email`. Requests have a 10-second timeout and provider response bodies are not logged or exposed.
- SMTP remains supported with `EMAIL_PROVIDER=smtp` for hosts that permit outbound SMTP. Render's outbound SMTP restrictions make Brevo HTTPS the recommended hosted configuration.
- A successful provider account check proves API authentication, not inbox placement. Send controlled verification and recovery messages and complete both one-time-code flows before accepting the deployment.

## Production startup gate
- Production requires a remote PostgreSQL URL with `sslmode=require` or stricter; certificate validation is enabled.
- Production requires one or more exact HTTPS CORS origins. Wildcards, HTTP origins and URL paths are rejected.
- Production SMTP is limited to implicit TLS on port 465 or STARTTLS on port 587. STARTTLS is mandatory when using port 587; TLS 1.2+ and certificate validation are required.
- The service authenticates with the configured SMTP provider using Nodemailer's `verify()` before opening its HTTP listener. Invalid credentials, unreachable SMTP, untrusted certificates or failed TLS negotiation prevent startup.
- SMTP connection, greeting and socket timeouts are bounded. Graceful shutdown closes the mail transport and PostgreSQL pool.
- Keep provider credentials and database/auth secrets in the hosting platform's secret manager. Never commit them or place them in client build variables.

A successful SMTP startup check proves provider connectivity/authentication, not delivery to a recipient inbox. Production release acceptance must send verification and recovery messages to a controlled mailbox and confirm actual receipt, then complete the one-time-code flows through the HTTPS API.

## Security behavior
- Passwords are hashed with Argon2id.
- Email verification is required before registration issues a session.
- Recovery responses do not reveal whether an email exists; one-time codes expire and are attempt-limited.
- Access tokens are short-lived HMAC-signed tokens. Refresh tokens are rotated and stored only as SHA-256 hashes.
- Revoked sessions are checked server-side on every protected request.
- Organization endpoints require active server-side membership; only owner/admin roles can invite members.
- Financial records remain in the Android SQLCipher database. Server account-password recovery never rotates the Android database key.
- CORS is restricted to configured origins. Android native clients can call the API without a browser Origin header.

## Subscription and billing
The server exposes the Free, Personal Pro, Business Pro, Enterprise and IROKA plan catalog. Prices are read from PostgreSQL plan-price rows and remain unset until explicitly configured. Checkout and cancellation deliberately fail closed while no payment provider has been selected and configured. The service never fabricates prices, successful payments or premium entitlements.

## Not yet production-enabled
- A real payment provider and verified webhook integration.
- Verified production SMTP domain and inbox delivery monitoring.
- Production PostgreSQL host, API hostname, CORS origins, secrets and operational monitoring.
- Cross-device financial sync and server-side financial data services.
- Deployment and physical-device end-to-end acceptance.

Do not use the API as a production service until those items have been configured and independently verified.

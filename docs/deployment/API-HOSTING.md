# NIWAY API container hosting preparation

This repository includes a portable Docker image for the Node.js 22 API. This is a hosting artifact only: it does not create a hosting service, attach a domain, deploy an image, or alter the production database.

## Container contract

- Runtime: Node.js 22 on Debian Bookworm slim.
- Start command: `npm run start:api`.
- Listen address: `0.0.0.0`.
- Port: `PORT` supplied by the host; defaults to `8080`.
- Health endpoint: `GET /health`.
- Database: PostgreSQL through `DATABASE_URL`.
- Runtime TypeScript loader: `tsx` is a production dependency, not a development-only dependency.
- Database migrations: the API applies its two startup migrations automatically before it begins listening. Every first startup against a database is therefore a schema-changing operation.

Build the image from the repository root:

```sh
docker build -t niway-api:local .
```

Run it only against a dedicated non-production Neon branch until production migration execution is separately approved:

```sh
docker run --rm -p 8080:8080 --env-file .env.api niway-api:local
```

Then check `http://localhost:8080/health`.

## Required runtime environment

Set these as encrypted environment variables in the hosting provider. Do not commit populated values.

| Variable | Requirement |
|---|---|
| `NODE_ENV` | `production` |
| `PORT` | Host-provided port, normally `8080` |
| `API_HOST` | `0.0.0.0` |
| `DATABASE_URL` | Neon PostgreSQL URL with TLS enabled; prefer `sslmode=verify-full`. Use the direct endpoint unless Neon pooling is enabled and tested. |
| `AUTH_TOKEN_SECRET` | Unique secret of at least 32 UTF-8 bytes |
| `CHALLENGE_CODE_PEPPER` | Separate unique secret of at least 32 UTF-8 bytes |
| `CORS_ALLOWED_ORIGINS` | Comma-separated exact HTTPS origins; no paths |
| `EMAIL_PROVIDER` | `smtp` or `brevo` |

For `EMAIL_PROVIDER=smtp`, configure `SMTP_HOST`, `SMTP_PORT` (465 or 587), `SMTP_SECURE` (true only for 465), `SMTP_USER`, `SMTP_PASSWORD`, and `SMTP_FROM`. Production requires TLS; do not set `SMTP_REQUIRE_TLS=false`.

For `EMAIL_PROVIDER=brevo`, configure `BREVO_API_KEY` and a verified `BREVO_FROM_EMAIL`. Optionally set `BREVO_SENDER_NAME`.

Optional token/challenge settings are `ACCESS_TOKEN_TTL_SECONDS` (default 900), `REFRESH_TOKEN_TTL_DAYS` (default 30), and `RECOVERY_CHALLENGE_TTL_SECONDS` (default 600).

`NEON_API_KEY` is a provisioning/automation credential, not an API runtime variable. Do not put it in the container environment. The app needs only its database URL.

## Pre-deployment gate

1. Choose a hosting provider and create a staging service from a dedicated staging branch.
2. Create or select a non-production Neon branch. Do not point the first deployment at the production branch: API startup runs migrations automatically.
3. Configure all required variables in the host's encrypted environment-variable store.
4. Build the container and run `/health` checks.
5. Verify email-provider authentication and end-to-end registration/recovery against synthetic staging accounts.
6. Verify logs do not expose credentials, challenge codes, tokens, or database URLs.
7. Review database backups, connection limits, host TLS/domain configuration, and a rollback image before considering production.

## Production boundary

No hosting provider, service, domain, deployment, or production migration is configured by this repository preparation. Do not deploy this API to the production Neon branch until its migration plan and production release are separately reviewed and explicitly authorized.

# Scout

Scout helps retailers check a specific shelf price, stock level or public storefront before restocking. A local contributor submits a photo and observation for review. The buyer sees the result only after confirmed Pi payment.

## Run locally

Install Node.js 24+ and ImageMagick 7 with the `magick` command on PATH. The demo uses local SQLite. Install dependencies before starting.

```sh
npm ci
cp .env.example .env
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Demo mode binds to loopback and uses a separate database. Choose a demo buyer to create an assignment, an administrator to publish it, a contributor to claim and submit it, and a reviewer to decide it. Switch to the buyer to provide a simulated settlement reference and the administrator to reconcile it. Demo starts with empty operational data.

```sh
npm test
```

The tests cover the contributor workflow, a last-slot race, private evidence and storage retries, review and appeals, duplicate evidence and payment references, Pi provider mismatch and outage handling, CSV, and persistence. Set `SCOUT_TEST_POSTGRES` to a disposable empty PostgreSQL database to exercise the real driver and concurrent claim handling. Without it, the PostgreSQL tests use an embedded engine.

## Pilot workflow

1. A buyer submits a pilot request. An operator checks the organization and agrees on the location, acceptance rubric, direct payment route and budget.
2. The buyer drafts a batch using one of three templates and records the agreed commitment. An admin verifies the commitment and safe scope before publication. The slot count caps submissions, so rejected results may require a follow-up batch.
3. Contributors acknowledge the safety rules, browse work by area and terms, and reserve one slot for up to two hours. The server stores timestamped, versioned observations and re-encoded photos. An exact match or similar visual fingerprint is shown to reviewers as a flag.
4. Reviewers accept, request clarification or reject with a reason. A different reviewer handles appeals. A photo already used in an accepted result cannot support a second acceptance. Claim timing and task area are review cues. They cannot prove location or capture time.
5. Buyers see an accepted status and settlement instructions. The observation, notes, photo and CSV row unlock only after confirmation. A pending hash does not unlock results. Local demos and isolated staging use simulated references only. Production requires verified direct Pi transfer. Scout cannot compel a buyer to pay.

Scout keeps its own status records. It does not hold money, provide escrow, create transfers, or quote a fiat conversion rate.

## Configure a live pilot

- Set `SCOUT_ORIGIN` to the full public HTTPS origin. Serve behind a TLS reverse proxy that forwards requests and preserves Origin, enforces size and rate limits, and has appropriate timeouts. Use `BIND_HOST` only where the proxy cannot reach the loopback interface.
- Set `DATABASE_URL` for PostgreSQL and use a TLS connection that verifies the database server. Scout applies versioned SQL migrations at startup. SQLite remains available for a single-host pilot. Back up whichever database you use and test restoration. Run ImageMagick with a patched version and a restrictive policy on the host.
- Register Scout in the Pi Developer Portal and verify the domain. Set `SCOUT_PI_SANDBOX=1` for a registered Sandbox app. Scout loads the official Pi SDK, requests username scope and verifies the returned access token with `GET https://api.minepi.com/v2/me` before issuing a session.
- A buyer, reviewer or admin signs in with Pi first. After independently checking their identity and role, grant access from the host using the same live configuration as the server:

```sh
node --env-file-if-exists=.env server.js users
node --env-file-if-exists=.env server.js role '<account-id>' buyer
```

  Available roles are `contributor`, `buyer`, `reviewer` and `admin`. Role changes revoke existing sessions. Keep distinct operator accounts available for review and appeals.
- Configure `SCOUT_S3_BUCKET` and `SCOUT_S3_REGION` with a private bucket and server-side credentials. Set `SCOUT_S3_ENDPOINT` for compatible providers when needed. Block public access and grant the app only the required object permissions for `scout/evidence/`. Keep the bucket behind Scout’s authorized download route.
- Schedule `node --env-file-if-exists=.env server.js archive` frequently. Each run moves up to 25 durable database-staged photos into the bucket. Failed writes leave photos available for retry. Monitor staged photo count and archive failures.
- Schedule `node --env-file-if-exists=.env server.js purge`. By default it clears photos more than 30 days old from accepted or rejected records with no open appeal, leaving the checksums and review history. Object deletion retries on later runs. Apply your retention policy to backups and any noncurrent object versions.
- Verify real Pi Browser authentication on the registered domain, test a real low-value transfer through the pilot's chosen provider, and confirm a staff process for recipient verification, safety reports, outstanding reviews and payments before inviting participants. The repository contains no deployment secrets or registered app configuration.

## Upgrade an existing SQLite pilot to PostgreSQL

Pause writes and take a WAL-aware backup of the existing database. Run the import from a copy of the backup because the import tool upgrades the copy’s schema before reading it. Target a new, empty PostgreSQL database and use the same private evidence bucket if archived object keys already exist.

```sh
node --env-file-if-exists=.env scripts/import-sqlite.js /path/to/scout-backup.sqlite
```

The importer preserves IDs, assignment history, submissions, settlement records, and audit history. Sessions are excluded so users sign in again. Check the imported row counts, evidence access, and a read-only workspace walkthrough before switching traffic. Keep the original SQLite backup for rollback.

## Pi Mainnet settlement verification

Production reads Pi Mainnet records for wallet-to-wallet transfers. New rewards must be Pi. Existing fiat assignments cannot be published, claimed or settled here. Resolve old obligations with the pilot operator before migration. Live publication, claims, submissions and references are paused while Mainnet verification is off.

Set `SCOUT_PI_VERIFY_MAINNET=1` only after running a live check with the intended wallet flow. A Scout admin confirms the payer and recipient wallets with both parties before the transfer. The buyer uses the exact Scout memo in a single native payment operation, then records the transaction hash. The verifier checks the final transaction, memo, time, sender, recipient, asset, and exact amount. A mismatch or unavailable provider leaves the payment pending. The app permanently reserves submitted references so a failed entry cannot be recycled on another submission. Unbound legacy references cannot be manually marked paid in production.

For details see [Pi’s official SDK network configuration](https://github.com/pi-apps/pi-nodejs/blob/main/.env.production) and [Pi Advanced Payments](https://developers.minepi.com/docs/accept-payment/PaymentsAdvanced). Scout does not use app-to-user payouts.

## Known operating limits

- PostgreSQL serializes workflow mutations with a transaction-level advisory lock to keep claim and review races predictable across instances. Review throughput before changing to narrower locks. Use perimeter rate limiting for multi-instance deployment because the app’s in-memory limits are per instance.
- Visual similarity uses a 64-bit gradient fingerprint against the latest 500 fingerprinted evidence records. It can miss crops and flag similar shelves. Reviewers decide whether a submission meets the rubric. Older records continue to support exact matches.
- A paying pilot batch and repeat demand still need to be demonstrated. Test the registered Pi Browser domain, the private bucket, and a live Mainnet transfer before enabling the corresponding services for real work.

## Deploy the container and validate the Pi domain

Build with `docker build -t scout .`. The container runs as an unprivileged user on port 3000. Configure your host to terminate HTTPS, forward traffic to that port, and check `GET /readyz`. The readiness endpoint checks the database. `GET /healthz` reports whether the process responds.

For a hosted test deployment, configure `SCOUT_ORIGIN` with its HTTPS origin, `DATABASE_URL` for an isolated test database, and `SCOUT_PI_SANDBOX=1` for a registered Sandbox app. Set a separate private test bucket and run the archive command with matching configuration. Verify an uploaded photo remains accessible only to authorized accounts after archiving.

For a local Pi Sandbox session, leave `SCOUT_MODE` unset and use `SCOUT_PI_SANDBOX=1` with `SCOUT_ORIGIN=http://localhost:3000` and a separate `SCOUT_DB` path. Register that same development URL in the [Pi Developer Portal](https://develop.pinet.com). Test with sandbox accounts and sample data.

For a hosted domain, set `SCOUT_PI_VALIDATION_KEY` to the public token supplied by the Pi Developer Portal. Scout serves it at `/validation-key.txt`. Check that the public URL returns that exact token before triggering verification. See [Pi’s production app access instructions](https://developers.minepi.com/docs/build-first-app/Production).

### Render staging and local Sandbox

[Deploy the Scout Blueprint](https://render.com/deploy?repo=https://github.com/Tajudeeen/scout) and review the two Free resources before applying it. It creates an isolated Docker web service and a private Render PostgreSQL database in Frankfurt. Scout uses Render's assigned HTTPS URL as its origin in Sandbox mode. Deploy updates manually and let the web service sleep between tests to conserve shared workspace hours.

Use sample data. Back up and migrate the expiring test database before judging. Keep SCOUT_PI_SANDBOX=1 on isolated staging only. Localhost uses Sandbox embedding and partitioned cookies. Hosted HTTPS uses Pi Browser mode and simulated settlement. Set only frontend_url for public deployment. Keep development_url local. Verify ownership using the validation endpoint and test sign-in at the returned PiNet address.

Tasks use UTC deadlines. The shelf currency describes the observed price only. Rewards are always Pi.

To assign test roles on Render without shell access, sign in in Pi Browser, then revisit `/signin` to see your own verified Pi user ID. In the staging web service's environment, set `SCOUT_PI_SANDBOX_ROLES` to a JSON object such as `{"first-test-uid":"buyer","second-test-uid":"reviewer","third-test-uid":"admin"}` and redeploy. Use distinct test accounts. The mapping only applies in Sandbox mode to identities verified by Pi, and removing a mapping removes its override on the next deployment. Manage live roles separately through the operator CLI.

### Developer connection

This project supplies the Pi MCP endpoint in `.codex/config.toml`. Authorize it in a trusted client with `codex mcp login pi`. Select the existing app before storing its ID. Never commit OAuth state, wallet credentials or domain tokens. Staging cannot be listed. Use a separate Production registration for listing. No native SDK payouts or escrow are implemented.

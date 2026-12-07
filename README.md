# Scout

Scout coordinates retail price, stock and public storefront checks across locations. Buyers agree on a batch, contributors submit a structured observation and photo, reviewers check the evidence, and buyers pay contributors directly.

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
4. Reviewers accept, request clarification or reject with a reason. A second reviewer handles an appeal. The buyer can see accepted evidence and export accepted observations.
5. Following an external payment, the buyer enters a provider reference. An administrator checks the provider's independent record for the actual recipient and amount before recording it as paid. A reference alone leaves the payment awaiting confirmation. Available routes in the pilot are bank transfer in a supported reward currency and direct Pi transfer, subject to an actual agreed and tested route.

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

The integration reads Pi Mainnet records. Buyers continue to initiate transfers using their own wallets. Bank payments continue through manual reconciliation.

Set `SCOUT_PI_VERIFY_MAINNET=1` only after running a live check with the intended wallet flow. A Scout admin confirms the payer and recipient wallets with both parties before the transfer. The buyer uses the exact Scout memo in a single native payment operation, then records the transaction hash. The verifier checks the final transaction, memo, time, sender, recipient, asset, and exact amount. A mismatch or unavailable provider leaves the payment pending. The app permanently reserves submitted references so a failed entry cannot be recycled on another submission.

For details see [Pi’s official SDK network configuration](https://github.com/pi-apps/pi-nodejs/blob/main/.env.production) and [Pi Advanced Payments](https://developers.minepi.com/docs/accept-payment/PaymentsAdvanced). Scout does not use app-to-user payouts. Previously recorded unbound Pi references remain eligible for manual verification. If one is rejected, bind wallets before accepting a replacement once Mainnet verification is enabled.

## Known operating limits

- PostgreSQL serializes workflow mutations with a transaction-level advisory lock to keep claim and review races predictable across instances. Review throughput before changing to narrower locks. Use perimeter rate limiting for multi-instance deployment because the app’s in-memory limits are per instance.
- Visual similarity uses a 64-bit gradient fingerprint against the latest 500 fingerprinted evidence records. It can miss crops and flag similar shelves. Reviewers decide whether a submission meets the rubric. Older records continue to support exact matches.
- A paying pilot batch and repeat demand still need to be demonstrated. Test the registered Pi Browser domain, the private bucket, and a live Mainnet transfer before enabling the corresponding services for real work.

## Deploy the container and validate the Pi domain

Build with `docker build -t scout .`. The container runs as an unprivileged user on port 3000. Configure your host to terminate HTTPS, forward traffic to that port, and check `GET /readyz`. The readiness endpoint checks the database. `GET /healthz` reports whether the process responds.

For a hosted test deployment, configure `SCOUT_ORIGIN` with its HTTPS origin, `DATABASE_URL` for an isolated test database, and `SCOUT_PI_SANDBOX=1` for a registered Sandbox app. Set a separate private test bucket and run the archive command with matching configuration. Verify an uploaded photo remains accessible only to authorized accounts after archiving.

For a local Pi Sandbox session, leave `SCOUT_MODE` unset and use `SCOUT_PI_SANDBOX=1` with `SCOUT_ORIGIN=http://localhost:3000` and a separate `SCOUT_DB` path. Register that same development URL in the [Pi Developer Portal](https://develop.pinet.com). Test with sandbox accounts and sample data.

For a hosted domain, set `SCOUT_PI_VALIDATION_KEY` to the public token supplied by the Pi Developer Portal. Scout serves it at `/validation-key.txt`. Check that the public URL returns that exact token before triggering verification. See [Pi’s production app access instructions](https://developers.minepi.com/docs/build-first-app/Production).

### Render free Sandbox

[Deploy the Scout Blueprint](https://render.com/deploy?repo=https://github.com/Tajudeeen/scout) and review the two Free resources before applying it. It creates an isolated Docker web service and a private Render PostgreSQL database in Frankfurt. Scout uses Render's assigned HTTPS URL as its origin in Sandbox mode. Deploy updates manually and let the web service sleep between tests to conserve shared workspace hours.

Use sample data. Render's free PostgreSQL database expires 30 days after creation. Configure the Pi Sandbox in the Developer Portal using the assigned HTTPS URL. If the portal requests domain verification, set `SCOUT_PI_VALIDATION_KEY` in the web service and redeploy. For evidence archiving, connect a separate private test bucket and set `SCOUT_EVIDENCE_AUTO_ARCHIVE=1`. Scout checks for staged photos on startup and every 30 seconds while the web service is running. It handles up to five photos per pass and retries after a failed write. The reviewer’s evidence panel shows whether the photo is staged or archived. Check that a signed-in reviewer can still open the photo after archiving and that a signed-out request is denied. The worker sends no wake-up requests to Render.

The public homepage and task intake accept locations in any country. Enter the city and country in each task's area field, and set deadlines in UTC. For shelf checks, select the observed price currency separately from the contributor reward currency. Existing shelf-price records keep NGN, and existing deadlines keep their stored timestamps. Agree on availability and payment arrangements for the locations involved before publishing.

To assign test roles on Render without shell access, sign in through the registered Pi Sandbox, then revisit `/signin` to see your own verified Pi user ID. In the Sandbox web service's environment, set `SCOUT_PI_SANDBOX_ROLES` to a JSON object such as `{"first-test-uid":"buyer","second-test-uid":"reviewer","third-test-uid":"admin"}` and redeploy. Use distinct test accounts. The mapping only applies in Sandbox mode to identities verified by Pi, and removing a mapping removes its override on the next deployment. Manage live roles separately through the operator CLI.

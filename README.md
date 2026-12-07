# Scout

Scout coordinates retail price, stock and public storefront checks in Abuja. Buyers agree on a batch, contributors submit a structured observation and photo, reviewers check the evidence, and buyers pay contributors directly.

## Run locally

Install Node.js 24+ and ImageMagick 7 with the `magick` command on PATH. The app uses Node's built-in HTTP and SQLite modules.

```sh
cp .env.example .env
npm start
```

Open [http://127.0.0.1:3000](http://127.0.0.1:3000). Demo mode binds to loopback and uses a separate database. Choose a demo buyer to create an assignment, an administrator to publish it, a contributor to claim and submit it, and a reviewer to decide it. Switch to the buyer to provide a simulated settlement reference and the administrator to reconcile it. Demo starts with empty operational data.

```sh
npm test
```

The automated HTTP test covers buyer-to-contributor workflow, a last-slot race, protected evidence, invalid uploads, clarification, independent appeal resolution, duplicate evidence, settlement authorization and duplicate references, CSV, persistence, audit and session revocation.

## Pilot workflow

1. A buyer submits a pilot request. An operator checks the organization and agrees on the location, acceptance rubric, direct payment route and budget.
2. The buyer drafts a batch using one of three templates and records the agreed commitment. An admin verifies the commitment and safe scope before publication. The slot count caps submissions, so rejected results may require a follow-up batch.
3. Contributors acknowledge the safety rules, browse work by area and terms, and reserve one slot for up to two hours. The server stores timestamped, versioned observations and re-encoded photos. A matching normalized photo is a review flag.
4. Reviewers accept, request clarification or reject with a reason. A second reviewer handles an appeal. The buyer can see accepted evidence and export accepted observations.
5. Following an external payment, the buyer enters a provider reference. An administrator checks the provider's independent record for the actual recipient and amount before recording it as paid. A reference alone leaves the payment awaiting confirmation. Available routes in the pilot are NGN bank transfer and direct Pi transfer, subject to an actual agreed and tested route.

Scout keeps its own status records. It does not hold money, provide escrow, create transfers, or quote a fiat conversion rate.

## Configure a live pilot

- Set `SCOUT_ORIGIN` to the full public HTTPS origin. Serve behind a TLS reverse proxy that forwards requests and preserves Origin, enforces size and rate limits, and has appropriate timeouts. Use `BIND_HOST` only where the proxy cannot reach the loopback interface.
- Set `SCOUT_DB` to a local persistent volume owned by the app account. Run a single instance. Back up the SQLite database with a WAL-aware backup procedure and test restoration. Evidence is stored privately in the database and read through authorized endpoints. Run ImageMagick with a patched version and a restrictive policy on the host.
- Register Scout in the Pi Developer Portal and verify the domain. Set `SCOUT_PI_SANDBOX=1` for a registered Sandbox app. Scout loads the official Pi SDK, requests username scope and verifies the returned access token with `GET https://api.minepi.com/v2/me` before issuing a session.
- A buyer, reviewer or admin signs in with Pi first. After independently checking their identity and role, grant access from the host using the same live configuration as the server:

```sh
node --env-file-if-exists=.env server.js users
node --env-file-if-exists=.env server.js role '<account-id>' buyer
```

  Available roles are `contributor`, `buyer`, `reviewer` and `admin`. Role changes revoke existing sessions. Keep distinct operator accounts available for review and appeals.
- Schedule `node --env-file-if-exists=.env server.js purge` under the app account. By default it clears photos more than 30 days old from accepted or rejected records with no open appeal, leaving the checksums and review history. Align backups and the published retention policy with your actual policy.
- Verify real Pi Browser authentication on the registered domain, test a real low-value transfer through the pilot's chosen provider, and confirm a staff process for recipient verification, safety reports, outstanding reviews and payments before inviting participants. The repository contains no deployment secrets or registered app configuration.

## Decisions and next engineering steps

- **Funding and settlement.** FieldProof is the controlling brief where the documents differ. Scout uses a checked budget commitment before publishing and direct, manually reconciled settlement. Pi's [Advanced Payments](https://developers.minepi.com/docs/accept-payment/PaymentsAdvanced) page describes A2U as Testnet-only, while the [mainnet launch guide](https://developers.minepi.com/docs/build-first-app/Launch) mentions selected approved mainnet apps. Scout has no verified outgoing-wallet approval. Add a payout adapter only after approval and independent transaction verification tests.
- **Persistence.** SQLite with immediate transactions keeps a single-host pilot operable and prevents two contributors taking the same last slot. Move to PostgreSQL, private object storage, formal migrations and durable background processing before multi-instance deployment. Move buyer access from per-account ownership to organization membership before onboarding buyer teams.
- **Evidence and review.** The current pilot uses coarse areas, upload timestamps, normalized-image hashes and human review. It does not collect GPS or use perceptual matching. Add either only when pilot data shows it would help reviewers without creating unnecessary privacy costs. Review windows are communicated in the assignment; automated escalation and notifications are future work.
- **Demand validation.** Start with one paying buyer and one small retail batch. A repeat order and completed direct settlement are the signals to expand. Software workflow tests do not establish demand or real payment success.

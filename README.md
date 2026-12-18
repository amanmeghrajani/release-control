# Release Control

A React console, Node.js API and standalone TypeScript SDK for a fictional storefront. **Can a customer still see a feature after a rollback?** Yes, if their client is cut off from the new rules. The inspector runs the same SDK as the command-line example.

[Watch a rollback during an outage](docs/rollback.mp4) · [Stale decision](docs/outage.png) · [Cold start](docs/cold-start.png) · [Reconnected](docs/restored.png) · [Review](docs/review.png) · [Mobile](docs/mobile.png)

![A 35% rollout beside the SDK decision for customer 42](docs/console.png)

## Run locally

Use Node 22.13+ with npm. From the repo root run

```sh
npm run demo
```

Open [127.0.0.1:4315](http://127.0.0.1:4315). The command installs dependencies and builds the SDK and UI. Changes persist in `.local/control.sqlite`. For a fresh session, stop the server and run `CONTROL_DB=:memory: npm start` after setup. All identities, flags and initial revisions are synthetic.

## Two-minute walkthrough

- **0:00** In Production, inspect **Express checkout**. Customer 42 hashes to bucket 2519. With 35% enabled, the cutoff is 3500. Change the ID to see a different assignment, then return to `customer-42`.
- **0:30** Enable **Simulate outage** and click **Roll back to 10%**. Only this SDK's snapshot requests return 503. The audit log immediately shows v4. The cached v3 still enables checkout.
- **1:00** Click **Cold start** to lose the in-memory snapshot. The default is off. Reconnect by turning off the outage. Bucket 2519 now exceeds the cutoff of 1000.
- **1:30** Switch to Teo under **Demo identity**. Production is read-only. In Staging, move the slider, review the change and publish with a reason. Maya can edit either environment. Noa can only view.

### What if the API returns 200 but drops a rule?

On a fresh run, choose **Simulate partial snapshot** instead of the outage, then roll back Express checkout. The fault applies only to this inspector. The SDK [rejects the incomplete response](docs/partial.png) and keeps v3 until the original cache deadline. Choose **Cold start** to see the default, then turn the simulation off to accept v4. A second tab receives the full rules throughout.

### What if only the headers arrive?

Open a fresh demo in two tabs. In one tab, turn on **Simulate stalled response**. The API sends HTTP 200 and the first byte of JSON, then pauses for four seconds. Wait for **Timed out after 2s** and roll back to 10%. [Compare the published and cached decisions](docs/timeout.png) for bucket 2519. The other tab receives v4 on refresh. Leave the fault on until the countdown reaches zero. The inspector falls back to disabled. Turn the fault off to load v4.

## How it works

```mermaid
flowchart LR
    A[React console] -->|identity and expected revision| B[Node API]
    B -->|check role and append| C[(SQLite revision log)]
    C -->|latest rule per flag| D[Snapshot endpoint]
    D -->|scoped read key| E[TypeScript SDK]
    E -->|complete snapshot or unexpired cache| F[Local bucket decision]
    E -->|missing or expired| G[Caller default]
```

[The write path](server/store.ts) holds a short SQLite transaction while checking the expected revision. One competing edit wins. The other returns 409. Rollback appends a copy of the old rule, so the audit record and active state cannot diverge.

[The client](sdk/index.ts) hashes a UTF-8 tuple of environment, flag key and subject into 10,000 buckets. Rollout size is excluded from the hash. This preserves existing assignments as a rollout grows. The percentage describes bucket coverage. Small customer samples can differ.

Each flag begins at revision one. Every edit adds one row, so the sum of current revisions must equal the environment's audit row count (the generation). On refresh the SDK checks this total and rejects missing flags, older revisions or a changed percentage under an existing revision. A genuine rollback advances the revision. These checks rely on an append-only store without deletions and cannot authenticate the server.

Run `npm run sdk:demo` to exercise the [SDK over HTTP](examples/outage.ts) with a separate in-memory service and a controlled cache clock. At 59 seconds, an incomplete snapshot and a stalled stream leave one second on the original cache. At 60 seconds the client uses the caller default. On reconnect it reads v4. Inspect `client.lastFailure` and `client.cacheRemainingMs` for diagnostics. Use `npm pack --workspace @release-control/client` after the build to create a local ESM package with type declarations.

Concurrent refreshes share one promise. The timeout covers waiting for headers and reading the body. The SDK signals cancellation and releases callers even if a custom fetcher ignores it. Only the winning result may update the cache. [Tests](tests/sdk.test.ts) deliver a late v5 after a successful v4 retry. The late result cannot replace v4 or extend its lifetime. A clock that goes backward during evaluation expires the cache until another valid refresh.

**Trade-offs and limits.** Edits take effect at commit. The console refreshes after local writes and every five seconds. A timer cannot interrupt synchronous JavaScript or force a custom adapter to release resources. The in-memory cache is lost on restart, so choose a safe default per flag. This loopback demo uses selectable identities and process-local credentials. It lacks production authentication, distributed storage and multi-region propagation.

## Verify

`npm run check` builds both packages and runs API and SDK tests. `npx playwright install chromium && npx playwright test` covers accessibility, outages, conflicting drafts, role restrictions and mobile navigation. CI runs those checks and the SDK example. `npm run record` refreshes screenshots and records the walkthrough with explanatory captions under `test-results/`.

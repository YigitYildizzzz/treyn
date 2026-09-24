# TREYN server

TypeScript + Postgres. Hono for routing, `pg` for the database, plain SQL migrations, no
build step — Node runs the TypeScript directly.

## Running it

```bash
pnpm install
createdb treyn_dev
cp .env.example .env          # then fill in the secrets
pnpm migrate
pnpm seed                     # dev data, prints a session token
pnpm dev                      # API on :4000
pnpm worker                   # in another terminal
```

Generate each secret with `openssl rand -hex 32`.

## Layout

| Path | What lives there |
|---|---|
| `migrations/` | Numbered SQL, applied once, recorded by filename |
| `src/domain/` | Pure logic: gaps, deduplication, quota, evidence, places. No I/O |
| `src/ingest/` | Document extraction, the import pipeline, inbound email |
| `src/billing/` | Signed-transaction verification and the entitlement state machine |
| `src/wallet/` | Pass building, ZIP writing, PKCS#7 signing |
| `src/queue/` | Outbox worker and its handlers |
| `src/routes/` | HTTP surface |

## What the code enforces

- **A booking is not proof of travel.** `reservations` records what a document said;
  `segments`/`stays` record the journey; `evidence_level` says how well-backed each claim
  is. A parsed document can reach `document_supported`, never `provider_confirmed`.
- **Planned and actual are separate columns.** Every timed field keeps local wall time, its
  IANA zone and the UTC instant. DST-skipped and DST-ambiguous wall times are flagged, not
  silently resolved.
- **Unknown stays unknown.** A place we cannot locate has null coordinates rather than
  `0,0`. A segment through a place with no timezone is stored *and* flagged.
- **Subscription, travel status and reward credit are three separate records.** Buying a
  plan cannot write a status row.
- **Credit is an append-only ledger.** Corrections are reversing entries, never deletes.
- **Quota is charged once, on acceptance.** Never for a failure, a retry, or a document we
  already hold.
- **Events go through the outbox**, written in the same transaction as the change they
  describe. Delivery is at-least-once; handlers are idempotent via `processed_events`.

## Security decisions worth knowing about

**Inbound email** is the one unauthenticated path that ends in a write to someone's
archive. The order is: raw body → verify signature → parse → resolve user → rate limit.
Nothing before the signature check touches the payload. The `From` header is recorded for
abuse investigation and never used for routing — only the unguessable delivery address
identifies an account. An unknown address gets `200 accepted:false`, so the endpoint is not
an oracle for guessing live addresses.

**Store transactions** are verified, not decoded. The `x5c` chain must chain, terminate at
a root we were configured with (compared by raw DER, not by name), and be inside its
validity window before the signature is checked. Without root pinning, an attacker's own
self-consistent chain — with certificates named "Apple Root CA - G3" — passes every other
check. There is a test for exactly that.

**Wallet passes** carry the membership and nothing else. `assertNoSensitiveFields` refuses
to build a pass containing a booking reference, room number, address or email, because a
pass is visible on a locked phone. The member number is opaque and not derived from the
account, so a photograph of the card joins to nothing.

**Extraction** treats document text as data. The system prompt says so, the structured
output schema gives the model no channel to act on an instruction anyway, and
`contains_instruction_like_text` is surfaced for monitoring. Verified with a fixture that
contains an injection attempt.

## Testing

```bash
pnpm test                      # 119 tests, no database needed
node --env-file=.env --test test/*.test.ts   # + 6 integration tests
pnpm typecheck
```

`node src/lib/smoke-extract.ts` runs one real extraction against the model. It is kept out
of `pnpm test` because it costs money.

## Not built yet

- Google Wallet issuing (Apple only so far)
- The device-facing pass regeneration endpoint (`GET /v1/passes/...` returns 501)
- Google Play billing (App Store only)
- Travel status rules — deliberately: the rule version, eligibility window and reversal
  path have to be decided before any points are written, because points awarded under a
  rule nobody agreed to are very hard to take back
- Object storage beyond local disk (`src/lib/storage.ts` is the seam)

## Configuration that must be set before any of this works in production

| Variable | Why |
|---|---|
| `APPLE_ROOT_CERTS` | Without it, `/v1/billing/*` returns 503 rather than trusting anything |
| `PASS_CERTIFICATE`, `PASS_KEY`, `PASS_WWDR` | Pass signing; an unsigned pass is rejected by the device |
| `APPLE_TEAM_ID`, `PASS_TYPE_IDENTIFIER` | Both come from the Apple Developer account |
| `INBOUND_WEBHOOK_SECRET` | Without it the inbound endpoint refuses everything |

All four Apple items need the Developer Program enrolment.

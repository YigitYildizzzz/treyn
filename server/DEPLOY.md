# Deploying to Railway

Two services run from this one directory:

| Service | `TREYN_ROLE` | What it is |
|---|---|---|
| `api` | `api` | The HTTP API. Gets a public domain. |
| `worker` | `worker` | The outbox drain. No domain, no health check. |

Both run `npm start`, which is `bin/start.sh`. It reads `TREYN_ROLE` and `exec`s the right
entrypoint, so Node stays PID 1 (SIGTERM reaches it) and `argv[1]` still points at the
real file, which is how `worker.ts` knows to start its loop and install its own handlers.

The worker is a long-running polling loop, not a request handler, which is why it needs
its own service rather than a cron or a serverless function. Both read the same database.

---

## 1. Generate the secrets

These values must be real secrets. Generate them locally and keep a copy in your password
manager; they are not recoverable from Railway once set.

```bash
echo "SESSION_SECRET=$(openssl rand -hex 32)"
echo "LOCATOR_HMAC_KEYS=$(openssl rand -hex 32)"
echo "INBOUND_WEBHOOK_SECRET=$(openssl rand -hex 32)"
echo "TOKEN_ENCRYPTION_KEYS=$(openssl rand -hex 32)"
```

`LOCATOR_HMAC_KEYS` is a comma-separated list. Rotating later means putting the new key
first and keeping the old one on the end, so existing booking references still match.

## 2. Create the two services

Both services run the same code and are told apart by `TREYN_ROLE`, which `bin/start.sh`
reads to pick an entrypoint. One image, two roles, no per-service build config.

```bash
railway link --project <project> --environment production

railway add --service api    --variables 'DATABASE_URL=${{Postgres.DATABASE_URL}}' --variables 'NODE_ENV=production'
railway add --service worker --variables 'DATABASE_URL=${{Postgres.DATABASE_URL}}' --variables 'NODE_ENV=production'

railway variables --service api    --set 'TREYN_ROLE=api'    --skip-deploys
railway variables --service worker --set 'TREYN_ROLE=worker' --skip-deploys
```

`DATABASE_URL` is a reference, not a pasted string, so it follows the database if it moves.
Do not set `PORT`: Railway injects it and the app already reads it.

## 3. Secrets

Set the three from step 1 on **both** services. `--set-from-stdin` keeps the value out of
your shell history, out of the process list, and out of the terminal:

```bash
printf '%s' "$SESSION_SECRET" | railway variables --service api --set-from-stdin SESSION_SECRET --skip-deploys
```

Repeat for `LOCATOR_HMAC_KEYS`, and for `worker`. Passing secrets with `--variables`
instead echoes them back to the terminal.

Optional, each switching a feature on: `ANTHROPIC_API_KEY` (extraction),
`INBOUND_WEBHOOK_SECRET` (inbound email), `TOKEN_ENCRYPTION_KEYS` (connected accounts).

## 4. Deploy

```bash
railway up --service api --ci
railway up --service worker --ci
```

`.railwayignore` keeps `.env*`, `node_modules/` and `test/` out of the upload.

## 5. Migrations

Run them once, deliberately, after the first deploy. They are not part of container start
on purpose: two replicas booting at once would race, and a failed migration would turn
into a crash loop instead of a message you can read.

The database has no public address, and it should not get one just to run a migration. Run
it inside the container instead, where `postgres.railway.internal` resolves:

```bash
ssh-keygen -t ed25519 -f ~/.ssh/railway_treyn_ed25519 -N ""
railway ssh keys add --key ~/.ssh/railway_treyn_ed25519.pub --name treyn-cli
ssh-keyscan -t ed25519 ssh.railway.com >> ~/.ssh/known_hosts

railway ssh --service api --identity-file ~/.ssh/railway_treyn_ed25519 npm run migrate
```

Expect eight lines, `001_core.sql` through `008_oauth.sql`. Running again prints
`no pending migrations`; applied ones are recorded in `schema_migrations`.

`DATABASE_SSL=no-verify` is only needed when connecting from outside through a public
proxy. Inside the project it is not, and the default stays off.

## 6. Check it

```bash
curl -s https://<your-api-domain>/health
```

`{"ok":true}` means the process is up **and** its database query succeeded. A 503 means
the app is running but cannot reach Postgres, which is nearly always a missing or
unreferenced `DATABASE_URL`.

For the worker there is no endpoint to call: look at its deploy logs. An idle worker is
silent, which is correct. A worker that cannot reach the database retries on a backoff and
says so.

---

## Notes

**Node version.** `npm start` runs `node src/server.ts` with no flags, relying on native
TypeScript execution. That only exists from Node 23.6, so `package.json` pins
`"engines": { "node": ">=24" }`. Nixpacks reads that. If a build ever picks an older Node,
the container starts and immediately fails on the first `.ts` import.

**No build step.** There is nothing to compile and no `dist/`. Node strips the types as it
loads. This is also why `tsc` is only ever run as `npm run typecheck`.

**Region.** Everything runs in `europe-west4-drams3a` (Amsterdam), which is the closest
region to the people this app is for. Railway defaults to US; the move is free while the
database is empty and a dump/restore afterwards.

**Service settings live in `.railway/railway.ts`.** Start command, builder, domains and the
names of every variable (values are never in the file: they are `preserve()`). It replaced
`railway.json`, which Railway stops reading on 1 December 2026. Change settings there and
check them with `railway config plan` before `railway config apply`; a variable missing from
the file is a variable the apply would delete, so pull first (`railway config pull --force`)
whenever one has been added in the dashboard.

**Apple certificates.** Wallet signing and the purchase check read certificates from files.
The platform keeps no disk, so the api service carries each file base64-encoded in a
variable, and `bin/certificates.sh` writes it out at boot to a private directory under
`$TMPDIR`:

| Variable | What | Source |
|---|---|---|
| `PASS_CERTIFICATE_BASE64` | Pass Type ID certificate, PEM | developer.apple.com → Identifiers → `pass.app.treyn.membership` |
| `PASS_KEY_BASE64` | Its private key, PEM | Made on the Mac with the signing request; never leaves it except here |
| `PASS_WWDR_BASE64` | Apple WWDR G4 intermediate, PEM | apple.com/certificateauthority |
| `APPLE_ROOT_CERTS_BASE64` | Apple Root CA G3, DER; comma-separate to add another | apple.com/certificateauthority |

`APPLE_TEAM_ID` is set as plain text. **The pass certificate expires on 30 October 2027.**
To renew it:
1. Make a new signing request and a new certificate.
2. Convert the certificate to PEM: `openssl x509 -inform der`.
3. Set both variables again with `--stdin`.
4. Redeploy.

A value that fails to decode is logged at boot and skipped, and Wallet answers "not
configured" until it is fixed.

**Leaving Railway.** Nothing here is Railway-specific except this file and `.railway/`. `bin/start.sh` is plain POSIX sh, and the rest is plain Node, plain SQL
migrations and a plain Postgres URL, so moving to a VPS or another platform is a
`pg_dump`, a restore, and the same two commands.

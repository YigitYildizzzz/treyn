# What only you can do

Everything below needs an account in your name or a DNS record on your domain. The code on
this side is finished and tested — each section ends with the exact values to paste into
`.env`, and the connector works the moment they are there.

---

## 1. Gmail — about 20 minutes

### Create the project

1. **console.cloud.google.com** → new project, call it `treyn`.
2. **APIs & Services → Library** → search **Gmail API** → **Enable**.

### Configure the consent screen

3. **APIs & Services → OAuth consent screen**
   - User type: **External**
   - App name: `TREYN`
   - Support email and developer email: yours
   - App domain: `treyn.app`
   - Privacy policy and terms URLs: `https://treyn.app/privacy` and `/terms`
     — **these pages don't exist yet.** Google checks them during verification. Tell me and
     I'll write them.

4. **Scopes** → Add → `https://www.googleapis.com/auth/gmail.readonly`

   Google will mark this **restricted** and warn you. That warning is accurate and it is
   the single biggest schedule risk in the whole project:

   > A restricted scope needs OAuth verification **and** a CASA security assessment before
   > anyone outside your test users can connect. Months, and the assessment is paid.

5. **Test users** → add your own Gmail address.

   In testing mode you get **up to 100 test users** and it works immediately. That is
   enough to build and demo with. Publishing is a separate, much longer process — start it
   early, because nothing about it is fast.

### Create the credentials

6. **APIs & Services → Credentials → Create credentials → OAuth client ID**
   - Type: **Web application**
   - Name: `TREYN server`
   - Authorised redirect URI — **exactly this, no trailing slash**:
     ```
     http://localhost:4000/v1/connect/google/callback
     ```
     Add the production one later. The server compares this string exactly; a prefix match
     would be an open redirect, so a near-miss fails rather than "mostly works".

7. Copy the client ID and secret into `.env`:

```bash
GOOGLE_CLIENT_ID=xxxxx.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=GOCSPX-xxxxx
GOOGLE_REDIRECT_URI=http://localhost:4000/v1/connect/google/callback
APP_RETURN_URL=treyn://connect
```

Then `POST /v1/connect/google/start` returns a real authorization URL and your own mailbox
connects.

---

## 2. Inbound email — about 15 minutes plus DNS propagation

Two providers work. **Postmark** has the better inbound parsing; **Resend** is simpler if
you are already sending with them.

### Postmark

1. **postmarkapp.com** → account → **Servers → Create server** → name it `treyn`.
2. **Inbound** tab. It gives you an inbound address ending `@inbound.postmarkapp.com`.
3. **Inbound webhook URL** → your API:
   ```
   https://api.treyn.app/v1/inbound/email
   ```
   Local testing needs a tunnel (ngrok or Cloudflare Tunnel) because Postmark has to reach
   you from the internet.
4. **Inbound domain forwarding** → `in.treyn.app`
5. Postmark shows you an **MX record**. Add it to your DNS:

   | Type | Host | Value | Priority |
   |---|---|---|---|
   | MX | `in` | `inbound.postmarkapp.com` | 10 |

   Propagation is usually minutes, occasionally a day.

### Signing the webhook

Postmark does not sign inbound payloads the way our endpoint expects, so put a small
forwarder in front of it or use Postmark's basic-auth URL and adapt
`src/routes/inbound.ts`. Tell me which you prefer and I'll wire it — the verification code
is written and tested, only the provider's header names change.

```bash
INBOUND_WEBHOOK_SECRET=<openssl rand -hex 32>
INBOUND_HOURLY_LIMIT=60
```

---

## 3. What is already generated

`.env` already has working values for these. They are development secrets — generate fresh
ones for production and never commit either:

```
LOCATOR_HMAC_KEYS        booking references are HMAC'd, not hashed
SESSION_SECRET           session tokens
TOKEN_ENCRYPTION_KEYS    OAuth tokens at rest, AES-256-GCM
INBOUND_WEBHOOK_SECRET   inbound email signatures
```

Rotating `TOKEN_ENCRYPTION_KEYS` is a config change, not a migration: put the new key
first, keep the old one for reads, drop it once nothing references it.

---

## 4. Still blocked, and not by code

**Booking.com and Trip.com.** There is no consumer API to connect to. Booking's Demand API
needs a signed Managed Affiliate Partner agreement, and even then it reports on bookings
*the partner* generated — not a traveller's own history. Until somebody at Booking says in
writing that authorised access to a user's own booking history exists, there is nothing to
build against.

The question to put to them, in exactly these words:

> Does any authorised integration allow an end user to grant our application read access to
> their own booking history?

If the answer is no — which is the likely answer — the email route is the product, and it
already works.

---

## Order this actually happens in

1. Google Cloud project and credentials → **your own Gmail connects today**
2. Postmark or Resend + MX record → **forwarded email works today**
3. Google verification and CASA assessment → **start now, finishes in months**
4. Booking / Trip.com conversations → **start now, may never finish, plan without them**

<p align="center">
  <img src="docs/readme/icon.png" width="112" alt="TREYN app icon">
</p>

<h1 align="center">TREYN</h1>

<p align="center">
  <b>Book it anywhere. Keep it forever.</b><br>
  Your own travel archive. Forward a booking email, and every flight, train, bus, ferry and stay<br>
  lands on one timeline and one map, kept for life.
</p>

<p align="center">
  <img alt="iOS 18+" src="https://img.shields.io/badge/iOS-18%2B-17365E?style=flat-square&logo=apple&logoColor=white">
  <img alt="Swift 6 · SwiftUI" src="https://img.shields.io/badge/Swift_6-SwiftUI-F05138?style=flat-square&logo=swift&logoColor=white">
  <img alt="Node 24 · Hono" src="https://img.shields.io/badge/Node_24-Hono-123328?style=flat-square&logo=node.js&logoColor=white">
  <img alt="PostgreSQL" src="https://img.shields.io/badge/PostgreSQL-4169E1?style=flat-square&logo=postgresql&logoColor=white">
  <img alt="Reads bookings with Claude" src="https://img.shields.io/badge/Reads_bookings_with-Claude-A8762F?style=flat-square">
</p>

<p align="center">
  <a href="https://www.treyn.app">treyn.app</a> ·
  <a href="https://www.treyn.app/privacy">Privacy</a> ·
  <a href="https://www.treyn.app/terms">Terms</a> ·
  <a href="https://www.treyn.app/support">Support</a>
</p>

<p align="center">
  <img src="docs/readme/hero.jpg" alt="Six App Store screens: Journeys, Atlas, the membership card, a journey, Apple Wallet and the year in review">
</p>

---

## Why

Your last trip is in five different places: an airline app, a hotel confirmation, a rail booking,
a bus ticket you screenshotted, and an email you can no longer find. Six months later, the only
thing you remember for certain is that the hotel was good.

TREYN is built for the traveller who takes a train to the airport and a bus from the station.
It keeps the past, not just the next trip, and it treats a train exactly as seriously as a flight.

## How it works

| | | |
|:--|:--|:--|
| **1 · Send** | **2 · Confirm** | **3 · Collect** |
| Forward any booking confirmation to your own TREYN address, with the ticket PDF if you have one. No account to connect, no password to hand over. | TREYN reads it and shows exactly what it found, flagging anything it was unsure of. Nothing enters your archive until you approve it. | The atlas, distances by mode, your status and a yearly summary build themselves as the archive grows. |

You can also add a trip by hand: pick a city, an airport or one of 61,000 stations and ports, or
type a flight number and let TREYN fill in the rest.

## Screens

<table>
  <tr>
    <td align="center" width="33%"><img src="docs/readme/1-journeys.jpg" width="260" alt="Journeys"><br><sub><b>Journeys</b>: every trip, upcoming first</sub></td>
    <td align="center" width="33%"><img src="docs/readme/2-atlas.jpg" width="260" alt="Atlas"><br><sub><b>Atlas</b>: every place, from real bookings</sub></td>
    <td align="center" width="33%"><img src="docs/readme/3-card.jpg" width="260" alt="Membership card"><br><sub><b>Card</b>: status earned by travelling</sub></td>
  </tr>
  <tr>
    <td align="center"><img src="docs/readme/4-journey.jpg" width="260" alt="A journey"><br><sub><b>A journey</b>: real operators, numbers and times</sub></td>
    <td align="center"><img src="docs/readme/5-wallet.jpg" width="260" alt="Apple Wallet"><br><sub><b>Apple Wallet</b>: your membership, nothing else</sub></td>
    <td align="center"><img src="docs/readme/6-year.jpg" width="260" alt="Your year"><br><sub><b>Your year</b>: shareable, or a PDF book</sub></td>
  </tr>
</table>

## What's in it

- **Every mode, one timeline.** Flights, trains, buses, ferries and stays, each with its real
  operator, service number, class and seat. Times are shown in each place's own zone.
- **An atlas built from records, not check-ins.** Countries, places, nights, and great-circle
  distance broken down by mode, so a year of rail is not lost behind one long-haul flight.
- **Places that resolve.** Every airport with an IATA code, 225,000 towns and 61,000 railway
  stations, bus stations and ferry ports: "Roma Termini", "Hakata" and 北京南站 land in Rome,
  Fukuoka and Beijing.
- **Works without a signal.** The archive and your card open on a plane, in a tunnel, on a
  foreign SIM, and refresh themselves when the phone is back online.
- **A membership card in Apple Wallet** that carries your name, number and status, and never a
  room number, booking reference or address.
- **Status earned by travelling.** Passenger → Explorer → Cartographer → Archivist, from journeys
  backed by a booking. A trip you typed in yourself stays on your map but earns nothing.
- **Private by default.** No ads, no data sales, no inbox access. A booking is read by an AI model
  only after you allow it, and never used for training. Export everything as JSON, on any plan.

## Plans

| | Free | Plus | 777 |
|:--|:--:|:--:|:--:|
| Manual archive, atlas, Wallet card, JSON export | ✓ | ✓ | ✓ |
| Bookings read automatically, per month | 5 | 30 | 100 (500 in the first) |
| Filters, Calendar feed, yearly summary, card designs | | ✓ | ✓ |
| Status points | 1× | 1.5× | 2× |
| Family of up to 5, bulk history import, PDF year book | | | ✓ |
| Price | – | $2.99 / month · $24.99 / year | $9.99 / month · $77.99 / year |

Auto-renewable App Store subscriptions; prices are set per country and may differ.

## Under the hood

```mermaid
flowchart LR
  traveller([Traveller]) -- forwards a booking --> inbox["Personal import address"]
  inbox -- signed webhook --> api
  subgraph railway [Railway]
    api["API<br/>Hono on Node 24"] --> db[(PostgreSQL)]
    worker["Worker<br/>outbox queue"] --> db
  end
  worker -- reads the document --> claude["Claude<br/>Anthropic"]
  app["iOS app<br/>SwiftUI"] <--> api
  api -- signed pass --> wallet["Apple Wallet"]
  app -- StoreKit --> store["App Store"]
  store -- signed transactions --> api
  site["treyn.app<br/>Vercel"] --> api
```

A few rules the code enforces, so the archive stays something you can trust:

- **A booking is not proof of travel.** Every record carries its evidence: typed in by hand,
  backed by a document, or confirmed by the provider. Only backed travel earns status.
- **Nothing is filed unconfirmed.** Fields the reader was unsure of are shown as such, never
  silently accepted; a document that cannot be read in full does not count against your month.
- **Unknown stays unknown.** A place that cannot be located has no coordinates rather than
  `0,0`; every time keeps its wall time, its IANA zone and its UTC instant.
- **Subscription, status and credit are three separate things.** Buying a plan cannot write a
  status, and status never converts to credit.

The server's own rules, layout and security notes are in [`server/README.md`](server/README.md).

## Repository

| Path | What lives there |
|:--|:--|
| [`ios/`](ios) | The iPhone app: SwiftUI, Swift 6 with main-actor isolation, iOS 18+. No third-party packages. |
| [`server/`](server) | The API and the worker: TypeScript run directly by Node 24, Hono, `pg`, plain SQL migrations. |
| [`web/`](web) | [treyn.app](https://www.treyn.app): the landing page, privacy, terms and support. Static HTML on Vercel. |
| [`docs/`](docs) | The App Store listing, the privacy labels and the economics. |

## Running it locally

**Server** (needs Node 24+, pnpm and PostgreSQL):

```bash
cd server
pnpm install
createdb treyn_dev
cp .env.example .env      # then fill in the secrets: openssl rand -hex 32
pnpm migrate
pnpm seed                 # development data; prints a session token
pnpm dev                  # API on :4000
pnpm worker               # in another terminal
pnpm test:db              # the full suite, against the local database
```

**iOS.** Debug builds talk to `http://localhost:4000`. Build from the command line:

```bash
xcodebuild -project ios/TREYN.xcodeproj -scheme TREYN \
  -destination 'platform=iOS Simulator,name=iPhone 17 Pro' build
```

**Web:**

```bash
python3 -m http.server 4321 --directory web
```

## Shipping

| What | How |
|:--|:--|
| API and worker | Railway, one image for both, the role chosen by `TREYN_ROLE`. The API runs pending migrations on boot. Settings live in `server/.railway/railway.ts`; see [`server/DEPLOY.md`](server/DEPLOY.md). |
| Site | `vercel deploy --prod` from `web/`. |
| App | `ios/bin/upload.sh` archives, signs with an App Store Connect API key and uploads to TestFlight. The build number is the commit count, so the tree must be clean. |

## Credits

Places: [OurAirports](https://ourairports.com/data/) (public domain), [GeoNames](https://www.geonames.org)
(CC BY 4.0) and [Wikidata](https://www.wikidata.org) (CC0). Maps: Apple MapKit. Booking documents
are read with [Claude](https://www.anthropic.com/claude) by Anthropic.

---

<p align="center"><sub>© 2026 TREYN. All rights reserved. The source is published to be read, not licensed for reuse.</sub></p>

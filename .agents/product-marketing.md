# Product Marketing Context

*Last updated: 24 October 2026. V1 drafted from the site, the App Store listing, the pricing notes and
the product decisions; items marked [to confirm] are guesses waiting for the founders.*

## Product Overview
**One-liner:** Your own travel archive: forward a booking email and every flight, train, bus, ferry and
stay you take ends up on one timeline and one map, kept for life.
**What it does:** You forward booking confirmations (with the ticket PDF if there is one) to a personal
TREYN address. An AI model reads them, shows exactly what it found and flags what it was unsure of;
nothing is filed until you confirm. The archive builds an atlas, distances by mode, a yearly summary,
a membership card in Apple Wallet and a travel status earned only by travel backed by a booking.
**Product category:** Travel app / trip tracker / travel journal. The shelf people search on: "trip
tracker", "travel log", "flight log", "countries visited", "travel map", "TripIt alternative".
**Product type:** Consumer iOS app (iPhone), with a web site for marketing, terms and support.
**Business model:** Freemium subscription through the App Store.
- Free: unlimited manual archive, atlas, Wallet card, full export, 5 automatic documents a month.
- Plus: $2.99/month or $24.99/year. 30 documents a month, filters, Calendar, yearly summary, card
  designs, status points x1.5.
- 777: $9.99/month or $77.99/year ($39.99 first year on the launch offer). 100 documents a month (500
  in the first), points x2, family of up to 5, bulk history import, PDF year book, priority support.
- Unit economics: ~$0.007 per document read; 30–40 paying subscribers cover fixed costs (~$45/month).

## Target Audience
**Target users:** Frequent leisure and mixed-purpose travellers on iPhone who book across many sites
and modes — the traveller "who takes a train to the airport and a bus from the station". Beta priority:
people who mix rail, road and air. Markets: global, one English message, no country targeting (decided 25 Oct 2026).
**Decision-maker:** The traveller themselves (B2C; 777 also covers a family or couple).
**Primary use case:** Keeping a complete, trustworthy record of where you have been, without effort.
**Jobs to be done:**
- "Keep every trip I take in one place, automatically, so I never lose it."
- "Show me (and others) where I have been: countries, cities, distance, by train as well as by air."
- "Have my next trip's details open when I have no signal."
**Use cases:**
- Forwarding a booking the moment it arrives; checking the trip on the day, offline.
- Bringing years of old confirmations in at once (777 bulk import).
- Year-end: the yearly summary, the share card, the PDF year book.
- Adding a trip by hand from memory, or by flight number.

## Personas
B2C; one buyer. Working sketches [to confirm with real users]:
| Persona | Cares about | Challenge | Value we promise |
|---------|-------------|-----------|------------------|
| The rail-and-air Europe traveller | Train trips counting as much as flights | Flight-only apps ignore half their travel | Every mode on one timeline and one map |
| The country counter | Lists, maps, totals, sharing them | Manual apps are tedious and unreliable | An atlas built from real bookings, a share card |
| The organised couple / family | One place for the household's trips | Bookings spread across two inboxes | 777 for up to 5 people, one allowance |
| The privacy-minded traveller | Not handing over an inbox | Most trackers want full Gmail access | Forward only what you choose; no ads, no data sales |

## Problems & Pain Points
**Core problem:** "Your last trip is in five different places": an airline app, a hotel confirmation, a
rail booking, a screenshotted bus ticket and an email you can no longer find. Six months later you
remember only that the hotel was good.
**Why alternatives fall short:**
- Flight trackers record flights only; trains, buses, ferries and stays are invisible.
- Trip planners are about the next trip and forget the last one.
- Inbox-scanning apps ask for access to the whole mailbox.
- Manual journals and country-scratch maps depend on discipline and are not backed by anything.
**What it costs them:** Lost history, hours reconstructing trips, no reliable record of countries or
distance, documents unreachable at the gate without signal.
**Emotional tension:** The feeling that your travel happened but left no trace you own.

## Competitive Landscape
[to confirm with current pricing before using in copy]
**Direct:** TripIt — forwarding booking emails builds itineraries, but it is a planner for upcoming
trips with a business-travel feel; history is secondary and Pro is aimed at road warriors.
**Direct:** Flighty (and its Passport stats) — beautiful flight history, but flights only.
**Secondary:** Polarsteps — GPS-tracked travel journal with printed books; needs location tracking and
manual stories, not bookings.
**Secondary:** Tripsy, Wanderlog — planners; the past trip is an afterthought.
**Indirect:** "Been", scratch maps, spreadsheets, the inbox itself, airline and hotel apps.

## Differentiation
**Key differentiators:**
- Every mode: flights, trains (61,000 stations including high-speed and the Channel Tunnel), buses,
  ferries and stays on one timeline and one map.
- An archive, not a planner: built to keep the past for life; export everything as JSON on any plan.
- Nothing filed without your confirmation; uncertain fields are shown, never silently accepted.
- Private by default: forward only what you choose, no inbox access, no ads, data never sold or used to
  train AI.
- A membership card in Apple Wallet and a travel status earned only by travel backed by a booking
  (Passenger → Explorer → Cartographer → Archivist); subscription, status and credit kept apart.
**How we do it differently:** Email forwarding plus an AI reader with a human confirmation step.
**Why that's better:** Effortless like an inbox scanner, trustworthy like a ledger, private like a
notebook.
**Why customers choose us:** [to learn from the first users]

## Objections
| Objection | Response |
|-----------|----------|
| "Why pay for this?" | Free covers a lifetime manual archive and 5 automatic documents a month; paying funds the automation, never your data. Stop paying and everything stays readable and exportable. |
| "An AI reads my bookings?" | Only the bookings you forward, only after you allow it, never used for training; you confirm every record. |
| "I already have TripIt / Flighty." | They plan your next trip or track flights; TREYN keeps every mode, for life. |
| "What if TREYN shuts down?" | Full JSON export at any time, on any plan. |

**Anti-persona:** Business travellers whose company tool already owns their itinerary; people who want
live flight alerts above all; Android-only users (iPhone only today).

## Switching Dynamics
**Push:** Bookings scattered across apps and inboxes; flight-only stats; lost old trips.
**Pull:** One map of everything, built from a single forwarded email; the Wallet card; status earned by
travelling.
**Habit:** Leaving confirmations in the inbox; airline apps; doing nothing.
**Anxiety:** Privacy of bookings, AI mistakes, the effort of bringing old trips in, another subscription.

## Customer Language
**How they describe the problem:** [to collect from TestFlight testers and reviews]
- "Your last trip is in five different places." (our line)
**How they describe us:** [to collect]
**Words to use:** archive, your own, forward, keep, every mode, atlas, trip, journey, record, backed by
a booking, private by default, yours to take.
**Words to avoid:** "AI-powered" as a headline, "magic", "seamless", "revolutionary", points/miles
promises we cannot fund, anything implying partnership with an airline or hotel.
**Glossary:**
| Term | Meaning |
|------|---------|
| Archive | Everything you have confirmed, kept for life |
| Atlas | The map and totals built from the archive |
| Import address | Your personal address to forward bookings to |
| Status | Passenger, Explorer, Cartographer, Archivist; earned by booked travel in the last 12 months |
| 777 | The top plan |
| Added manually | A record you typed in; on the map, but earns no status |

## Brand Voice
**Tone:** Calm, precise, quietly confident; a well-made travel object rather than a startup.
**Style:** Plain English, specific, honest about limits ("Lines connect two points. They are not
recorded routes.").
**Personality:** Trustworthy, understated, crafted, private, a little literary ("Window Seat, Always").

## Proof Points
**Metrics:** Pre-launch. 0 on the early-access list as of 24 Oct 2026. Internal TestFlight only.
**Customers:** None yet.
**Testimonials:** None yet; collect from TestFlight testers.
**Value themes:**
| Theme | Proof |
|-------|-------|
| Every mode | 61,000 stations and ports; 225,000 towns; every airport with an IATA code |
| Trust | Confirmation step; uncertain fields flagged; document-backed status |
| Privacy | No inbox access; no ads; no AI training; JSON export |
| Craft | Apple Wallet card; atlas; PDF year book |

## Goals
**Business goal:** Launch 1.0 on the App Store; 1,000 downloads in the first 90 days (decided 25 Oct
2026). Longer term, 30–40 paying subscribers cover running costs.
**Budget:** Zero; effort only — organic social, communities, Product Hunt, the App Store page.
**Voice in public:** The two founders, telling the story of building it and their own trips.
**Conversion action:** Install → forward the first booking → confirm it (activation) → Plus or 777.
**Current metrics:** None yet; measurement (install → first record → paid) is still to be set up.

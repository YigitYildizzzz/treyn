# TREYN economics

What each plan earns, what it costs to serve, and the rules that keep the second below the
first. Decided September 2026; revisit when real usage data exists.

## Cost of reading a document

Measured on a real forwarded Turkish Airlines confirmation, priced at list rates:

| Reader | Cost per document |
|---|---|
| Claude Haiku 4.5 (default) | ~$0.005 |
| Claude Opus 5 (escalation only) | ~$0.024 |
| A document that escalates (Haiku, then Opus) | ~$0.0285 |

Haiku returned field-for-field identical output to Opus on the same document, at about a
sixth of the cost. Documents escalate to Opus only when Haiku reports low confidence on a
field the record cannot do without. **The escalation rate is not yet known** — there are too
few production imports to measure it. The planning figure below assumes 10%.

Planning figure: **~$0.007 per document**, blended.

## Revenue per plan

Apple takes 15% under the Small Business Program. In VAT storefronts (Türkiye and the EU,
about 20%), the displayed price includes VAT, which comes off before Apple's share.

| Plan | Price | Net per month (VAT storefront) | Net per month (US) |
|---|---|---|---|
| Plus, monthly | $2.99 | $2.12 | $2.54 |
| Plus, yearly | $24.99 | $1.48 | $1.77 |
| 777, monthly | $9.99 | $7.08 | $8.49 |
| 777, yearly | $77.99 | $4.60 | $5.52 |
| 777, yearly, first year on the offer | $39.99 | $2.36 | $2.83 |

App Store Connect shows exact proceeds per storefront when prices are entered. Those figures
supersede these.

## Margin at full quota

| Plan | Documents / month | API cost / month | Margin (VAT storefront) |
|---|---|---|---|
| Free | 5 | $0.035 | — |
| Plus, yearly | 30 | $0.21 | 86% |
| Plus, monthly | 30 | $0.21 | 90% |
| 777, yearly | 100 | $0.70 | 85% |
| 777, monthly | 100 | $0.70 | 90% |
| 777, yearly, first year on the offer | 100 (500 in month one) | ~$0.93 average | ~60% |

**Worst case** — every quota used, every document escalating to Opus: Plus yearly still
nets +$0.62 a month, 777 yearly +$1.75. **The API is not a risk at current prices.**

These margins hold only because the allowance is enforced. Until September 2026 it was not
on the path nearly everyone uses: forwarded email was counted but never checked, so every
plan was unlimited. A document that arrives after the allowance is used is now **held**:
stored, not read, and shown in the app with the date it will be read. Held documents are
read in arrival order at the reset, or immediately when a plan is bought. Nothing
over the allowance is read, and nothing is lost.

## Break-even

Fixed costs are estimated at $20–70 a month (Railway, Mailgun, Apple Developer, domain).
**Check the real bills** — this estimate sets the number below.

At ~$45 a month fixed, roughly **30–40 paying subscribers** cover everything.

## Partner benefits — the real risk

Status is earned by travel, so a free account can reach any tier. A benefit that costs us
money per use, given to someone paying nothing, is the one thing in this design that could
lose money at scale. A lounge visit costs on the order of $25–35 at retail; a 777 member
nets about $55 a year.

**Rule: no benefit that costs us money reaches anyone who is not paying for 777.** A family
member is on 777 without paying for it, so the rule reads "the person paying": members get
777's features and share its allowance, and nothing that costs us money per use.

| Status + plan | Airport and hotel |
|---|---|
| Cartographer + Free | Shown on the card, with an offer to activate it through Plus |
| Cartographer + Plus | Partner discounts — funded by the partner, zero cost to us |
| Cartographer + 777 | Discounts, plus one complimentary lounge visit a year |
| Archivist + 777 | All of the above, plus the year as a PDF book |

**The number of complimentary visits depends on the partner's per-visit rate.** At ~$30 a
visit, one a year keeps 777 profitable; two would not. At ~$15, two would. Set the number
when a partner contract exists, not before — and above ~$40 a visit, even one visit needs
777's price revisited.

The yearly book is a PDF made on the phone, not a printed one: it costs nothing to produce,
so it needs no margin to pay for printing and postage. It is 777-only for now, as a reason to
choose 777. If it is ever sold separately, it is a digital good and goes through in-app
purchase.

## 777 prices

Set on 30 September 2026: **$9.99 a month, $77.99 a year**. $77.77 is not an App Store
price point; between $50 and $200 the points end in .99.

- Monthly 777 costs the same per document as monthly Plus: about 10 cents. Family sharing,
  the book and the history import come on top.
- Yearly saves 35% on 777 and 30% on Plus, so the flagship yearly plan is the best deal.
- A single month of 777 nets about $7.08 in a VAT storefront. That covers a full
  500-document first month (about $3.50 of reading) with room to spare, so someone who
  subscribes for one month to import their history still pays for it.

## 777 introductory offer

Since 1 October 2026 a new 777 yearly subscriber pays **$39.99 for the first year**, then
$77.99. It is an App Store introductory offer on `tier777_yearly`. It can be ended at any
time in App Store Connect. The site does not mention it; the app will show it (phase 6),
with the renewal price next to it, as Apple requires.

- **Net in the first year:** about $28.33 in a VAT storefront and $33.99 in the US.
- **Cost at full use:** a 500-document first month (~$3.50) plus eleven months at 100
  (~$7.70), about $11.20. That leaves roughly $17 in a VAT storefront.
- **Worst case:** if every document escalated to Opus, the year would cost about $45.60,
  a loss of about $17. The escalation rate is the number to watch.
- **Partner perks:** a complimentary lounge visit (~$25–35) in an offer year turns it into
  a loss. Before paid partner perks go live, end the offer or keep offer-year subscribers
  out of perks that cost money.
- **Plus:** the first 777 year costs only $15 more than Plus yearly ($24.99), so some Plus
  buyers will move up. What decides the offer is how many renew at $77.99.

## 777 limits

Decided before these features were built, and built to them:

- **Family sharing:** up to five people join through single-use codes that expire after a
  week. The 100 documents a month are one pool for the whole family, charged to the owner,
  not 100 each. Per person, a family of five on difficult documents would lose money.
- **Bulk history import:** up to **500 documents in the first month** on 777, about $3.50 of
  reading. The month is fixed the first time an account is seen on 777, so cancelling and
  coming back does not earn a second one, and a family shares it like any other month.
  Emails forwarded as attachments are split into one import each (up to 100 per message),
  and 777's hourly inbound limit is ten times the usual one.

## When a subscription ends

Apple's notification is what normally ends a subscription. It is not the only thing: if it
never arrives (a misconfigured URL, an outage longer than Apple retries), the paid-through
date ends it after a margin — 7 days for an active subscription (covers a late renewal
notice), 28 in a billing grace period, 60 in billing retry. Before this, a missed EXPIRED
notice meant a paid plan for ever. When someone holds several entitlements, the best plan
decides, not the one that runs longest.

## Referral rewards

A granted month of Plus costs at most 30 × $0.005 ≈ $0.15 in reading. Three qualifying
referrals earn one month; referrals are capped at ten a year. The cost is negligible next to a
single converted subscriber. See `server/src/domain/referrals.ts` for the anti-fraud rules.

## What would change this

- **Escalation rate.** If far more than 10% of real documents escalate, re-measure.
- **Document upload (PDF, photos).** Not built. Scanned documents are much larger in tokens
  than forwarded email and escalate more often. Price it before shipping it.
- **A partner contract.** Sets the complimentary-visit count.
- **Actual fixed costs.** Sets the break-even.

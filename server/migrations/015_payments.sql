-- What a trip cost.
--
-- The one thing an archive can keep that nothing else will. A flight's time is on the
-- boarding pass for ever; what you paid for it is in an email you will delete, on a card
-- statement you will not keep, in a currency that will not mean the same thing in three
-- years. In Turkish lira it will not mean the same thing in three months.
--
-- Which is why the purchase date is not optional decoration. "I paid 10.000 ₺" is a fact
-- that decays; "I paid 10.000 ₺ on 1 January 2025, which was €278 then and is €218 now"
-- is one that does not. The rates in `fx_rates` are what make the difference.

-- A payment, not a price on a record.
--
-- One booking routinely covers several records: a return ticket is two flights and one
-- charge. Putting an amount on each segment would either double the cost of every return
-- or force us to split a fare we have no basis for splitting.
CREATE TABLE payments (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,

    -- Minor units in the currency's own exponent: 10000.00 ₺ is 1000000, ¥10000 is 10000.
    -- Integer rather than numeric because money that has been through a float is money
    -- nobody can reconcile.
    amount_minor  bigint,
    currency      text,
    -- The day the card was charged, which is the day whose exchange rate applies. Not the
    -- day of travel: a ticket bought in January for a September flight was paid for in
    -- January's money.
    paid_on       date,

    -- Award tickets are the norm among the people this is for. Miles are kept as miles and
    -- never valued in money: there is no true answer to "what is a mile worth", and
    -- inventing one would be exactly the kind of plausible fiction this product refuses
    -- everywhere else.
    miles         bigint,
    miles_program text,

    note          text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),

    -- A payment of nothing is not a payment.
    CONSTRAINT payments_has_value CHECK (
        (amount_minor IS NOT NULL AND currency IS NOT NULL AND paid_on IS NOT NULL)
        OR miles IS NOT NULL
    ),
    CONSTRAINT payments_amount_sane CHECK (amount_minor IS NULL OR amount_minor >= 0),
    CONSTRAINT payments_miles_sane  CHECK (miles IS NULL OR miles >= 0),
    CONSTRAINT payments_currency_shape CHECK (currency IS NULL OR currency ~ '^[A-Z]{3}$')
);
CREATE INDEX payments_owner_idx ON payments (owner_id, paid_on DESC);

-- Which records a payment covers.
CREATE TABLE payment_allocations (
    payment_id  uuid NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
    entity_type text NOT NULL,          -- 'segment' | 'stay'
    entity_id   uuid NOT NULL,
    PRIMARY KEY (payment_id, entity_type, entity_id)
);
-- "What did this record cost" is the question the app asks most.
CREATE INDEX payment_allocations_entity_idx ON payment_allocations (entity_type, entity_id);

-- Daily reference rates, from the European Central Bank.
--
-- Public, free, no key, published every TARGET business day since 1999. Everything is
-- quoted against the euro, so a cross rate is two lookups and a division.
--
-- A past day's rate never changes, so this table is written once and read for ever: no
-- external call happens while anybody is looking at a screen.
CREATE TABLE fx_rates (
    day      date NOT NULL,
    currency text NOT NULL,
    -- Units of `currency` per 1 EUR, exactly as the ECB publishes it.
    rate     numeric(20, 8) NOT NULL,
    PRIMARY KEY (day, currency),
    CONSTRAINT fx_rates_positive CHECK (rate > 0)
);
-- The lookup is always "this currency, on or before this day" — the ECB does not publish
-- at weekends, so a Saturday purchase resolves to Friday's rate.
CREATE INDEX fx_rates_currency_day_idx ON fx_rates (currency, day DESC);

-- How you travelled, not just where.
--
-- Every one of these is printed on the booking and lost the moment the email is deleted.
-- Which cabin, which fare, which room, which actual aircraft — none of it is recoverable
-- later from anywhere, which is precisely the test for whether something belongs in an
-- archive rather than in an app that just shows you your next flight.

-- Normalised, because documents say "ECONOMY", "Ekonomi", "Coach" and "2. Mevki" for a
-- handful of ideas, and a question like "how many business class flights did I take" is
-- unanswerable over free text.
CREATE TYPE cabin_class AS ENUM (
    'economy', 'premium_economy', 'business', 'first', 'sleeper', 'standard'
);

ALTER TABLE segments
    ADD COLUMN cabin_class cabin_class,
    -- The operator's own wording, kept beside the normalised value rather than instead of
    -- it. "EcoFly" is a fact about the ticket that no enum should flatten away.
    ADD COLUMN fare_brand text,
    -- The aircraft itself: TC-JJE, not TK1343. The flight number is the route; the
    -- registration is the machine, and it differs every time you fly the same route.
    ADD COLUMN aircraft_registration text;

-- A stay's equivalent. Free text on purpose: "King Suite", "Standard Double" and
-- "Deluxe Sea View" are marketing, not a taxonomy, and normalising them would invent
-- distinctions the hotel did not make.
ALTER TABLE stays ADD COLUMN room_type text;

-- Pairs of trips the person said are not one trip.
--
-- An outbound flight and the flight home, forwarded in two emails a week apart, file as
-- two journeys: nothing joins records that far apart on its own, because two separate
-- trips to the same city are just as likely. So the app asks "same trip?" — and a "no"
-- has to be remembered, or the question comes back at every open.
CREATE TABLE journey_merge_dismissals (
    owner_id   uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    first_id   uuid NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
    second_id  uuid NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (first_id, second_id)
);

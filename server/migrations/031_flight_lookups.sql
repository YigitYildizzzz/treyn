-- Looking a flight up by its number, and an aircraft by its registration.
--
-- What an outside flight-data service answered, kept so the same question is asked of it
-- once: a past flight's schedule does not change, and the service is paid per call.
CREATE TABLE flight_data_cache (
    key        text PRIMARY KEY,
    body       jsonb,
    fetched_at timestamptz NOT NULL DEFAULT now()
);

-- Each call made to that service, and for whom: what keeps one person, or everybody
-- together, inside the plan's monthly allowance.
CREATE TABLE flight_lookups (
    id       bigserial PRIMARY KEY,
    user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    asked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX flight_lookups_user_idx ON flight_lookups (user_id, asked_at);
CREATE INDEX flight_lookups_month_idx ON flight_lookups (asked_at);

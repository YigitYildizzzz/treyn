-- TREYN core schema
--
-- Three disciplines from the white papers are enforced here rather than in application
-- code, because application code drifts and a schema does not:
--
--   1. A reservation is not proof of travel. `reservations` records what a document said;
--      `segments`/`stays` record the journey; `evidence_level` says how well-backed each
--      claim is. Nothing promotes one into the other implicitly.
--   2. Planned and actual are separate columns. Collapsing them is how a travel app starts
--      lying about durations and delays.
--   3. Subscription entitlement, travel status and spendable credit are three separate
--      records with three separate lifecycles. A loyalty programme that blends them ends
--      up owing money it never agreed to.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ---------------------------------------------------------------- enums

CREATE TYPE transport_mode   AS ENUM ('flight', 'train', 'bus', 'ferry', 'stay');
CREATE TYPE evidence_level   AS ENUM ('self_reported', 'document_supported', 'provider_confirmed');
CREATE TYPE import_source    AS ENUM ('manual', 'document', 'forwarded_email', 'connected_account');
CREATE TYPE import_state     AS ENUM ('received', 'scanning', 'extracting', 'draft_ready',
                                      'confirmed', 'rejected', 'failed');
CREATE TYPE reservation_status AS ENUM ('active', 'changed', 'cancelled', 'unknown');

-- Connector states. `available` is only ever set once a provider's authorised integration
-- has been verified end to end — listing a provider must never imply a working connection.
CREATE TYPE connection_state AS ENUM ('unavailable', 'awaiting_partner_access', 'available',
                                      'authorizing', 'initial_sync', 'connected',
                                      'action_required', 'revoked');

CREATE TYPE entitlement_state AS ENUM ('active', 'grace_period', 'billing_retry',
                                       'expired', 'refunded', 'revoked');

-- ---------------------------------------------------------------- identity

CREATE TABLE users (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email          text UNIQUE NOT NULL,
    display_name   text,
    locale         text NOT NULL DEFAULT 'en',
    home_timezone  text NOT NULL DEFAULT 'UTC',
    -- The per-user inbound address. Unpredictable and rotatable: if it leaks it becomes a
    -- spam funnel straight into someone's archive.
    import_address text UNIQUE NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    deleted_at     timestamptz
);

CREATE TABLE sessions (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    revoked_at timestamptz
);
CREATE INDEX sessions_user_idx ON sessions (user_id) WHERE revoked_at IS NULL;

-- ---------------------------------------------------------------- connectors

CREATE TABLE source_connections (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider      text NOT NULL,
    state         connection_state NOT NULL DEFAULT 'unavailable',
    scopes        text[] NOT NULL DEFAULT '{}',
    -- A reference into the secret store. The token itself never lands in this database,
    -- and a provider password never reaches us at all.
    token_ref     text,
    account_label text,
    last_synced_at timestamptz,
    sync_cursor   text,
    created_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, provider)
);

-- ---------------------------------------------------------------- documents

CREATE TABLE documents (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    object_key     text NOT NULL,
    content_hash   text NOT NULL,
    media_type     text NOT NULL,
    byte_size      bigint NOT NULL,
    page_count     int,
    original_name  text,
    -- Raw uploads are deleted on this date unless the user asked to keep them. Retention
    -- is a column, not a cron-job convention, so it can be audited.
    retention_until timestamptz,
    keep_forever   boolean NOT NULL DEFAULT false,
    created_at     timestamptz NOT NULL DEFAULT now(),
    deleted_at     timestamptz
);
CREATE INDEX documents_owner_idx ON documents (owner_id) WHERE deleted_at IS NULL;
CREATE INDEX documents_retention_idx ON documents (retention_until)
    WHERE deleted_at IS NULL AND keep_forever = false;
-- The same file uploaded twice is one document, so a re-send never costs a second quota unit.
CREATE UNIQUE INDEX documents_owner_hash_idx ON documents (owner_id, content_hash)
    WHERE deleted_at IS NULL;

-- ---------------------------------------------------------------- import pipeline

CREATE TABLE import_jobs (
    id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    source          import_source NOT NULL,
    source_connection_id uuid REFERENCES source_connections(id) ON DELETE SET NULL,
    document_id     uuid REFERENCES documents(id) ON DELETE SET NULL,
    state           import_state NOT NULL DEFAULT 'received',
    parser_version  text,
    -- The draft the parser produced, before the user has confirmed anything.
    draft           jsonb,
    error_code      text,
    error_detail    text,
    -- Quota is charged once, on acceptance — never on a failure or a retry.
    quota_charged   boolean NOT NULL DEFAULT false,
    idempotency_key text NOT NULL,
    attempts        int NOT NULL DEFAULT 0,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, idempotency_key)
);
CREATE INDEX import_jobs_user_state_idx ON import_jobs (user_id, state);

-- ---------------------------------------------------------------- travel records

CREATE TABLE reservations (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider     text NOT NULL,
    -- Booking references are low-entropy, so a plain hash is not protection. This is an
    -- HMAC under a server-held key: matchable, not reversible by whoever reads the table.
    locator_hmac text,
    status       reservation_status NOT NULL DEFAULT 'active',
    booked_at    timestamptz,
    total_minor  bigint,          -- money in the currency's minor unit, never a float
    currency     char(3),
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reservations_locator_idx ON reservations (owner_id, locator_hmac)
    WHERE locator_hmac IS NOT NULL;

CREATE TABLE journeys (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title       text NOT NULL,
    note        text,
    -- Private by default. Sharing is always an explicit act.
    share_token text UNIQUE,
    created_at  timestamptz NOT NULL DEFAULT now(),
    deleted_at  timestamptz
);
CREATE INDEX journeys_owner_idx ON journeys (owner_id) WHERE deleted_at IS NULL;

CREATE TABLE places (
    id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    city       text NOT NULL,
    code       text,
    country    text NOT NULL,
    latitude   double precision NOT NULL,
    longitude  double precision NOT NULL
);
CREATE UNIQUE INDEX places_code_idx ON places (code) WHERE code IS NOT NULL;

CREATE TABLE segments (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    journey_id     uuid REFERENCES journeys(id) ON DELETE SET NULL,
    reservation_id uuid REFERENCES reservations(id) ON DELETE SET NULL,
    import_job_id  uuid REFERENCES import_jobs(id) ON DELETE SET NULL,
    mode           transport_mode NOT NULL,
    origin_id      uuid NOT NULL REFERENCES places(id),
    destination_id uuid NOT NULL REFERENCES places(id),

    -- Planned and actual are separate, and each timed field keeps the source's own local
    -- wall time and zone alongside the UTC instant. A midnight departure across a DST
    -- boundary is only correct if all three are kept.
    scheduled_departure      timestamptz NOT NULL,
    scheduled_departure_local timestamp NOT NULL,
    departure_timezone       text NOT NULL,
    scheduled_arrival        timestamptz NOT NULL,
    scheduled_arrival_local  timestamp NOT NULL,
    arrival_timezone         text NOT NULL,
    actual_departure         timestamptz,
    actual_arrival           timestamptz,

    carrier        text,
    service_code   text,
    evidence       evidence_level NOT NULL DEFAULT 'self_reported',
    source         import_source NOT NULL DEFAULT 'manual',
    created_at     timestamptz NOT NULL DEFAULT now(),
    deleted_at     timestamptz,

    CONSTRAINT segments_arrival_after_departure
        CHECK (scheduled_arrival >= scheduled_departure)
);
CREATE INDEX segments_owner_time_idx ON segments (owner_id, scheduled_departure)
    WHERE deleted_at IS NULL;
CREATE INDEX segments_journey_idx ON segments (journey_id) WHERE deleted_at IS NULL;

CREATE TABLE stays (
    id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    journey_id     uuid REFERENCES journeys(id) ON DELETE SET NULL,
    reservation_id uuid REFERENCES reservations(id) ON DELETE SET NULL,
    import_job_id  uuid REFERENCES import_jobs(id) ON DELETE SET NULL,
    property       text NOT NULL,
    place_id       uuid NOT NULL REFERENCES places(id),
    -- Calendar dates, not instants: a hotel check-in has no meaningful UTC moment, and
    -- inventing one is what puts the hotel above the flight that brought you to the city.
    check_in       date NOT NULL,
    check_out      date NOT NULL,
    evidence       evidence_level NOT NULL DEFAULT 'self_reported',
    source         import_source NOT NULL DEFAULT 'manual',
    created_at     timestamptz NOT NULL DEFAULT now(),
    deleted_at     timestamptz,

    CONSTRAINT stays_checkout_after_checkin CHECK (check_out >= check_in)
);
CREATE INDEX stays_owner_time_idx ON stays (owner_id, check_in) WHERE deleted_at IS NULL;
CREATE INDEX stays_journey_idx ON stays (journey_id) WHERE deleted_at IS NULL;

CREATE TABLE participants (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    journey_id   uuid NOT NULL REFERENCES journeys(id) ON DELETE CASCADE,
    person_ref   text NOT NULL,
    role         text NOT NULL DEFAULT 'traveller',
    -- The person who booked is not always the person who travelled, and we never publish
    -- a co-traveller's name without their say-so.
    consent_state text NOT NULL DEFAULT 'unknown'
);

-- Field-level provenance: which field, from where, how confident, reviewed by whom and when.
-- This is what lets the app flag exactly two fields on a draft instead of the whole record.
CREATE TABLE field_evidence (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    entity_type text NOT NULL,
    entity_id   uuid NOT NULL,
    field       text NOT NULL,
    source      import_source NOT NULL,
    confidence  real NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
    reviewed_at timestamptz,
    document_id uuid REFERENCES documents(id) ON DELETE SET NULL,
    UNIQUE (entity_type, entity_id, field)
);

-- ---------------------------------------------------------------- membership

CREATE TABLE entitlements (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    store       text NOT NULL,              -- 'apple' | 'google'
    product_id  text NOT NULL,
    state       entitlement_state NOT NULL,
    valid_until timestamptz,
    -- The store's transaction id, unique so a replayed webhook cannot grant a second term.
    transaction_id text NOT NULL UNIQUE,
    updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX entitlements_user_idx ON entitlements (user_id, state);

-- Earned travel status. Separate from entitlements on purpose: buying a plan must never
-- write a row here.
CREATE TABLE membership_events (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_type   text NOT NULL,
    source_event_id text NOT NULL,
    rule_version text NOT NULL,
    points       int NOT NULL DEFAULT 0,
    evidence_snapshot jsonb,
    awarded_at   timestamptz NOT NULL DEFAULT now(),
    -- The same underlying event cannot be awarded twice under the same rule family.
    UNIQUE (user_id, source_event_id, rule_version)
);

-- Spendable credit, as an append-only ledger. Corrections are reversing entries, never
-- deletions, so the balance is always reconstructible.
CREATE TABLE credit_entries (
    id           bigserial PRIMARY KEY,
    user_id      uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    delta_minor  bigint NOT NULL,
    currency     char(3) NOT NULL DEFAULT 'EUR',
    reason       text NOT NULL,
    reference_id text,
    funding_ref  text,
    created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX credit_entries_user_idx ON credit_entries (user_id, created_at);

CREATE TABLE wallet_passes (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform    text NOT NULL,
    external_id text NOT NULL,
    revision    int NOT NULL DEFAULT 1,
    state       text NOT NULL DEFAULT 'active',
    updated_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (platform, external_id)
);

-- ---------------------------------------------------------------- quota

CREATE TABLE quota_usage (
    user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    period_start date NOT NULL,
    used        int NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, period_start)
);

-- ---------------------------------------------------------------- outbox

-- Domain events are written in the same transaction as the data change, so a worker
-- crash can never lose an event or apply a side effect that the data change rolled back.
-- Delivery is at-least-once; handlers must be idempotent.
CREATE TABLE outbox (
    id             bigserial PRIMARY KEY,
    aggregate_id   uuid NOT NULL,
    event_type     text NOT NULL,
    schema_version int NOT NULL DEFAULT 1,
    payload        jsonb NOT NULL,
    correlation_id uuid,
    occurred_at    timestamptz NOT NULL DEFAULT now(),
    processed_at   timestamptz,
    attempts       int NOT NULL DEFAULT 0,
    last_error     text
);
CREATE INDEX outbox_pending_idx ON outbox (occurred_at) WHERE processed_at IS NULL;

-- ---------------------------------------------------------------- deletion tombstones

-- A restored backup must not resurrect a record the user deleted. Tombstones outlive the
-- rows they describe and are replayed after any restore.
CREATE TABLE deletion_tombstones (
    id          bigserial PRIMARY KEY,
    entity_type text NOT NULL,
    entity_id   uuid NOT NULL,
    user_id     uuid,
    deleted_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (entity_type, entity_id)
);

COMMIT;

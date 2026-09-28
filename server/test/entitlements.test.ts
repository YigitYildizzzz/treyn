import { test } from "node:test";
import assert from "node:assert/strict";
import {
  apply,
  appleStore,
  grantsAccess,
  isLive,
  isTerminal,
  LAPSE_ALLOWANCE_DAYS,
  SANDBOX_STORE,
  type EntitlementSnapshot,
  type StoreEvent,
} from "../src/billing/entitlements.ts";
import { effectiveEntitlement } from "../src/auth.ts";
import { REFERRAL_STORE } from "../src/domain/referrals.ts";

const at = (iso: string) => new Date(iso);

const event = (over: Partial<StoreEvent> = {}): StoreEvent => ({
  type: "DID_RENEW",
  subtype: null,
  occurredAt: at("2026-09-14T10:00:00Z"),
  productId: "plus_monthly",
  transactionId: "2000000512345678",
  originalTransactionId: "2000000512345678",
  expiresAt: at("2026-10-14T10:00:00Z"),
  ...over,
});

const snapshot = (over: Partial<EntitlementSnapshot> = {}): EntitlementSnapshot => ({
  state: "active",
  productId: "plus_monthly",
  validUntil: at("2026-10-14T10:00:00Z"),
  lastEventAt: at("2026-09-14T10:00:00Z"),
  ...over,
});

// ---------------------------------------------------------------- basics

test("the first event creates the entitlement", () => {
  const { next } = apply(null, event({ type: "SUBSCRIBED" }));
  assert.equal(next?.state, "active");
  assert.equal(next?.productId, "plus_monthly");
});

test("a renewal extends the period", () => {
  const { next } = apply(
    snapshot(),
    event({
      type: "DID_RENEW",
      occurredAt: at("2026-10-14T10:00:00Z"),
      expiresAt: at("2026-11-14T10:00:00Z"),
    }),
  );
  assert.equal(next?.state, "active");
  assert.equal(next?.validUntil?.toISOString(), "2026-11-14T10:00:00.000Z");
});

// ---------------------------------------------------------------- ordering

test("an event that arrives late but happened earlier is ignored", () => {
  // Webhooks do not arrive in order. Applying an older event over a newer one would take
  // a renewed subscriber back to the state they were in last month.
  const current = snapshot({
    state: "active",
    validUntil: at("2026-11-14T10:00:00Z"),
    lastEventAt: at("2026-10-14T10:00:00Z"),
  });

  const { next, reason } = apply(
    current,
    event({ type: "DID_FAIL_TO_RENEW", occurredAt: at("2026-09-20T10:00:00Z") }),
  );

  assert.equal(next, null);
  assert.match(reason, /older/);
});

test("a duplicate delivery of the same event is harmless", () => {
  const current = snapshot();
  const { next } = apply(current, event({ occurredAt: current.lastEventAt! }));
  assert.equal(next?.state, "active", "recomputing the same state is fine");
});

// ---------------------------------------------------------------- terminal states

test("a refund cannot be undone by a renewal that arrives afterwards", () => {
  // The refund is a decision about money. A renewal event that was queued behind it must
  // not put the user back on a paid plan they no longer paid for.
  const refunded = snapshot({ state: "refunded", lastEventAt: at("2026-10-01T10:00:00Z") });

  const { next, reason } = apply(
    refunded,
    event({ type: "DID_RENEW", occurredAt: at("2026-10-02T10:00:00Z") }),
  );

  assert.equal(next, null);
  assert.match(reason, /terminal/);
});

test("a revocation is terminal too", () => {
  const revoked = snapshot({ state: "revoked", lastEventAt: at("2026-10-01T10:00:00Z") });
  const { next } = apply(revoked, event({ type: "SUBSCRIBED", occurredAt: at("2026-10-05T10:00:00Z") }));
  assert.equal(next, null);
});

test("a refund can still follow a revocation", () => {
  // One terminal state may replace another — both are money decisions and the later one wins.
  const revoked = snapshot({ state: "revoked", lastEventAt: at("2026-10-01T10:00:00Z") });
  const { next } = apply(revoked, event({ type: "REFUND", occurredAt: at("2026-10-03T10:00:00Z") }));
  assert.equal(next?.state, "refunded");
});

// ---------------------------------------------------------------- cancellation

test("turning auto-renew off does not end the subscription they already paid for", () => {
  // The single most common way to get this wrong: treating a cancellation as an expiry
  // and cutting off service the user is still owed.
  const current = snapshot({ validUntil: at("2026-11-14T10:00:00Z") });
  const { next } = apply(
    current,
    event({
      type: "DID_CHANGE_RENEWAL_STATUS",
      subtype: "AUTO_RENEW_DISABLED",
      occurredAt: at("2026-10-20T10:00:00Z"),
    }),
  );

  assert.equal(next, null, "nothing changes");
  assert.ok(isLive(current, at("2026-11-01T00:00:00Z")), "still live until the period ends");
  // Apple's EXPIRED at the end of the period is what ends it on the day. Were that lost,
  // the date ends it anyway once the allowance for a late notification has run out.
  assert.ok(!isLive(current, at("2026-11-22T00:00:00Z")), "and not once the allowance is gone");
});

// ---------------------------------------------------------------- payment trouble

test("a failed payment in grace keeps access", () => {
  const { next } = apply(
    snapshot(),
    event({
      type: "DID_FAIL_TO_RENEW",
      subtype: "GRACE_PERIOD",
      occurredAt: at("2026-10-14T10:00:00Z"),
    }),
  );
  assert.equal(next?.state, "grace_period");
  assert.ok(grantsAccess(next!.state));
});

test("billing retry keeps access too", () => {
  // Apple retries for weeks. Locking someone out over an expired card loses a customer
  // who would mostly have fixed it.
  const { next } = apply(
    snapshot(),
    event({ type: "DID_FAIL_TO_RENEW", subtype: null, occurredAt: at("2026-10-14T10:00:00Z") }),
  );
  assert.equal(next?.state, "billing_retry");
  assert.ok(grantsAccess(next!.state));
});

test("a grace period that runs out is billing retry, not an expiry", () => {
  // Apple goes on retrying after the grace period. Reading this as unhandled left the row
  // saying grace_period, which is a fact about a period that had already ended.
  const { next } = apply(
    snapshot({ state: "grace_period" }),
    event({ type: "GRACE_PERIOD_EXPIRED", occurredAt: at("2026-10-30T10:00:00Z") }),
  );
  assert.equal(next?.state, "billing_retry");
});

test("expiry ends access", () => {
  const { next } = apply(snapshot(), event({ type: "EXPIRED", occurredAt: at("2026-10-15T10:00:00Z") }));
  assert.equal(next?.state, "expired");
  assert.ok(!grantsAccess(next!.state));
});

// ---------------------------------------------------------------- liveness

test("an active row whose period has passed is not live", () => {
  // A missed webhook leaves a stale `active` row. Reading the state alone would hand out
  // free service indefinitely; checking the date is what closes that.
  const stale = snapshot({ state: "active", validUntil: at("2026-10-14T10:00:00Z") });
  assert.ok(!isLive(stale, at("2026-12-01T00:00:00Z")));
  assert.ok(isLive(stale, at("2026-10-01T00:00:00Z")));
});

test("a lapsed subscription is honoured for its allowance, and not a day longer", () => {
  const validUntil = at("2026-10-14T10:00:00Z");
  const day = 86_400_000;
  for (const [state, days] of Object.entries(LAPSE_ALLOWANCE_DAYS)) {
    const entry = { state: state as keyof typeof LAPSE_ALLOWANCE_DAYS, validUntil };
    const edge = validUntil.getTime() + days * day;
    assert.ok(isLive(entry, new Date(edge - 3_600_000)), `${state}: live an hour before the allowance ends`);
    assert.ok(!isLive(entry, new Date(edge + 3_600_000)), `${state}: over an hour after`);
  }
});

test("a renewal heard late does not downgrade somebody who paid", () => {
  // Renewed on time, notification still in Apple's retry queue two days later.
  const renewedButUnheard = snapshot({ state: "active", validUntil: at("2026-10-14T10:00:00Z") });
  assert.ok(isLive(renewedButUnheard, at("2026-10-16T10:00:00Z")));
});

test("a month we granted ourselves ends on its date exactly", () => {
  // No webhook is coming for it and nobody paid for it, so there is no late notification
  // to wait for and no allowance to give.
  const grant = { state: "active" as const, validUntil: at("2026-10-14T10:00:00Z"), store: REFERRAL_STORE };
  assert.ok(isLive(grant, at("2026-10-14T09:00:00Z")));
  assert.ok(!isLive(grant, at("2026-10-14T11:00:00Z")));
  assert.ok(!isLive({ ...grant, validUntil: null }), "and one with no date never counted");
});

test("a sandbox purchase ends on its date, and a real one gets its grace", () => {
  // App Review and TestFlight buy in the sandbox against the live server. Nobody paid, so
  // there is no late renewal to protect — without this, every tap of "Subscribe" in a
  // TestFlight build was a free week of the plan.
  assert.equal(appleStore("Sandbox"), SANDBOX_STORE);
  assert.equal(appleStore("Production"), "apple");
  assert.equal(appleStore(undefined), "apple");

  const lapsedAnHourAgo = { state: "active" as const, validUntil: at("2026-10-14T10:00:00Z") };
  const later = at("2026-10-14T11:00:00Z");
  assert.ok(!isLive({ ...lapsedAnHourAgo, store: SANDBOX_STORE }, later));
  assert.ok(isLive({ ...lapsedAnHourAgo, store: "apple" }, later));
});

test("an entitlement with no end date is live while its state grants access", () => {
  assert.ok(isLive(snapshot({ validUntil: null })));
  assert.ok(!isLive(snapshot({ state: "expired", validUntil: null })));
});

test("terminal and granting sets do not overlap", () => {
  for (const state of ["refunded", "revoked"] as const) {
    assert.ok(isTerminal(state));
    assert.ok(!grantsAccess(state), `${state} must never grant access`);
  }
});

test("an unknown event type changes nothing rather than guessing", () => {
  const { next, reason } = apply(snapshot(), event({ type: "SOME_FUTURE_EVENT" }));
  assert.equal(next, null);
  assert.match(reason, /unhandled/);
});

// ---------------------------------------------------------------- which one decides the plan

test("the better plan decides, not the one that runs longer", () => {
  // A 777 member who also earned a month of Plus. Their 777 renews in a fortnight, the
  // Plus month runs a month: ordering by end date made them a Plus member for two weeks.
  const tier777 = { product_id: "tier777_yearly", store: "apple", valid_until: "2026-10-08T10:00:00Z" };
  const referral = { product_id: "plus_referral", store: REFERRAL_STORE, valid_until: "2026-10-24T10:00:00Z" };
  assert.equal(effectiveEntitlement([referral, tier777]), tier777);
  assert.equal(effectiveEntitlement([tier777, referral]), tier777, "whatever order they arrive in");
});

test("between two of the same plan, the later end date says when it renews", () => {
  const paid = { product_id: "plus_yearly", store: "apple", valid_until: new Date("2027-03-01T00:00:00Z") };
  const earned = { product_id: "plus_referral", store: REFERRAL_STORE, valid_until: new Date("2026-11-01T00:00:00Z") };
  assert.equal(effectiveEntitlement([earned, paid]), paid);
  const open = { product_id: "plus_monthly", store: "apple", valid_until: null };
  assert.equal(effectiveEntitlement([paid, open]), open, "no end date runs longest");
});

test("nothing live is no plan, and an unknown product never outranks a real one", () => {
  assert.equal(effectiveEntitlement([]), null);
  const unknown = { product_id: "something_new", store: "apple", valid_until: "2030-01-01T00:00:00Z" };
  const plus = { product_id: "plus_monthly", store: "apple", valid_until: "2026-10-01T00:00:00Z" };
  assert.equal(effectiveEntitlement([unknown, plus]), plus);
});

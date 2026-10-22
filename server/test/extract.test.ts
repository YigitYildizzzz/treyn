import { test } from "node:test";
import assert from "node:assert/strict";
import { isLocalDate, isLocalDateTime, needsStrongerReader, sanitise, type ExtractionResult } from "../src/ingest/extract.ts";

const record = (over: Partial<ExtractionResult["records"][number]> = {}) => ({
  kind: "segment" as const,
  mode: "train" as const,
  origin_city: "Milan",
  origin_code: "MXP",
  destination_city: "Zurich",
  destination_code: "ZRH",
  departure_local: "2026-11-03T08:23",
  arrival_local: "2026-11-03T11:40",
  property: null,
  check_in: null,
  check_out: null,
  carrier: "Trenitalia",
  service_code: "EC 314",
  booking_reference: null,
  traveller_name: null,
  cabin_class: "unknown" as const,
  fare_brand: "",
  aircraft_registration: "",
  room_type: "",
  seat: "",
  coach: "",
  seat_position: "unknown" as const,
  low_confidence_fields: [],
  ...over,
});

const result = (
  records: ExtractionResult["records"],
  over: Partial<ExtractionResult> = {},
): ExtractionResult => ({
  records,
  document_language: "en",
  contains_instruction_like_text: false,
  total_amount: "",
  total_currency: "",
  purchase_date: "",
  ...over,
});

test("a clean record passes through untouched", () => {
  const out = sanitise(result([record()]));
  assert.equal(out.records[0]!.departure_local, "2026-11-03T08:23");
  assert.deepEqual(out.records[0]!.low_confidence_fields, []);
});

test("a date that does not exist is dropped and flagged, never kept", () => {
  // 2026-02-30 passes a naive regex. Keeping it would put an impossible day in the archive.
  const out = sanitise(result([record({ departure_local: "2026-02-30T08:23" })]));
  assert.equal(out.records[0]!.departure_local, null);
  assert.ok(out.records[0]!.low_confidence_fields.includes("departure_local"));
});

test("a malformed time is dropped rather than guessed at", () => {
  const out = sanitise(result([record({ arrival_local: "tomorrow morning" })]));
  assert.equal(out.records[0]!.arrival_local, null);
  assert.ok(out.records[0]!.low_confidence_fields.includes("arrival_local"));
});

test("an arrival before its departure flags both, because we cannot tell which is wrong", () => {
  const out = sanitise(
    result([record({ departure_local: "2026-11-03T11:40", arrival_local: "2026-11-03T08:23" })]),
  );
  const flagged = out.records[0]!.low_confidence_fields;
  assert.ok(flagged.includes("departure_local"));
  assert.ok(flagged.includes("arrival_local"));
  // Neither value is discarded — the user decides which one the document really said.
  assert.equal(out.records[0]!.departure_local, "2026-11-03T11:40");
});

test("a checkout before its check-in flags both", () => {
  const out = sanitise(
    result([
      record({
        kind: "stay",
        mode: "stay",
        check_in: "2026-11-05",
        check_out: "2026-11-02",
        departure_local: null,
        arrival_local: null,
      }),
    ]),
  );
  const flagged = out.records[0]!.low_confidence_fields;
  assert.ok(flagged.includes("check_in"));
  assert.ok(flagged.includes("check_out"));
});

test("a stay is always mode 'stay'", () => {
  const out = sanitise(
    result([record({ kind: "stay", mode: null, departure_local: null, arrival_local: null })]),
  );
  assert.equal(out.records[0]!.mode, "stay");
});

test("a segment cannot be mode 'stay'", () => {
  const out = sanitise(result([record({ kind: "segment", mode: "stay" })]));
  assert.equal(out.records[0]!.mode, null);
  assert.ok(out.records[0]!.low_confidence_fields.includes("mode"));
});

test("flags the model reported are preserved alongside ours", () => {
  const out = sanitise(
    result([record({ departure_local: "not a time", low_confidence_fields: ["carrier"] })]),
  );
  const flagged = out.records[0]!.low_confidence_fields;
  assert.ok(flagged.includes("carrier"), "the model's own doubt must survive");
  assert.ok(flagged.includes("departure_local"));
});

test("date and datetime validators reject what a regex alone would accept", () => {
  assert.ok(isLocalDate("2026-11-03"));
  assert.ok(!isLocalDate("2026-02-30"));
  assert.ok(!isLocalDate("2026-13-01"));
  assert.ok(!isLocalDate("2026-11-3"));

  assert.ok(isLocalDateTime("2026-11-03T08:23"));
  assert.ok(isLocalDateTime("2026-11-03T00:00"));
  assert.ok(!isLocalDateTime("2026-11-03T24:00"));
  assert.ok(!isLocalDateTime("2026-11-03T08:60"));
  assert.ok(!isLocalDateTime("2026-11-03"));
  assert.ok(!isLocalDateTime("2026-11-03T08:23:45"));
});

// ---------------------------------------------------------------- the booking total

test("a readable total survives", () => {
  const out = sanitise(result([record()], {
    total_amount: "10000.00", total_currency: "try", purchase_date: "2025-01-02",
  }));
  assert.equal(out.total_amount, "10000.00");
  assert.equal(out.total_currency, "TRY");
  assert.equal(out.purchase_date, "2025-01-02");
});

test("an amount with a symbol or a separator is not a number", () => {
  // Better blank than nearly right: somebody will type into a blank, and will not
  // re-check a figure that already looks plausible.
  for (const amount of ["10.000,00", "₺10000", "10 000", "about 10000", "-5"]) {
    const out = sanitise(result([record()], {
      total_amount: amount, total_currency: "TRY", purchase_date: "2025-01-02",
    }));
    assert.equal(out.total_amount, null, `${amount} should not have been accepted`);
  }
});

test("a total with no currency is dropped, not kept as a bare number", () => {
  const out = sanitise(result([record()], {
    total_amount: "10000.00", total_currency: "", purchase_date: "2025-01-02",
  }));
  // An amount we cannot name a currency for cannot be converted, which is the only
  // reason for keeping it at all.
  assert.equal(out.total_amount, null);
});

test("a total with no purchase date is dropped", () => {
  const out = sanitise(result([record()], {
    total_amount: "10000.00", total_currency: "TRY", purchase_date: "",
  }));
  // Without the day it was paid there is no rate to price it against, and pricing it at
  // today's would be the exact error this feature exists to avoid.
  assert.equal(out.total_amount, null);
});

test("a purchase date in the future is a misread travel date", () => {
  const out = sanitise(result([record()], {
    total_amount: "10000.00", total_currency: "TRY", purchase_date: "2099-01-02",
  }));
  assert.equal(out.purchase_date, null);
});

test("a hotel read without its town goes to the stronger reader", () => {
  const stay = (over: Partial<ExtractionResult["records"][number]> = {}) => record({
    kind: "stay", mode: "stay", origin_city: null, origin_code: null,
    destination_city: null, destination_code: null, departure_local: null, arrival_local: null,
    property: "Kelebek Special Cave Hotel", check_in: "2026-11-03", check_out: "2026-11-05",
    ...over,
  });
  assert.equal(needsStrongerReader(result([stay()])), true, "no town: filed nowhere");
  assert.equal(needsStrongerReader(result([stay({ destination_city: "Göreme" })])), false);
});

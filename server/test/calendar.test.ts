import { test } from "node:test";
import assert from "node:assert/strict";
import { addYears, escapeText, flashbacks, fold, renderCalendar } from "../src/domain/calendar.ts";

/** The calendar feed's format, where one stray comma breaks every event after it. */

test("text is escaped the way the format requires", () => {
  assert.equal(escapeText("Stay; Hilton, Edinburgh\\\nKing room"), "Stay\; Hilton\\, Edinburgh\\\\\\nKing room");
});

test("long lines fold at 75 octets and unfold to the original, even across İ and →", () => {
  const line = "SUMMARY:" + "İstanbul → Edinburgh · ".repeat(8);
  const folded = fold(line);
  for (const physical of folded.split("\r\n")) {
    assert.ok(Buffer.byteLength(physical, "utf8") <= 75, "no physical line over 75 octets");
  }
  assert.equal(folded.split("\r\n ").join(""), line, "unfolding gives back exactly what was folded");
});

test("a trip that began on 29 February comes back on the 28th", () => {
  assert.equal(addYears("2024-02-29", 1), "2025-02-28");
  assert.equal(addYears("2024-02-29", 4), "2028-02-29");
});

test("flashbacks name the years, for this year and next, and never for a future trip", () => {
  const events = flashbacks(
    [
      { id: "a", title: "Edinburgh", startDay: "2025-10-01", endDay: "2025-10-05" },
      { id: "b", title: "Tokyo", startDay: "2023-11-10", endDay: "2023-11-20" },
      { id: "c", title: "Later", startDay: "2027-01-01", endDay: "2027-01-02" },
    ],
    "2026-09-28",
  );
  const summaries = events.map((e) => `${e.startDay} ${e.summary}`);
  assert.ok(summaries.includes("2026-10-01 A year ago today: Edinburgh"));
  assert.ok(summaries.includes("2027-10-01 2 years ago today: Edinburgh"));
  assert.ok(summaries.includes("2026-11-10 3 years ago today: Tokyo"));
  assert.ok(!summaries.some((s) => s.includes("Later")));
});

test("a rendered feed is CRLF throughout and closes what it opens", () => {
  const text = renderCalendar("TREYN", [{
    uid: "x@treyn.app", summary: "Flight TK1343 · Istanbul → Edinburgh",
    start: new Date("2026-11-02T04:15:00Z"), end: new Date("2026-11-02T09:45:00Z"), alarms: [180], busy: true,
  }], new Date("2026-09-28T12:00:00Z"));
  assert.ok(!/[^\r]\n/.test(text), "every line break is CRLF");
  assert.ok(text.includes("DTSTART:20261102T041500Z"));
  assert.ok(text.includes("TRIGGER:-PT180M"));
  assert.equal(text.match(/BEGIN:VEVENT/g)?.length, text.match(/END:VEVENT/g)?.length);
});

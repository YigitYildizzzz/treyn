/**
 * A person's trips as a calendar they subscribe to once (Plus).
 *
 * Three kinds of event, each chosen because the calendar is where it is useful:
 *
 *  - **Upcoming legs**, at their real instants, with reminders the day before and three
 *    hours before departure. The phone's own calendar is what people check on the way
 *    out of the door; it should already know about the flight.
 *  - **Upcoming stays**, as all-day spans from check-in to check-out.
 *  - **Flashbacks** — "A year ago today: Edinburgh" — on the anniversary of every past
 *    trip, for this year and the next. A calendar feed is re-read every few hours, so the
 *    count of years is always current without anything being stored.
 *
 * Past legs are left out: a calendar crowded with last year's flights is noise, and the
 * archive is where they live.
 */
import { query } from "../db.ts";

export interface CalendarEvent {
  /** Stable across refreshes, so an edited trip updates its event instead of adding one. */
  uid: string;
  summary: string;
  description?: string;
  location?: string;
  /** A timed event, as instants. */
  start?: Date;
  end?: Date;
  /** An all-day event, YYYY-MM-DD; the end is exclusive, as the format requires. */
  startDay?: string;
  endDay?: string;
  /** Reminders, in minutes before the start. */
  alarms?: number[];
  /** Busy (a flight) or free (a stay, an anniversary) in the calendar's eyes. */
  busy?: boolean;
}

// ---------------------------------------------------------------- rendering

/** RFC 5545 text: backslash, semicolon, comma and newline are escaped. */
export function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

/**
 * Lines over 75 octets are folded: CRLF and a space, which counts toward the next line's
 * 75. Split between characters, never inside one — a folded "İstanbul" must come back as
 * "İstanbul", not as two halves of a byte sequence.
 */
export function fold(line: string): string {
  if (Buffer.byteLength(line, "utf8") <= 75) return line;
  const parts: string[] = [];
  let current = "";
  let size = 0;
  let limit = 75;
  for (const char of line) {
    const bytes = Buffer.byteLength(char, "utf8");
    if (size + bytes > limit) {
      parts.push(current);
      current = char;
      size = bytes;
      limit = 74;
    } else {
      current += char;
      size += bytes;
    }
  }
  parts.push(current);
  return parts.join("\r\n ");
}

function utc(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

export function renderCalendar(name: string, events: readonly CalendarEvent[], now: Date): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//TREYN//Travel archive//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    `X-WR-CALNAME:${escapeText(name)}`,
    // A hint to come back every few hours; each calendar app keeps its own schedule.
    "REFRESH-INTERVAL;VALUE=DURATION:PT6H",
    "X-PUBLISHED-TTL:PT6H",
  ];
  const stamp = utc(now);

  for (const event of events) {
    lines.push("BEGIN:VEVENT", `UID:${event.uid}`, `DTSTAMP:${stamp}`);
    if (event.start && event.end) {
      lines.push(`DTSTART:${utc(event.start)}`, `DTEND:${utc(event.end)}`);
    } else if (event.startDay && event.endDay) {
      lines.push(
        `DTSTART;VALUE=DATE:${event.startDay.replace(/-/g, "")}`,
        `DTEND;VALUE=DATE:${event.endDay.replace(/-/g, "")}`,
      );
    }
    lines.push(`SUMMARY:${escapeText(event.summary)}`);
    if (event.location) lines.push(`LOCATION:${escapeText(event.location)}`);
    if (event.description) lines.push(`DESCRIPTION:${escapeText(event.description)}`);
    lines.push(`TRANSP:${event.busy ? "OPAQUE" : "TRANSPARENT"}`);
    for (const minutes of event.alarms ?? []) {
      lines.push(
        "BEGIN:VALARM",
        "ACTION:DISPLAY",
        `DESCRIPTION:${escapeText(event.summary)}`,
        `TRIGGER:-PT${minutes}M`,
        "END:VALARM",
      );
    }
    lines.push("END:VEVENT");
  }

  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------- flashbacks

/** Anniversaries this far ahead are in the feed; a week behind, so today's is never lost. */
const FLASHBACK_AHEAD_DAYS = 400;
const FLASHBACK_BEHIND_DAYS = 7;

/** The same day `years` later. A trip that began on 29 February comes back on the 28th. */
export function addYears(day: string, years: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const year = y + years;
  const last = new Date(Date.UTC(year, m, 0)).getUTCDate();
  return `${year}-${String(m).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

function shiftDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export interface PastTrip {
  id: string;
  title: string;
  /** Local first and last days of the trip, YYYY-MM-DD. */
  startDay: string;
  endDay: string;
}

export function flashbacks(trips: readonly PastTrip[], today: string): CalendarEvent[] {
  const from = shiftDays(today, -FLASHBACK_BEHIND_DAYS);
  const to = shiftDays(today, FLASHBACK_AHEAD_DAYS);
  const events: CalendarEvent[] = [];

  for (const trip of trips) {
    if (trip.startDay >= today) continue;
    for (let years = 1; years <= 100; years += 1) {
      const day = addYears(trip.startDay, years);
      if (day > to) break;
      if (day < from) continue;
      events.push({
        uid: `flashback-${trip.id}-${day.slice(0, 4)}@treyn.app`,
        summary: years === 1 ? `A year ago today: ${trip.title}` : `${years} years ago today: ${trip.title}`,
        description: trip.startDay === trip.endDay
          ? `${trip.title}, ${trip.startDay}. From your TREYN archive.`
          : `${trip.title}, ${trip.startDay} to ${trip.endDay}. From your TREYN archive.`,
        startDay: day,
        endDay: nextDay(day),
      });
    }
  }
  return events;
}

// ---------------------------------------------------------------- the feed

const MODE_NAME: Record<string, string> = {
  flight: "Flight",
  train: "Train",
  bus: "Bus",
  ferry: "Ferry",
};

const CLASS_NAME: Record<string, string> = {
  economy: "Economy",
  premium_economy: "Premium Economy",
  business: "Business",
  first: "First",
  sleeper: "Sleeper",
  standard: "Standard",
};

/** Reminders the day before and three hours before a departure. */
const LEG_ALARMS = [24 * 60, 3 * 60];

export async function calendarEvents(userId: string, now: Date): Promise<CalendarEvent[]> {
  const legs = await query<{
    id: string; mode: string; carrier: string | null; service_code: string | null;
    cabin_class: string | null; departure: Date; arrival: Date;
    departure_time: string; arrival_time: string;
    origin_city: string; origin_code: string | null;
    destination_city: string; destination_code: string | null;
  }>(
    `SELECT s.id, s.mode, s.carrier, s.service_code, s.cabin_class,
            s.scheduled_departure AS departure, s.scheduled_arrival AS arrival,
            to_char(s.scheduled_departure_local, 'HH24:MI') AS departure_time,
            to_char(s.scheduled_arrival_local, 'HH24:MI') AS arrival_time,
            o.city AS origin_city, o.code AS origin_code,
            d.city AS destination_city, d.code AS destination_code
       FROM segments s
       JOIN places o ON o.id = s.origin_id
       JOIN places d ON d.id = s.destination_id
      WHERE s.owner_id = $1 AND s.deleted_at IS NULL
        AND s.scheduled_arrival > $2::timestamptz - interval '1 day'
      ORDER BY s.scheduled_departure
      LIMIT 500`,
    [userId, now],
  );

  const stays = await query<{
    id: string; property: string; room_type: string | null;
    check_in: string; check_out: string; city: string;
  }>(
    `SELECT st.id, st.property, st.room_type,
            to_char(st.check_in, 'YYYY-MM-DD') AS check_in,
            to_char(st.check_out, 'YYYY-MM-DD') AS check_out,
            p.city
       FROM stays st
       JOIN places p ON p.id = st.place_id
      WHERE st.owner_id = $1 AND st.deleted_at IS NULL
        AND st.check_out >= ($2::timestamptz)::date - 1
      ORDER BY st.check_in
      LIMIT 500`,
    [userId, now],
  );

  const today = now.toISOString().slice(0, 10);
  const trips = await query<PastTrip & { start_day: string; end_day: string }>(
    `SELECT j.id, j.title,
            to_char(min(LEAST(s.scheduled_departure_local::date, st.check_in)), 'YYYY-MM-DD') AS start_day,
            to_char(max(GREATEST(s.scheduled_arrival_local::date, st.check_out)), 'YYYY-MM-DD') AS end_day
       FROM journeys j
       LEFT JOIN segments s ON s.journey_id = j.id AND s.deleted_at IS NULL
       LEFT JOIN stays st ON st.journey_id = j.id AND st.deleted_at IS NULL
      WHERE j.owner_id = $1 AND j.deleted_at IS NULL
      GROUP BY j.id
     HAVING max(GREATEST(s.scheduled_arrival_local::date, st.check_out)) < $2::date`,
    [userId, today],
  );

  const place = (city: string, code: string | null) => (code ? `${city} (${code})` : city);

  const events: CalendarEvent[] = legs.map((leg) => {
    const mode = MODE_NAME[leg.mode] ?? "Trip";
    const title = leg.service_code ? `${mode} ${leg.service_code}` : mode;
    const details = [leg.carrier, leg.cabin_class ? CLASS_NAME[leg.cabin_class] : null]
      .filter(Boolean)
      .join(" · ");
    return {
      uid: `segment-${leg.id}@treyn.app`,
      summary: `${title} · ${leg.origin_city} → ${leg.destination_city}`,
      location: place(leg.origin_city, leg.origin_code),
      description: [
        `Departs ${leg.departure_time} ${leg.origin_city} time. Arrives ${leg.arrival_time} ${leg.destination_city} time.`,
        details,
        "From your TREYN archive.",
      ].filter(Boolean).join("\n"),
      start: new Date(leg.departure),
      end: new Date(leg.arrival),
      alarms: LEG_ALARMS,
      busy: true,
    };
  });

  for (const stay of stays) {
    events.push({
      uid: `stay-${stay.id}@treyn.app`,
      summary: `Stay · ${stay.property}`,
      location: stay.city,
      description: [stay.room_type, "From your TREYN archive."].filter(Boolean).join("\n"),
      startDay: stay.check_in,
      // All-day ends are exclusive: a stay checking out on the 5th covers the nights to the
      // 4th, and the event ending on the 5th says exactly that.
      endDay: stay.check_out === stay.check_in ? nextDay(stay.check_in) : stay.check_out,
    });
  }

  events.push(...flashbacks(
    trips.filter((t) => t.start_day && t.end_day).map((t) => ({
      id: t.id, title: t.title, startDay: t.start_day, endDay: t.end_day,
    })),
    today,
  ));

  return events;
}

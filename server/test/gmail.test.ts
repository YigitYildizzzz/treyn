import { test } from "node:test";
import assert from "node:assert/strict";
import {
  decodeBody,
  GmailError,
  listMessages,
  parseMessage,
  stripHtml,
  travelQuery,
} from "../src/connectors/gmail.ts";

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64url");

// ---------------------------------------------------------------- query

test("the search targets senders first and excludes spam and trash", () => {
  const q = travelQuery();
  assert.match(q, /from:booking\.com/);
  assert.match(q, /from:bahn\.de/);
  assert.match(q, /-in:spam/);
  assert.match(q, /-in:trash/);
  assert.match(q, /newer_than:730d/);
});

test("the window is configurable", () => {
  assert.match(travelQuery({ sinceDays: 90 }), /newer_than:90d/);
});

// ---------------------------------------------------------------- MIME parsing

test("a plain-text message is read straight out of its body", () => {
  const message = parseMessage({
    id: "m1",
    internalDate: "1760000000000",
    payload: {
      mimeType: "text/plain",
      headers: [
        { name: "Subject", value: "Your booking is confirmed" },
        { name: "From", value: "noreply@booking.com" },
      ],
      body: { data: b64("Departs 08:23\nArrives 11:40") },
    },
  });

  assert.equal(message.subject, "Your booking is confirmed");
  assert.equal(message.from, "noreply@booking.com");
  assert.match(message.text, /Departs 08:23/);
  assert.equal(message.internalDate.toISOString(), "2025-10-09T08:53:20.000Z");
});

test("plain text wins over the HTML alternative", () => {
  // multipart/alternative carries both. The plain part is what the parser wants.
  const message = parseMessage({
    id: "m2",
    payload: {
      mimeType: "multipart/alternative",
      parts: [
        { mimeType: "text/plain", body: { data: b64("PLAIN VERSION") } },
        { mimeType: "text/html", body: { data: b64("<p>HTML VERSION</p>") } },
      ],
    },
  });

  assert.match(message.text, /PLAIN VERSION/);
  assert.ok(!message.text.includes("HTML VERSION"));
});

test("an HTML-only message falls back to stripped text", () => {
  const message = parseMessage({
    id: "m3",
    payload: {
      mimeType: "text/html",
      body: { data: b64("<p>Milan to <b>Zurich</b></p>") },
    },
  });
  assert.match(message.text, /Milan to Zurich/);
});

test("nested multipart trees are walked to the bottom", () => {
  // mixed -> alternative -> plain, which is what most confirmations with an attachment
  // actually look like.
  const message = parseMessage({
    id: "m4",
    payload: {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [{ mimeType: "text/plain", body: { data: b64("BOOKING 8KQ2ZP") } }],
        },
        {
          mimeType: "application/pdf",
          filename: "ticket.pdf",
          body: { attachmentId: "att-1", size: 91234 },
        },
      ],
    },
  });

  assert.match(message.text, /BOOKING 8KQ2ZP/);
  assert.equal(message.attachments.length, 1);
  assert.equal(message.attachments[0]!.filename, "ticket.pdf");
  assert.equal(message.attachments[0]!.attachmentId, "att-1");
});

test("attachments are listed but not downloaded", () => {
  // Fetching every PDF in a mailbox before knowing which are bookings is how a sync gets
  // expensive. The listing is enough to decide.
  const message = parseMessage({
    id: "m5",
    payload: {
      mimeType: "multipart/mixed",
      parts: [
        { mimeType: "text/plain", body: { data: b64("see attached") } },
        { mimeType: "application/pdf", filename: "a.pdf", body: { attachmentId: "x", size: 10 } },
        { mimeType: "image/png", filename: "b.png", body: { attachmentId: "y", size: 20 } },
      ],
    },
  });
  assert.equal(message.attachments.length, 2);
  assert.ok(!("data" in message.attachments[0]!));
});

test("a message with no readable body yields empty text rather than throwing", () => {
  const message = parseMessage({ id: "m6", payload: { mimeType: "multipart/mixed", parts: [] } });
  assert.equal(message.text, "");
  assert.equal(message.subject, null);
});

test("bodies are base64url, not standard base64", () => {
  // Gmail uses the URL-safe alphabet. Decoding with the wrong one corrupts anything
  // containing + or /.
  const original = "subject?? a+b/c";
  assert.equal(decodeBody(Buffer.from(original, "utf8").toString("base64url")), original);
});

// ---------------------------------------------------------------- html

test("script contents never reach the parser", () => {
  const text = stripHtml(`<script>fetch('https://evil.example')</script><p>Zurich</p>`);
  assert.match(text, /Zurich/);
  assert.ok(!text.includes("evil.example"));
});

// ---------------------------------------------------------------- errors

test("rate limits and server errors are retryable; an expired grant is not", () => {
  assert.ok(new GmailError(429, "rate limited").retryable);
  assert.ok(new GmailError(503, "unavailable").retryable);
  // A 401 means the user revoked us. Retrying forever burns quota against somebody who
  // already said no.
  assert.ok(!new GmailError(401, "unauthorized").retryable);
  assert.ok(!new GmailError(403, "forbidden").retryable);
});

// ---------------------------------------------------------------- listing

test("listing passes the query through and surfaces the page token", async () => {
  let seen: string | null = null;

  const result = await listMessages({
    accessToken: "token",
    query: "from:booking.com",
    fetchImpl: (async (url: string) => {
      seen = String(url);
      return {
        ok: true,
        json: async () => ({
          messages: [{ id: "a", threadId: "t" }],
          nextPageToken: "page-2",
        }),
      };
    }) as unknown as typeof fetch,
  });

  assert.match(seen!, /q=from%3Abooking\.com/);
  assert.equal(result.messages.length, 1);
  assert.equal(result.nextPageToken, "page-2");
});

test("an empty mailbox is an empty list, not a null", async () => {
  const result = await listMessages({
    accessToken: "token",
    fetchImpl: (async () => ({ ok: true, json: async () => ({}) })) as unknown as typeof fetch,
  });
  assert.deepEqual(result.messages, []);
  assert.equal(result.nextPageToken, null);
});

test("an API failure becomes a typed error carrying the status", async () => {
  await assert.rejects(
    listMessages({
      accessToken: "token",
      fetchImpl: (async () => ({ ok: false, status: 401 })) as unknown as typeof fetch,
    }),
    (e: GmailError) => e.status === 401 && !e.retryable,
  );
});

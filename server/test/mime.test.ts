import { test } from "node:test";
import assert from "node:assert/strict";
import { decodeEncodedWords, parseEmail, parseHeaderParams, splitMultipart } from "../src/ingest/mime.ts";
import {
  bookingsIn,
  capAttachments,
  MAX_ATTACHMENTS,
  MAX_FORWARDED_MESSAGES,
  normalisePostmark,
  type InboundMessage,
} from "../src/ingest/email.ts";

/**
 * Reading emails forwarded as attachments — bulk history import.
 *
 * Every message here is shaped like something a mail app really sends: Gmail's
 * base64-in-multipart, Apple Mail's quoted-printable, Turkish filenames split by RFC 2231.
 */

const eml = (lines: string[]) => Buffer.from(lines.join("\r\n"), "utf8");

test("a plain message: encoded subject, quoted-printable body in its own charset", () => {
  const parsed = parseEmail(Buffer.concat([
    eml([
      "From: =?UTF-8?B?VMO8cmsgSGF2YSBZb2xsYXLEsQ==?= <noreply@thy.com>",
      "Subject: =?ISO-8859-9?Q?Rezervasyon_onay=FD?= TK1343",
      "Content-Type: text/plain; charset=iso-8859-9",
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "U=E7u=FE: ",
    ]),
    // A soft line break, then the rest of the line.
    Buffer.from("=\r\nIST - EDI 27 Eyl=FCl\r\n", "latin1"),
  ]));
  assert.equal(parsed.subject, "Rezervasyon onayı TK1343");
  assert.equal(parsed.from, "Türk Hava Yolları <noreply@thy.com>");
  assert.equal(parsed.plain, "Uçuş: IST - EDI 27 Eylül");
});

test("alternatives keep both bodies; attachments keep their bytes and their Turkish names", () => {
  const pdf = Buffer.from("%PDF-1.4 e-ticket bytes");
  const parsed = parseEmail(eml([
    "Subject: Your e-ticket",
    'Content-Type: multipart/mixed; boundary="outer"',
    "",
    "This is a preamble nobody reads.",
    "--outer",
    'Content-Type: multipart/alternative; boundary="alt"',
    "",
    "--alt",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Flight TK1343",
    "--alt",
    "Content-Type: text/html; charset=utf-8",
    "",
    "<p>Flight <b>TK1343</b></p>",
    "--alt--",
    "--outer",
    "Content-Type: application/octet-stream",
    "Content-Transfer-Encoding: base64",
    "Content-Disposition: attachment;",
    " filename*0*=UTF-8''Bini%C5%9F%20kart;",
    " filename*1*=%C4%B1.pdf",
    "",
    pdf.toString("base64"),
    "--outer--",
    "An epilogue, also unread.",
  ]));
  assert.equal(parsed.plain, "Flight TK1343");
  assert.equal(parsed.html, "<p>Flight <b>TK1343</b></p>");
  assert.equal(parsed.attachments.length, 1);
  assert.equal(parsed.attachments[0]!.name, "Biniş kartı.pdf");
  assert.equal(parsed.attachments[0]!.contentType, "application/pdf", "a PDF by its name, whatever the type says");
  assert.deepEqual(parsed.attachments[0]!.bytes, pdf);
});

test("logos and nested forwards are not documents", () => {
  const parsed = parseEmail(eml([
    'Content-Type: multipart/related; boundary="rel"',
    "",
    "--rel",
    "Content-Type: text/html",
    "",
    '<img src="cid:logo">Hotel booking',
    "--rel",
    "Content-Type: image/png",
    "Content-ID: <logo>",
    "Content-Disposition: inline; filename=logo.png",
    "Content-Transfer-Encoding: base64",
    "",
    "iVBORw0KGgo=",
    "--rel",
    "Content-Type: message/rfc822",
    "",
    "Subject: an older forward",
    "",
    "Not this one.",
    "--rel--",
  ]));
  assert.equal(parsed.attachments.length, 0);
  assert.equal(parsed.html, '<img src="cid:logo">Hotel booking');
  assert.equal(parsed.plain, "");
});

test("a boundary is the whole boundary, and a part may have no headers", () => {
  const parts = splitMultipart(
    ["--abc", "", "first, with no headers", "--abcdef is text, not a delimiter", "--abc", "", "second", "--abc--"].join("\r\n"),
    "abc",
  );
  assert.deepEqual(parts, ["\r\nfirst, with no headers\r\n--abcdef is text, not a delimiter", "\r\nsecond"]);

  const parsed = parseEmail(eml([
    'Content-Type: multipart/mixed; boundary="abc"',
    "",
    "--abc",
    "",
    "Default text/plain.",
    "--abc--",
  ]));
  assert.equal(parsed.plain, "Default text/plain.");
});

test("an endless multipart stops at the part limit", () => {
  const lines = ['Content-Type: multipart/mixed; boundary="b"', ""];
  for (let i = 0; i < 1_000; i++) lines.push("--b", "", `part ${i}`);
  lines.push("--b--");
  const parsed = parseEmail(eml(lines));
  assert.ok(parsed.plain.split("\n\n").length < 150);
});

test("headers: raw UTF-8, folding, adjacent encoded words, quoted parameters", () => {
  const parsed = parseEmail(eml([
    "Subject: Uçuş özeti",
    "From: =?UTF-8?Q?Pegasus?=",
    "  =?UTF-8?Q?_Hava_Yollar=C4=B1?= <info@flypgs.com>",
    "",
    "body",
  ]));
  assert.equal(parsed.subject, "Uçuş özeti");
  assert.equal(parsed.from, "Pegasus Hava Yolları <info@flypgs.com>");

  const header = parseHeaderParams('attachment; filename="a;b \\"c\\".pdf"; size=12');
  assert.equal(header.value, "attachment");
  assert.equal(header.params.get("filename"), 'a;b "c".pdf');
  assert.equal(decodeEncodedWords("plain text stays"), "plain text stays");
});

// ---------------------------------------------------------------- a bulk forward

function forwardedAsAttachment(subject: string, body: string) {
  const bytes = eml([`Subject: ${subject}`, "From: bookings@example.com", "Content-Type: text/plain", "", body]);
  return {
    Name: `${subject}.eml`,
    ContentType: "message/rfc822",
    Content: bytes.toString("base64"),
    ContentLength: bytes.byteLength,
  };
}

test("every email forwarded as an attachment is a booking of its own", () => {
  const message = normalisePostmark({
    OriginalRecipient: "abc@in.treyn.app",
    Subject: "Fwd: 2 messages",
    TextBody: "Sent from my laptop",
    Attachments: [
      forwardedAsAttachment("Edinburgh flight", "TK1343 IST-EDI"),
      forwardedAsAttachment("Hotel in Rome", "Check-in 3 May"),
    ],
  });
  const bookings = bookingsIn(message);
  assert.equal(bookings.length, 2, "the covering note is not a booking");
  assert.deepEqual(bookings.map((b) => [b.subject, b.text]), [
    ["Edinburgh flight", "TK1343 IST-EDI"],
    ["Hotel in Rome", "Check-in 3 May"],
  ]);
  assert.equal(bookings[0]!.recipient, "abc@in.treyn.app", "delivered to the same archive");
});

test("an ordinary forward is one booking, and so is an envelope with nothing readable in it", () => {
  const ordinary: InboundMessage = {
    recipient: "abc@in.treyn.app", sender: null, subject: "Fwd: booking", text: "TK1343", attachments: [], authResults: null,
  };
  assert.deepEqual(bookingsIn(ordinary), [ordinary]);

  const empty = { ...ordinary, attachments: [{ name: "x.eml", contentType: "message/rfc822", content: "", byteSize: 0 }] };
  assert.deepEqual(bookingsIn(empty), [empty]);
});

test("a message keeps ten files and a hundred forwarded emails", () => {
  const files = Array.from({ length: 30 }, (_, i) => ({ name: `f${i}.pdf`, contentType: "application/pdf" }));
  const mails = Array.from({ length: 300 }, (_, i) => ({ name: `m${i}.eml`, contentType: "message/rfc822" }));
  const kept = capAttachments([...files, ...mails]);
  assert.equal(kept.filter((a) => a.contentType === "application/pdf").length, MAX_ATTACHMENTS);
  assert.equal(kept.filter((a) => a.contentType === "message/rfc822").length, MAX_FORWARDED_MESSAGES);
});

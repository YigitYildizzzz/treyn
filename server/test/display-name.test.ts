import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DISPLAY_NAME_MAX,
  normaliseDisplayName,
  normaliseLocale,
  printedName,
} from "../src/domain/display-name.ts";

/**
 * The name on the card is kept as typed: tidied of stray spaces, never corrected, and
 * refused only when there is nothing printable in it.
 */

test("spaces around and between the words are tidied, nothing else changes", () => {
  assert.equal(normaliseDisplayName("  Yiğit   Yıldız "), "Yiğit Yıldız");
  assert.equal(normaliseDisplayName("mehmet ali yıldız"), "mehmet ali yıldız");
  assert.equal(normaliseDisplayName("Anne-Marie O'Neill"), "Anne-Marie O'Neill");
});

test("the same name typed on two keyboards is the same string", () => {
  // "ğ" as one code point, and as g plus a combining breve.
  assert.equal(normaliseDisplayName("Yiğit"), normaliseDisplayName("Yiğit"));
});

test("nothing printable is refused", () => {
  for (const raw of ["", "   ", "...", "123", "​", "Ali\u0007"]) {
    assert.equal(normaliseDisplayName(raw), null, JSON.stringify(raw));
  }
});

test("a name past the limit is refused rather than cut", () => {
  assert.equal(normaliseDisplayName("a".repeat(DISPLAY_NAME_MAX)), "a".repeat(DISPLAY_NAME_MAX));
  assert.equal(normaliseDisplayName("a".repeat(DISPLAY_NAME_MAX + 1)), null);
});

test("capitals follow the language the name was given in: Turkish dots its I", () => {
  assert.equal(printedName("Ali Demir", "tr"), "ALİ DEMİR");
  assert.equal(printedName("Ali Demir", "en"), "ALI DEMIR");
  assert.equal(printedName("Ines Martin", "fr"), "INES MARTIN");
});

test("without a language, a letter only Turkish uses still decides", () => {
  assert.equal(printedName("Yiğit Yıldız", null), "YİĞİT YILDIZ");
  assert.equal(printedName("Şirin Kaya", "en"), "ŞİRİN KAYA");
  assert.equal(printedName("Anna Müller", null), "ANNA MÜLLER");
});

test("only a plain language code is kept", () => {
  assert.equal(normaliseLocale("TR"), "tr");
  assert.equal(normaliseLocale("en"), "en");
  for (const bad of ["en-US", "", "x", 7, null, undefined]) assert.equal(normaliseLocale(bad), null);
});

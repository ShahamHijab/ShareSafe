import assert from "node:assert/strict";
import test from "node:test";
import { detectInText, detectPatterns } from "../lib/detectPatterns";
import { aadhaarValid, cardNumberValid, chinaIdValid, luhnValid, sinValid, spanishIdValid, ssnValid, turkishIdValid, verhoeffValid } from "../lib/validators";
import { ocrLines } from "./helpers";

const cats = (lines: string[]) => detectPatterns(ocrLines(lines)).map((d) => `${d.category}:${d.text}`);
const has = (lines: string[], category: string, text?: string) =>
  detectPatterns(ocrLines(lines)).some((d) => d.category === category && (text === undefined || d.text.replace(/\s+/g, " ") === text));

test("Luhn and issuer validation", () => {
  assert.equal(luhnValid("4111 1111 1111 1111"), true);
  assert.equal(luhnValid("4111 1111 1111 1112"), false);
  assert.equal(cardNumberValid("4111111111111111"), true); // Visa test number
  assert.equal(cardNumberValid("5555 5555 5555 4444"), true); // Mastercard
  assert.equal(cardNumberValid("3782 822463 10005"), true); // Amex
  assert.equal(cardNumberValid("6011 1111 1111 1117"), true); // Discover
  assert.equal(cardNumberValid("0000 0000 0000 0000"), false);
  assert.equal(cardNumberValid("1234 5678 9012 3456"), false); // fails Luhn
  assert.equal(cardNumberValid("9111 1111 1111 1111"), false); // no issuer
});

test("card numbers are detected in groups, split by OCR, and not confused with phones", () => {
  assert.ok(has(["Card number 4111 1111 1111 1111 valid"], "Card number", "4111 1111 1111 1111"));
  assert.ok(has(["4111-1111-1111-1111"], "Card number"));
  assert.ok(has(["4111111111111111"], "Card number"));
  assert.ok(has(["Amex 3782 822463 10005"], "Card number", "3782 822463 10005"));
  // A Luhn-invalid 16-digit run is not a card.
  assert.equal(has(["Order 1234 5678 9012 3456"], "Card number"), false);
  // Pakistani phone and CNIC keep their own labels.
  assert.ok(has(["Call 0300 1234567"], "Pakistan phone"));
  assert.ok(has(["CNIC 35202-1234567-1"], "CNIC"));
  assert.equal(has(["CNIC 35202-1234567-1"], "Card number"), false);
});

test("card CVV and expiry are only flagged next to their labels", () => {
  assert.ok(has(["CVV: 123"], "Card number", "123"));
  assert.ok(has(["Security code 4567"], "Card number", "4567"));
  assert.ok(has(["Expiry 08/27"], "Card number", "08/27"));
  assert.ok(has(["Valid thru 11/2029"], "Card number", "11/2029"));
  assert.equal(has(["Version 123 released 08/27"], "Card number"), false);
});

test("date of birth needs a birth label", () => {
  assert.ok(has(["DOB: 12/05/1990"], "Date of birth", "12/05/1990"));
  assert.ok(has(["D.O.B 12-05-90"], "Date of birth"));
  assert.ok(has(["Date of Birth 12.05.1990 Date of Issue 01.01.2020"], "Date of birth", "12.05.1990"));
  assert.ok(has(["Date of birth: 12 May 1990"], "Date of birth", "12 May 1990"));
  assert.ok(has(["Born on May 12, 1990"], "Date of birth"));
  assert.ok(has(["Birthday: 1990-05-12"], "Date of birth", "1990-05-12"));
  // Label on one line, value on the next (identity card layout).
  assert.ok(has(["Date of Birth", "12.05.1990"], "Date of birth", "12.05.1990"));
  // Ordinary dates are not flagged.
  assert.equal(has(["Invoice date 12/05/2024"], "Date of birth"), false);
  assert.equal(has(["Date of Issue 01.01.2020"], "Date of birth"), false);
});

test("passport numbers: labelled, Pakistani format and MRZ", () => {
  assert.ok(has(["Passport No: AB1234567"], "Passport number", "AB1234567"));
  assert.ok(has(["passport number 123456789"], "Passport number"));
  assert.ok(has(["Passport # X1234567"], "Passport number"));
  assert.ok(has(["My passport is AB1234567 ok"], "Passport number")); // unlabelled Pakistani format
  assert.ok(has(["P<PAKKHAN<<ALI<<<<<<<<<<<<<<<<<<<<<<<<<<<<<<"], "Passport number"));
  assert.ok(has(["AB12345674PAK9005121M2805118<<<<<<<<<<<<<<04"], "Passport number"));
  assert.equal(has(["Passport photo required"], "Passport number"), false);
});

test("driving licences: labelled and UK/India formats", () => {
  assert.ok(has(["Driving Licence No: LHR-12-345678"], "Driving licence", "LHR-12-345678"));
  assert.ok(has(["Driver's license number D1234567"], "Driving licence", "D1234567"));
  assert.ok(has(["DL No. 35202123456"], "Driving licence"));
  assert.ok(has(["MORGA657054SM9IJ"], "Driving licence", "MORGA657054SM9IJ"));
  assert.ok(has(["DL-0420110149646"], "Driving licence"));
  assert.equal(has(["License: MIT"], "Driving licence"), false);
  assert.equal(has(["License: Apache-2.0"], "Driving licence"), false);
  assert.equal(has(["Driving licence expires soon"], "Driving licence"), false);
});

test("national IDs with checksums", () => {
  assert.equal(ssnValid("123-45-6789"), true);
  assert.equal(ssnValid("000-12-3456"), false);
  assert.equal(ssnValid("666-12-3456"), false);
  assert.equal(verhoeffValid("2363"), true); // textbook Verhoeff example (236 + check digit 3)
  assert.equal(aadhaarValid("234123412346"), true);
  assert.equal(aadhaarValid("234123412345"), false);
  assert.equal(sinValid("130 692 544"), true);
  assert.equal(sinValid("046 454 286"), false); // starts with 0: never issued
  assert.equal(chinaIdValid("11010519491231002X"), true);
  assert.equal(chinaIdValid("110105194912310021"), false);
  assert.equal(spanishIdValid("12345678Z"), true);
  assert.equal(spanishIdValid("12345678A"), false);
  assert.equal(spanishIdValid("X1234567L"), true);
  assert.equal(turkishIdValid("10000000146"), true);

  assert.ok(has(["SSN 123-45-6789"], "National ID", "123-45-6789"));
  assert.ok(has(["Social security number: 123456789"], "National ID", "123456789"));
  assert.ok(has(["NI number AB 12 34 56 C"], "National ID", "AB 12 34 56 C"));
  assert.ok(has(["Aadhaar 2341 2341 2346"], "National ID", "2341 2341 2346"));
  assert.ok(has(["PAN ABCPE1234F"], "National ID", "ABCPE1234F"));
  assert.ok(has(["SIN 130 692 544"], "National ID"));
  assert.ok(has(["Emirates ID 784-1990-1234567-1"], "National ID"));
  assert.ok(has(["11010519491231002X"], "National ID"));
  assert.ok(has(["DNI 12345678Z"], "National ID"));
  assert.ok(has(["National ID: 1234567890123"], "National ID") || has(["National ID: 1234567890123"], "CNIC"));
  assert.ok(has(["NID: 19901234567890123"], "National ID"));
  // Plain numbers that fail the checksums are not flagged as IDs.
  assert.equal(has(["Order 234123412345"], "National ID"), false);
  assert.equal(has(["Ref 123-45-0000"], "National ID"), false);
  // A Pakistani mobile in international form stays a phone number.
  assert.ok(has(["+92 300 1234567"], "Pakistan phone"));
});

test("licence plates: labelled, Pakistani, UK and contextual", () => {
  assert.ok(has(["Registration No: LEA-21-1234"], "Licence plate", "LEA-21-1234"));
  assert.ok(has(["Number plate ABC 123"], "Licence plate"));
  assert.ok(has(["Vehicle no. LEB 1234 Honda"], "Licence plate", "LEB 1234"));
  assert.ok(has(["Car LES-17-123 parked outside"], "Licence plate", "LES-17-123"));
  assert.ok(has(["Plate AB12 CDE"], "Licence plate", "AB12 CDE"));
  assert.ok(has(["My vehicle LWK-1234 was stolen"], "Licence plate", "LWK-1234"));
  // Currencies, months and codes are not plates.
  assert.equal(has(["Amount PKR 5000 paid"], "Licence plate"), false);
  assert.equal(has(["Paid on DEC 2024"], "Licence plate"), false);
  assert.equal(has(["FEB 12 2024"], "Licence plate"), false);
  assert.equal(has(["Item SKU-1234 shipped"], "Licence plate"), false);
  assert.equal(has(["Meeting at AM 10 30"], "Licence plate"), false);
  assert.equal(has(["ABC 1234 is the code"], "Licence plate"), false); // no vehicle context
});

test("detectInText returns exact character ranges", () => {
  const text = "Please call 0300 1234567 or email ali@example.com about card 4111 1111 1111 1111 today.";
  const spans = detectInText(text);
  const found = spans.map((s) => `${s.category}|${text.slice(s.start, s.end)}`);
  assert.ok(found.includes("Pakistan phone|0300 1234567"), found.join(" ; "));
  assert.ok(found.includes("Email|ali@example.com"));
  assert.ok(found.includes("Card number|4111 1111 1111 1111"));
  assert.ok(cats(["nothing sensitive here at all"]).length === 0);
});

test("the same value printed twice is detected twice (a repeat must not stay visible)", () => {
  const found = detectPatterns(ocrLines(["Mail ali@example.com", "Again ali@example.com", "Call 0300 1234567", "Call 0300 1234567"]));
  assert.equal(found.filter((d) => d.category === "Email").length, 2);
  assert.equal(found.filter((d) => d.category === "Pakistan phone").length, 2);
});

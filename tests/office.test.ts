import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { strFromU8, unzipSync } from "fflate";
import { toPatternRules, type CustomRule } from "../lib/customRules";
import { scanOffice, redactOffice, verifyOfficeOutput, BLOCK } from "../lib/officeRedact";
import { scrubPackage } from "../lib/officeScrub";
import { openPackage, officeKindOf, readText, savePackage, tokenize, resolveTarget } from "../lib/ooxml";

const load = (name: string, kind: "docx" | "xlsx") => openPackage(new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url))), kind);
const allText = (files: Record<string, Uint8Array>) => Object.entries(files).filter(([p]) => /\.(xml|rels|vml)$/.test(p)).map(([, d]) => strFromU8(d)).join("\n");

test("ooxml helpers: kinds, tokenizer round-trip, path resolution", () => {
  assert.equal(officeKindOf("Report.DOCX"), "docx");
  assert.equal(officeKindOf("a.xls"), null);
  const xml = '<a x="1>2"><b>t &amp; u</b><c/></a>';
  assert.equal(tokenize(xml).join(""), xml);
  assert.equal(resolveTarget("word/_rels/document.xml.rels", "comments.xml"), "word/comments.xml");
  assert.equal(resolveTarget("word/_rels/document.xml.rels", "../customXml/item1.xml"), "customXml/item1.xml");
  assert.equal(resolveTarget("_rels/.rels", "docProps/core.xml"), "docProps/core.xml");
  assert.equal(resolveTarget("xl/_rels/workbook.xml.rels", "/xl/sharedStrings.xml"), "xl/sharedStrings.xml");
  assert.throws(() => openPackage(new Uint8Array([1, 2, 3]), "docx"), /not a valid Office file/);
});

test("docx: finds phone, email, card split across runs, CNIC, DOB, header and field/deleted text", () => {
  const files = load("sample.docx", "docx");
  const scan = scanOffice(files, "docx", { scrub: { removeComments: false, acceptRevisions: false } });
  const found = scan.hits.map((h) => `${h.category}|${h.text}`);
  for (const expected of ["Pakistan phone|0300 1234567", "Email|ali.khan@example.com", "Card number|4111 1111 1111 1111", "CNIC|35202-1234567-1", "Pakistan phone|0321 7654321"]) {
    assert.ok(found.includes(expected), `missing ${expected} in ${found.join(" ; ")}`);
  }
  assert.ok(found.some((f) => f.startsWith("Date of birth|12/05/1990")), "DOB"); // spans are whole words, so the full stop may come along
  // With revisions and comments kept, deleted text and comment text are scanned too.
  assert.ok(found.some((f) => f.startsWith("Pakistan phone|0345 5555555")), "deleted text");
  assert.ok(found.includes("Pakistan phone|0333 1112223"), "comment text");
  // With the defaults (comments removed, revisions accepted) those are not offered, since they will be deleted anyway.
  const defaults = scanOffice(files, "docx").hits.map((h) => h.text);
  assert.ok(!defaults.includes("0345 5555555") && !defaults.includes("0333 1112223"));
});

test("docx: redaction removes the characters from the XML, keeps the rest, and scrubs metadata", () => {
  const files = load("sample.docx", "docx");
  const scan = scanOffice(files, "docx");
  const result = redactOffice(files, "docx", scan.hits);
  const out = unzipSync(result.bytes);
  const xml = readText(out, "word/document.xml")!;
  assert.ok(xml.includes(BLOCK.repeat(17)), "card number replaced inside runs");
  for (const secret of ["0300 1234567", "ali.khan@example.com", "35202-1234567-1", "12/05/1990", "4111 11", "1111 1111"]) assert.ok(!xml.includes(secret), secret);
  assert.ok(xml.includes("Nothing else sensitive here."), "other text intact");
  assert.ok(readText(out, "word/header1.xml")!.includes(BLOCK) || Object.keys(out).some((p) => p.startsWith("word/header") && readText(out, p)!.includes(BLOCK)));
  // Formatting of the split runs survives (bold run still present).
  assert.ok(/<w:b\/>|<w:b /.test(xml));
  // Metadata and extras are gone and the package is consistent.
  assert.ok(!out["docProps/custom.xml"] && !out["word/comments.xml"]);
  const everything = allText(out);
  for (const leak of ["Shaham Secret", "Editor Person", "Secret Client", "Commenter Name", "Reviewer", "secret deleted note", "0345 5555555", "w:rsidR", "ali.khan@example.com"]) assert.ok(!everything.includes(leak), `leaked: ${leak}`);
  assert.ok(!/word\/comments\.xml|docProps\/custom\.xml/.test(allText(out)), "content types/rels still reference removed parts");
  assert.ok(xml.includes("inserted text"), "inserted text accepted and kept");
  assert.ok(everything.includes("https://redacted.invalid/"), "mailto hyperlink target neutralised");
  // The verifier agrees.
  const verdict = verifyOfficeOutput(result.bytes, "docx", result.redactedStrings, []);
  assert.deepEqual(verdict.leaks, []);
  assert.ok(verdict.checks.every((c) => c.ok), JSON.stringify(verdict.checks));
});

test("docx: unselected hits stay, and the verifier flags a value that was missed", () => {
  const files = load("sample.docx", "docx");
  const scan = scanOffice(files, "docx");
  const keepEmail = scan.hits.filter((h) => h.category !== "Email");
  const result = redactOffice(files, "docx", keepEmail, { scrub: { removeComments: true, acceptRevisions: true } });
  assert.ok(readText(unzipSync(result.bytes), "word/document.xml")!.includes("ali.khan@example.com"));
  // Pretend the person also wanted a value that was never in the hit list: the verifier must notice it.
  const verdict = verifyOfficeOutput(result.bytes, "docx", [...result.redactedStrings, "Nothing else sensitive here."], []);
  assert.ok(verdict.leaks.some((l) => l.part === "word/document.xml"));
  assert.equal(verdict.checks.at(-1)?.ok, false);
  // But a value the person deliberately kept is not reported.
  assert.deepEqual(verifyOfficeOutput(result.bytes, "docx", [...result.redactedStrings, "Nothing else sensitive here."], ["Nothing else sensitive here."]).leaks, []);
});

test("docx: custom rules and manual terms are redacted too", () => {
  const files = load("sample.docx", "docx");
  const rule: CustomRule = { id: "x", name: "Account", kind: "keywords", pattern: "Customer file", caseSensitive: false, wholeWord: true, enabled: true };
  const scan = scanOffice(files, "docx", { customRules: [rule] });
  const hit = scan.hits.find((h) => h.category === "Custom rule");
  assert.ok(hit && hit.ruleName === "Account");
  const out = unzipSync(redactOffice(files, "docx", [hit!]).bytes);
  assert.ok(!readText(out, "word/document.xml")!.includes("Customer file"));
  assert.ok(toPatternRules([rule]).length === 1);
});

test("xlsx: finds text and numeric cells, hidden sheets, comments; redacts and scrubs", () => {
  const files = load("sample.xlsx", "xlsx");
  const scan = scanOffice(files, "xlsx", { scrub: { removeComments: false, acceptRevisions: true } });
  const found = scan.hits.map((h) => `${h.category}|${h.text}|${h.location}`);
  assert.ok(found.some((f) => f.startsWith("Pakistan phone|0300 1234567|") && f.includes("Customers!B2")), found.join("\n"));
  assert.ok(found.some((f) => f.startsWith("Card number|4111 1111 1111 1111|")), "text card");
  assert.ok(found.some((f) => f.startsWith("Card number|4111111111111111|") && f.includes("Customers!C3")), "numeric card");
  assert.ok(found.some((f) => f.startsWith("Email|sara@example.com")));
  assert.ok(found.some((f) => f.startsWith("Date of birth|01/02/1985")), "hidden sheet scanned");
  assert.ok(found.some((f) => f.startsWith("Pakistan phone|0345 9998887")), "comment scanned when kept");
  assert.ok(scan.warnings.some((w) => /Hidden sheet/.test(w)));

  const defaults = scanOffice(files, "xlsx");
  const result = redactOffice(files, "xlsx", defaults.hits);
  const out = unzipSync(result.bytes);
  const everything = allText(out);
  for (const secret of ["0300 1234567", "4111 1111 1111 1111", "4111111111111111", "sara@example.com", "01/02/1985", "Comment Author", "Sheet Author", "Another Editor", "0345 9998887"]) {
    assert.ok(!everything.includes(secret), `leaked: ${secret}`);
  }
  assert.ok(everything.includes("regular customer") && everything.includes("all good"));
  assert.ok(!Object.keys(out).some((p) => /comment|vml/i.test(p)), "comment parts removed");
  assert.ok(!/legacyDrawing/.test(readText(out, "xl/worksheets/sheet1.xml")!), "legacyDrawing reference removed");
  assert.ok(!/comment/i.test(readText(out, "xl/worksheets/_rels/sheet1.xml.rels") ?? ""), "sheet rels cleaned");
  const verdict = verifyOfficeOutput(result.bytes, "xlsx", result.redactedStrings, []);
  assert.deepEqual(verdict.leaks, []);
  assert.ok(verdict.checks.every((c) => c.ok), JSON.stringify(verdict.checks));
});

test("scrubPackage on a copy removes metadata only and is idempotent", () => {
  const files = load("sample.docx", "docx");
  const before = readText(files, "word/document.xml")!.replace(/<w:rsid[^>]*>/g, "");
  const copy = { ...files };
  const first = scrubPackage(copy, "docx");
  assert.ok(first.length >= 4);
  const second = scrubPackage(copy, "docx");
  assert.ok(second.length <= first.length);
  assert.ok(!allText(copy).includes("Shaham Secret"));
  assert.ok(readText(copy, "word/document.xml")!.includes("Customer file"));
  assert.ok(before.length > 0);
  // Output zip entries carry the fixed 1980 timestamp, not the export time.
  const zipped = savePackage(copy);
  assert.equal(new DataView(zipped.buffer, zipped.byteOffset).getUint16(12, true) >> 9, 0); // DOS year field = 1980
});

test("xlsx saved by Excel/LibreOffice (shared strings, phonetic-free): hits point at the cells that use them", () => {
  const files = load("sample-shared.xlsx", "xlsx");
  assert.ok(files["xl/sharedStrings.xml"], "fixture must use shared strings");
  const scan = scanOffice(files, "xlsx");
  const phone = scan.hits.find((h) => h.text === "0300 1234567");
  assert.ok(phone && phone.part === "xl/sharedStrings.xml" && /Customers!B2/.test(phone.location), JSON.stringify(phone));
  const result = redactOffice(files, "xlsx", scan.hits);
  const out = unzipSync(result.bytes);
  assert.ok(!allText(out).includes("0300 1234567") && !allText(out).includes("sara@example.com"));
  assert.ok(allText(out).includes("regular customer"));
  const verdict = verifyOfficeOutput(result.bytes, "xlsx", result.redactedStrings, []);
  assert.deepEqual(verdict.leaks, []);
});

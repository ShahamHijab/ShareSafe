import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PDFDocument, PDFName, PDFString } from "pdf-lib";
import { readMetadata, riskCounts } from "../lib/metadataRead";

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const find = (items: { label: string; value: string }[], label: string) => items.find((i) => i.label === label)?.value;

test("JPEG: EXIF camera, author, serial, GPS and embedded thumbnail are reported", async () => {
  const report = await readMetadata("photo.jpg", fixture("exif-gps.jpg"));
  assert.equal(report.format, "JPEG");
  assert.equal(find(report.items, "Make"), "Canon");
  assert.equal(find(report.items, "Model"), "EOS 5D");
  assert.equal(find(report.items, "Artist"), "Shaham Test");
  assert.equal(find(report.items, "Body serial number"), "SN123456789");
  assert.equal(find(report.items, "Taken"), "2024:03:05 10:11:12");
  assert.equal(find(report.items, "GPS position"), "31.425000, 73.066667");
  assert.equal(find(report.items, "Altitude"), "184.0 m");
  assert.ok(find(report.items, "Embedded preview image"));
  const counts = riskCounts(report);
  assert.ok(counts.high >= 4);
  // High-risk items sort first.
  assert.equal(report.items[0].risk, "high");
});

test("PNG: text, compressed text and international text chunks", async () => {
  const report = await readMetadata("shot.png", fixture("text-chunks.png"));
  assert.equal(report.format, "PNG");
  assert.equal(find(report.items, "Author"), "Png Author");
  assert.equal(find(report.items, "Software"), "TestTool 1.0");
  assert.equal(find(report.items, "Comment"), "hello there");
  assert.equal(find(report.items, "Description"), "Long ünicode description");
});

test("a clean image reports nothing", async () => {
  const bytes = fixture("exif-gps.jpg");
  // Strip every APPn segment by rebuilding the JPEG from SOI + the remaining segments.
  const parts: number[] = [0xff, 0xd8];
  let i = 2;
  while (i < bytes.length) {
    const marker = bytes[i + 1];
    if (marker === 0xda) { parts.push(...bytes.subarray(i)); break; }
    const len = (bytes[i + 2] << 8) | bytes[i + 3];
    if (!(marker >= 0xe1 && marker <= 0xef)) parts.push(...bytes.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  const report = await readMetadata("clean.jpg", new Uint8Array(parts));
  assert.equal(report.items.length, 0);
});

test("PDF: info fields, dates, annotation author, and embedded XMP", async () => {
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setTitle("Quarterly numbers"); doc.setAuthor("Pdf Author"); doc.setCreator("Word"); doc.setProducer("Acrobat Distiller");
  doc.setCreationDate(new Date("2024-01-02T03:04:05Z"));
  const page = doc.addPage();
  const annot = doc.context.obj({ Type: "Annot", Subtype: "Text", Rect: [10, 10, 30, 30], T: PDFString.of("Reviewer Jane"), Contents: PDFString.of("check this") });
  page.node.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(annot)]));
  const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreatorTool="Scanner App 3"/></rdf:RDF></x:xmpmeta>';
  const stream = doc.context.stream(xmp, { Type: "Metadata", Subtype: "XML" });
  doc.catalog.set(PDFName.of("Metadata"), doc.context.register(stream));
  const report = await readMetadata("doc.pdf", await doc.save());
  assert.equal(report.format, "PDF");
  assert.equal(find(report.items, "Author"), "Pdf Author");
  assert.equal(find(report.items, "Title"), "Quarterly numbers");
  assert.equal(find(report.items, "PDF producer"), "Acrobat Distiller");
  assert.equal(find(report.items, "Created"), "2024-01-02 03:04:05");
  assert.equal(find(report.items, "Annotation author"), "Reviewer Jane");
  assert.equal(find(report.items, "Creator tool"), "Scanner App 3");
});

test("DOCX and XLSX: author, last editor, custom properties, comments, revisions and hidden sheets", async () => {
  const docx = await readMetadata("sample.docx", fixture("sample.docx"));
  assert.equal(docx.format, "Word");
  assert.equal(find(docx.items, "Author"), "Shaham Secret");
  assert.equal(find(docx.items, "Last modified by"), "Editor Person");
  assert.equal(find(docx.items, "ClientName"), "Secret Client");
  assert.equal(find(docx.items, "Commenter"), "Commenter Name");
  assert.ok(find(docx.items, "Tracked changes")?.includes("1 deletion"));
  assert.equal(find(docx.items, "Reviewer"), "Reviewer");
  const xlsx = await readMetadata("sample.xlsx", fixture("sample.xlsx"));
  assert.equal(xlsx.format, "Excel");
  assert.equal(find(xlsx.items, "Hidden sheet (hidden)"), "Hidden");
  assert.equal(find(xlsx.items, "Commenter"), "Comment Author");
  assert.equal(find(xlsx.items, "Cell comments"), "1");
});

test("unknown or damaged input never throws", async () => {
  assert.equal((await readMetadata("x.bin", new Uint8Array([1, 2, 3]))).format, "Unknown");
  const broken = await readMetadata("broken.docx", new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]));
  assert.ok(broken.notes.length > 0);
  const truncated = fixture("exif-gps.jpg").slice(0, 120);
  assert.ok(Array.isArray((await readMetadata("t.jpg", truncated)).items));
});

test("PDF metadata removal also clears annotation authors, and the viewer confirms it", async () => {
  const { stripPdfMetadata } = await import("../lib/metadata");
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setAuthor("Pdf Author"); doc.setTitle("Secret title");
  const page = doc.addPage();
  const annot = doc.context.obj({ Type: "Annot", Subtype: "Text", Rect: [10, 10, 30, 30], T: PDFString.of("Reviewer Jane"), M: PDFString.of("D:20240101000000Z"), Contents: PDFString.of("note") });
  page.node.set(PDFName.of("Annots"), doc.context.obj([doc.context.register(annot)]));
  const before = await readMetadata("a.pdf", await doc.save());
  assert.ok(before.items.some((i) => i.value === "Reviewer Jane"));
  const after = await readMetadata("a.pdf", await stripPdfMetadata(await doc.save()));
  assert.ok(!after.items.some((i) => i.label === "Annotation author" || i.label === "Author" || i.label === "Title"), JSON.stringify(after.items));
});

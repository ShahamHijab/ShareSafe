import assert from "node:assert/strict";
import test from "node:test";
import { PDFDocument, PDFName } from "pdf-lib";
import { stripPdfMetadata } from "../lib/metadata";

test("PDF metadata removal clears document metadata while preserving page content", async () => {
  const source = await PDFDocument.create({ updateMetadata: false });
  source.setTitle("Private title");
  source.setAuthor("Private author");
  source.addPage([300, 400]);
  const xmp = source.context.register(source.context.flateStream("private XMP data"));
  source.catalog.set(PDFName.of("Metadata"), xmp);

  const cleanedBytes = await stripPdfMetadata(await source.save());
  const cleaned = await PDFDocument.load(cleanedBytes, { updateMetadata: false });

  assert.equal(cleaned.getTitle(), undefined);
  assert.equal(cleaned.getAuthor(), undefined);
  assert.equal(cleaned.catalog.has(PDFName.of("Metadata")), false);
  assert.equal(cleaned.getPageCount(), 1);
  assert.deepEqual(cleaned.getPage(0).getSize(), { width: 300, height: 400 });
});

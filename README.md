# ShareSafe

A local-first privacy tool for redacting images, PDFs, Word and Excel files, for viewing and removing file metadata, and for verifying that an export is actually clean. Built with Next.js, React, TypeScript, Tesseract.js, ONNX Runtime Web, PDF.js, PDF-lib, fflate, jsQR, and ZXing WASM.

## Features

- Four browser-based tools:
  - Image redaction at `/image`
  - PDF and Office (Word `.docx`, Excel `.xlsx`) redaction at `/pdf`
  - Batch image redaction at `/batch`: up to 30 screenshots in a review queue, exported as one ZIP
  - Metadata viewer and remover at `/metadata`: images, PDF, Word, Excel and PowerPoint, one file or many
- Tool chooser at `/`.
- Light and dark themes, with system-theme defaults and an in-browser theme preference.
- PNG, JPG, and JPEG image redaction up to 15 MB, 60 megapixels, or 12,000 pixels per side.
- PDF redaction up to 40 MB and 40 pages. Word and Excel files up to 25 MB.
- Local English OCR with normal-layout and sparse-text passes.
- Local YuNet face detection.
- QR code and barcode detection using jsQR and ZXing WASM.
- Pattern and heuristic checks for emails, Pakistani phone numbers and addresses, CNIC values, IP addresses, URLs, bank-account values, private keys, API keys, tokens, JWTs, and high-entropy strings.
- Payment card numbers (Luhn-validated with issuer prefixes, plus labelled CVV and expiry), dates of birth (after a birth label), passport numbers (labelled, Pakistani format, and machine-readable zones), driving licences (labelled, UK and Indian formats), national IDs with checksum validation (US SSN, UK NINO, Indian Aadhaar and PAN, Canadian SIN, UAE Emirates ID, Chinese resident ID, Spanish DNI/NIE, Turkish TC Kimlik, plus labelled generic IDs) and licence plates (labelled, Pakistani, UK, and context-based).
- Possible signatures and handwriting, found from pixels and layout (see limitations).
- Custom user rules: keyword lists or regular expressions, applied to every tool, in memory by default and optionally remembered in this browser.
- Real text redaction for Word and Excel files: matches are overwritten with block characters inside the file's XML, together with removal of author, company, comments, tracked changes, thumbnails and other metadata.
- Redaction verification after every export: a pixel-exact check that every hidden box is solid black, a re-scan of the exported file for anything still visible, and for PDFs a check that no text layer or metadata is left. For Office files the exported package is re-opened and searched for every redacted value.
- A metadata viewer that shows EXIF (camera, serial numbers, GPS), XMP, PNG text chunks, PDF properties and annotation authors, and Office author, comments, revisions and hidden sheets before anything is removed.
- Review, toggle, and remove automatic detections.
- Draw manual rectangle redactions.
- Export selected image redactions as an opaque-black, rasterized PNG.
- Rebuild PDF exports from flattened page images while excluding source metadata and document objects.
- Remove image metadata by PNG re-encoding and remove PDF Info, XMP, and trailer ID metadata while preserving pages.
- No accounts, backend, upload endpoint, database, analytics, or persistent storage of OCR/image content.

## How It Works

### Image redaction

An uploaded image is loaded through a browser object URL. ShareSafe then:

1. Validates the file type and size.
2. Detects faces with the local YuNet ONNX model.
3. Scans QR codes and barcodes with local browser/WASM decoders.
4. Preprocesses a copy for OCR and runs two Tesseract passes.
5. Maps OCR word boxes back to the original image dimensions.
6. Combines text, face, QR, and barcode detections for review.

The review UI lets users deselect false positives or remove detections. Manual rectangles can be added by dragging over the preview. Export draws every selected rectangle onto a fresh canvas and encodes the original pixels as a new PNG.

### PDF redaction

PDF.js renders each source page to a local canvas. The app runs OCR and the other detectors against the rendered pixels. The export creates a fresh PDF with PDF-lib and embeds each flattened page as a PNG.

The exported PDF intentionally excludes source text objects, annotations, forms, scripts, attachments, hidden layers, metadata, and document links. Redactions cannot be toggled or revealed in the export because selected rectangles are already burned into the page pixels.

### Office files (Word and Excel)

Word and Excel files are zip packages of XML. ShareSafe reads the text out of the XML (body, headers, footers, footnotes, shared strings, inline strings, cell values, chart and drawing text, and comments if you keep them), runs the same detectors as for images, and lets you review each match with its location (for example `Customers!B2`). Export overwrites the chosen matches with `█` inside the XML runs or cells, so the original characters are not in the file. Everything else is left byte-identical. Detection works per paragraph or cell. Matches are whole-word.

The same export also scrubs metadata: document properties, application and company names, thumbnails, custom properties, custom XML, printer settings, saved-from folder paths, edit-session IDs, comments (or anonymised authors) and, for Word, tracked changes with deleted text. Hyperlink targets and picture alt text that repeat a redacted value are neutralised. A "Also hide this text" box redacts any phrase you type everywhere it appears.

The exported package is re-opened and every redacted value is searched for in every part of the zip, including properties and relationship files.

### Verification

After an image, PDF or Office export ShareSafe checks the *output*, not the editor:

1. **Blackout check.** Every selected box must be pure opaque black in the exported pixels. This uses the same rectangle geometry as the exporter, which always covers the whole box including fractional edges.
2. **Re-scan.** The exported pixels go through the same detectors. A finding inside a hidden box is ignored. A finding on something you chose to keep is listed as "left visible on purpose". Anything else is reported as a possible leak, including a box that only covers part of a value.
3. **Format checks.** PDF: no selectable text and no document metadata remain. Office: no author/title/custom properties, comments or tracked changes (as configured), and no redacted value anywhere in the package.

Verification is a second look by the same tools, not a guarantee.

### Metadata removal

PNG/JPG/JPEG files are drawn into a fresh canvas and re-encoded as PNG. PDF files are loaded with `updateMetadata: false`; document Info, catalog Metadata references, and trailer IDs are removed before the file is saved again.

PDF export also removes annotation author names and dates. Word, Excel and PowerPoint files are scrubbed as described above. After cleaning, each output is read back with the viewer and any remaining items are listed.

This tool does not redact visible names, text, faces, or other sensitive content. Metadata embedded inside an image that is itself embedded in a PDF may remain.

## Requirements

- Node.js 18.17+ (Node 20 LTS recommended)
- npm
- Internet access on first install. Face detection uses a model included with the app and a local WASM runtime; Tesseract.js may fetch its JavaScript worker and English language data on first OCR use. These requests load code/data assets only; image pixels and OCR text are not sent.

## Setup — Windows PowerShell

Open PowerShell in the extracted `sharesafe` project folder, then run:

```powershell
node --version
npm --version
npm install
npm run dev
```

Open `http://localhost:3000`.

Production build and run:

```powershell
npm run typecheck
npm run build
npm run start
```

The development server can be stopped with `Ctrl+C`.

## Usage

1. On the home page choose **Image**, then select or drop a PNG, JPG, or JPEG image (up to 15 MB).
2. Wait for face detection and English OCR to finish in the browser. Detected face boxes are selected by default.
3. Review suggested regions. Checked suggestions are selected for redaction; click a suggestion or checkbox to toggle it. Remove an item with the × button.
4. Select **Draw a redaction**, then drag over any region to cover manually. Drawn boxes are added to the review list.
5. Create the protected PNG and download it. Reopen the exported PNG to verify the selected regions are covered.
6. Use **Start over** to clear the image and in-memory results.

## Batch redaction

1. Choose **Batch** or visit `/batch`, and drop up to 30 PNG/JPEG images (15 MB each).
2. Images are scanned one after another with a single reused OCR worker. Click any item in the queue to review it, toggle boxes or draw your own.
3. **Apply to all** hides or keeps a whole category (for example every URL) across the batch.
4. Download one ZIP of protected PNGs. Each image is verified (pixel check always, re-scan optional) and the ZIP includes `sharesafe-report.txt` with categories and counts only, never the hidden content.

## PDF and Office redaction

1. Choose **PDF & Office** on the home page or visit `/pdf`.
2. Select a PDF (up to 40 MB and 40 pages), or a `.docx` / `.xlsx` file (up to 25 MB), which opens the Office review screen described above. Pages are rendered locally in the browser and scanned for faces and English text. The matching PDF.js worker may be fetched from a CDN; document bytes and OCR text are not sent with that request.
3. Review suggestions page by page. Toggle or remove detections, or use **Draw redaction** to add manual boxes.
4. Create and download the protected PDF. The exporter creates a new PDF and embeds each page as a raster image with selected black boxes already burned in. This is designed to remove source metadata and non-visible PDF objects, not just edit the document info dictionary.

**Trade-off:** exported pages are rasterized and therefore lose searchable/selectable text, links, form fields, annotations, accessibility structure and vector quality. Detection is English-only and can miss details. Review every page and test the output in a separate PDF viewer before sharing. The source PDF is not modified.

## Metadata removal

1. Choose **Metadata** in the header or visit `/metadata`.
2. Drop one or many files: PNG/JPG (15 MB), PDF (40 MB), `.docx`, `.xlsx`, `.pptx` (25 MB). Each file shows what it is hiding, with items ranked high, medium or low risk (GPS position, author, serial numbers and similar come first).
3. Remove metadata and download. One file downloads directly, several arrive as a ZIP. Images are exported as PNG; PDFs and Office files keep their pages and visible content.

Image export re-encodes the pixels to omit source image metadata. PDF export removes the document Info dictionary, XMP metadata entries, and trailer IDs, then saves a new PDF. Metadata embedded inside image data within a PDF may remain. This tool does not remove visible personal information; use the redaction tools for that.

## Architecture

- `app/page.tsx` — home page where you choose a tool.
- `app/image/page.tsx` — image redaction experience.
- `app/pdf/page.tsx` — PDF page rendering, local OCR, review UI, manual drawing, flattened PDF export. Routes `.docx`/`.xlsx` files to the Office redactor.
- `app/batch/page.tsx` — batch queue, shared OCR worker, apply-to-all, ZIP export.
- `app/metadata/page.tsx` — metadata viewer and cleanup for images, PDF and Office files.
- `components/` — shared header, theme toggle and icons, plus `OfficeRedactor`, `ImageReviewStage`, `CustomRulesPanel` and `VerifyPanel`.
- `lib/download.ts` — one-click blob download helper.
- `app/globals.css` — light/dark theme tokens and all styles.
- `app/layout.tsx` — root layout and page metadata.
- `lib/codeScan.ts` — browser QR/barcode decoding and detection merging.
- `lib/codeLocate.ts` — shape-based fallback detection for unreadable codes.
- `lib/detectPatterns.ts` — deterministic OCR-word text matching and union of word bounding boxes.
- `lib/faceDetection.ts` — local YuNet/ONNX face detection and padded review boxes.
- `lib/imageExport.ts` — canvas-based opaque pixel redaction and PNG encoding (`paintRedactions` is shared by the image, batch and PDF exporters).
- `lib/scanPipeline.ts` — the shared scan: faces, codes, two OCR passes, patterns, custom rules and signatures. Used by every tool and by verification.
- `lib/idPatterns.ts`, `lib/validators.ts`, `lib/rules.ts` — card, DOB, passport, licence, national-ID and plate rules and their checksum validators.
- `lib/customRules.ts`, `lib/customRulesStore.ts` — user rules (safe regex compilation) and the shared, opt-in persistent store.
- `lib/signatureDetect.ts` — pixel and layout based signature/handwriting detection.
- `lib/verify.ts`, `lib/verifyExport.ts` — blackout check, finding classification and the browser glue for re-scanning exports.
- `lib/ooxml.ts`, `lib/officeScrub.ts`, `lib/officeRedact.ts` — Office package I/O, metadata scrubbing, text redaction and output verification.
- `lib/metadataRead.ts` — metadata viewer for JPEG, PNG, PDF and Office files.
- `lib/zip.ts` — ZIP creation with safe, unique names.
- `lib/metadata.ts` — image re-encoding and PDF metadata removal.
- `lib/types.ts` — shared TypeScript types.
- `tests/` — unit and fixture-based coverage for text patterns, code detection, face boxes, and metadata removal.

## Privacy and security model

- Source image bytes are loaded with a browser object URL and are processed in the browser. There is no application backend or upload endpoint.
- OCR text is kept in component memory only; it is not stored in localStorage, cookies, a database, or a server.
- Custom rules are the only user content that can be stored, and only if you tick **Remember my rules on this device**. They are then saved in this browser's localStorage and nowhere else. The theme preference is stored the same way.
- Office files are unzipped in memory with limits on entry count and expanded size.
- Tesseract.js worker/language assets may be fetched from its configured package asset source, especially on first use. Those requests load OCR code/data, not the image or OCR text.
- Export draws the original pixels to a fresh canvas, then paints selected rectangles as opaque black pixels, and encodes that canvas to a new PNG blob. The exported file is not the original file.
- Canvas re-encoding generally omits source PNG/JPEG metadata. The metadata page now reads the cleaned output back with its viewer and lists anything remaining, but that is the same code that wrote it. Do not treat this as a universal metadata sanitizer.
- A screenshot of the editor or the unredacted source can still reveal sensitive information. Only share the downloaded protected PNG after reviewing it.

## Detection limitations

- Regex detection operates on OCR-recognized English text and can miss text because of image quality, font, rotation, low contrast, or OCR mistakes.
- Pakistani phone matching covers common mobile formats (03xx, +92/0092 3xx, with optional spaces/dashes/brackets) and several common landline area codes. It can still miss unusual extensions, OCR errors, or less common formatting.
- Secret matches are heuristics, not a credential scanner. They may miss secrets or flag harmless text.
- IPv4 matches are range-validated by octet.
- Multiword or punctuation-heavy detections may have approximate boxes because OCR words are joined with spaces for matching; a union box can include adjacent words. Inspect the overlay and add a manual box where needed.
- Address detection is a conservative local heuristic, not named-entity recognition. Explicit address labels (such as “Address in Pakistan”) are used to detect the value after the label; unlabeled addresses require stronger house/street/locality cues and usually a number. City names and administrative terms such as Faisalabad, Lahore, Karachi, tehsil, or district do not trigger redaction on their own. Detection is line-based to avoid combining nearby document headings and paragraphs into large redaction regions. It can still miss unfamiliar, Urdu-only, or badly OCR’d addresses, so review suggestions and manually draw a box for anything missed.
- Detection is a review aid, not a guarantee that an image is safe to share.
- **Cards, IDs and checksums.** Card numbers must pass Luhn and have a real issuer prefix, and most national IDs must pass their checksum, so a mistyped or OCR-damaged number can be missed. 13-digit cards are not matched (they collide with CNICs). Unlabelled Pakistani passport numbers (two letters and seven digits) are a heuristic and can flag product codes.
- **Dates of birth** are only found after a birth label such as "DOB" or "Date of Birth". An unlabelled date is never flagged.
- **Licence plates** are found from OCR text only. There is no vehicle or plate detector, so a plate in a photo is caught only if OCR reads it and it matches a known format or sits near words like "vehicle" or "registration". The short Pakistani format (ABC-1234) needs such context to avoid flagging codes and currencies.
- **Signatures and handwriting** are found by shape: ink that OCR did not read as printed words, wide and sparse, not ruler-straight, ideally next to a label such as "Signature". There is no handwriting model. It misses signatures OCR happens to read as words, signatures touching printed text, and very light ink, and it can flag logos or doodles. Photos and very dark images are skipped. Always check the box fits.
- **Custom regex rules** are screened against obviously catastrophic patterns, but cannot be time-limited. Keep patterns simple.
- **Office files.** Text inside embedded images and objects is not scanned (a warning lists how many). Formulas, sheet names, bookmarks and file names are not scanned or changed. Detection is per paragraph or cell and whole-word. Old `.doc`, `.xls` and password-protected files are not supported. Opening the result in Word/Excel is still the final check. Files were tested by opening them in LibreOffice, python-docx and openpyxl, not in Microsoft Office.
- **Verification** uses the same detectors that found the original items, so it is good at catching mechanical mistakes (a box that is too small, a stray pixel, a value in an unexpected XML part) and no better than the detectors at spotting something they never recognise.
- Face detection uses the YuNet ONNX model with local ONNX Runtime Web inference and retries on overlapping image crops when no face is found in the full image. It may still miss obscured, very small, or rotated faces. Neither the image nor its pixels are sent to a model host. YuNet model source and MIT license: [OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet).

## Testing checklist

Run the project checks:

```powershell
npm run typecheck
npm test
npm run build
```

The automated tests cover:

- QR, barcode, and unreadable-code detection.
- Code locating on difficult, rotated, damaged, blurred, and tiny fixtures.
- Face-box padding, edge clamping, and YuNet output decoding.
- Email, phone, CNIC, address, URL, IP, secret, JWT, private-key, and entropy patterns.
- Card (Luhn), date of birth, passport, driving licence, national ID (checksums) and licence plate patterns, including false-positive cases such as currencies, months and times.
- Custom keyword and regex rules, including rejection of unsafe patterns.
- Signature detection on synthetic rasters (labelled, unlabelled, and non-signatures such as tables, rules, printed text and photo noise).
- Blackout and re-scan verification logic, and exporter box geometry.
- Word and Excel scanning, redaction, scrubbing and output verification on real python-docx / openpyxl / LibreOffice files.
- Metadata reading from real JPEG (EXIF/GPS/thumbnail), PNG, PDF (Info, XMP, annotations) and Office files.
- The custom-rules editor and verification panel (rendered in jsdom).
- PDF metadata removal while preserving page count and dimensions.

For manual verification:

- [ ] Drop and select valid PNG and JPEG files.
- [ ] Confirm unsupported types and files over 15 MB show an error.
- [ ] Confirm large pixel dimensions are rejected.
- [ ] Scan images and PDF pages containing faces; verify selected face boxes cover them and the exported redactions are permanent.
- [ ] Scan a test screenshot containing a sample email, Pakistani mobile/landline numbers in varied formats, a Pakistani address, CNIC-like value, IPv4, URL, and labelled secret.
- [ ] Toggle a suggested region and verify the overlay/list state remains in sync.
- [ ] Draw a manual box and check the exported PNG.
- [ ] Export, open the PNG in another viewer, and confirm black rectangles are permanent.
- [ ] Verify unchecked detections are not painted in the export.
- [ ] Reset during scan and after export; confirm the image/results clear.
- [ ] Check the UI at desktop and mobile widths.
- [ ] Inspect image export metadata independently if metadata guarantees are important.
- [ ] Test PDFs with selectable text and scanned pages, multi-page documents, manual boxes, and toggled detections.
- [ ] Inspect exported PDF metadata and confirm redactions cannot be removed or revealed. Confirm the expected rasterization trade-offs.
- [ ] Clean a PNG, JPEG, and PDF with metadata, then confirm the visible pixels/pages are preserved and metadata fields are removed.
- [ ] Redact a real Word and Excel file, open both in Microsoft Office, and confirm they open without a repair prompt and the redacted text is blocks.
- [ ] Batch: drop 5+ screenshots, use Apply to all, export the ZIP and open every PNG.
- [ ] Export something with a deliberately too-small manual box and confirm verification flags the leftover.
- [ ] Add a custom rule, confirm it appears as a box without a re-scan, and that it disappears from the next page load unless **Remember** is ticked.

## Troubleshooting

- **OCR does not start / language data fails:** check the network connection and browser console. Tesseract.js may need to download its worker and English language data.
- **Face detection does not start:** check the browser console and confirm the app's WASM assets were copied by `npm run dev` or `npm run build`. Use manual boxes if the detector is unavailable or misses a face.
- **Scan is slow:** use a smaller screenshot; very large images are rejected to reduce memory pressure.
- **No matches appear:** OCR or regex may not recognize the text. Use the manual rectangle tool.
- **Redaction misses part of a phrase:** the union of OCR word boxes can be approximate. Draw a larger manual rectangle.
- **Export button disabled:** at least one redaction must be selected. Add a manual box or select a suggestion.
- **Port 3000 is busy:** Next.js normally offers another port in the terminal.

## Incomplete / future work

- No local named-entity recognition for names or addresses.
- No moving/resizing existing rectangles; delete and redraw a manual rectangle if placement needs correction.
- No browser end-to-end test suite is included. The scan, export and verification flows run in the browser (canvas, WASM, OCR) and have not been exercised end to end by the automated tests. Their pure logic and the Office/metadata code are covered.
- Metadata removal and export output may require independent verification for high-stakes use.
- No Urdu OCR, PowerPoint redaction (PowerPoint files can be metadata-cleaned only), batch PDF/Office processing, extension, accounts, cloud storage, or deployment configuration.

### Screenshot OCR improvements

The scanner now preprocesses images locally (upscaling and gentle contrast enhancement) and performs two English OCR passes: the normal layout pass and Tesseract's sparse-text mode, which is better suited to chat bubbles and text scattered around screenshots. Word boxes are mapped back to the original image before detections are drawn. CNIC matching also tolerates OCR-inserted spaces, dots, parentheses, and hyphens. This improves coverage but cannot guarantee detection when text is blurry, tiny, obscured, or recognized incorrectly; always review the image and use manual redaction for missed details.

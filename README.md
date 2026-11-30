# ShareSafe

A local-first privacy tool for redacting images and PDFs and for removing file metadata. Built with Next.js, React, TypeScript, Tesseract.js, ONNX Runtime Web, PDF.js, PDF-lib, jsQR, and ZXing WASM.

## Features

- Three browser-based tools:
  - Image redaction at `/image`
  - PDF redaction at `/pdf`
  - Metadata removal at `/metadata`
- Tool chooser at `/`.
- Light and dark themes, with system-theme defaults and an in-browser theme preference.
- PNG, JPG, and JPEG image redaction up to 15 MB, 60 megapixels, or 12,000 pixels per side.
- PDF redaction up to 40 MB and 40 pages.
- Local English OCR with normal-layout and sparse-text passes.
- Local YuNet face detection.
- QR code and barcode detection using jsQR and ZXing WASM.
- Pattern and heuristic checks for emails, Pakistani phone numbers and addresses, CNIC values, IP addresses, URLs, bank-account values, private keys, API keys, tokens, JWTs, and high-entropy strings.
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

### Metadata removal

PNG/JPG/JPEG files are drawn into a fresh canvas and re-encoded as PNG. PDF files are loaded with `updateMetadata: false`; document Info, catalog Metadata references, and trailer IDs are removed before the file is saved again.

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

## PDF redaction

1. Choose **PDF** on the home page or visit `/pdf`.
2. Select a PDF (up to 40 MB and 40 pages). Pages are rendered locally in the browser and scanned for faces and English text. The matching PDF.js worker may be fetched from a CDN; document bytes and OCR text are not sent with that request.
3. Review suggestions page by page. Toggle or remove detections, or use **Draw redaction** to add manual boxes.
4. Create and download the protected PDF. The exporter creates a new PDF and embeds each page as a raster image with selected black boxes already burned in. This is designed to remove source metadata and non-visible PDF objects, not just edit the document info dictionary.

**Trade-off:** exported pages are rasterized and therefore lose searchable/selectable text, links, form fields, annotations, accessibility structure and vector quality. Detection is English-only and can miss details. Review every page and test the output in a separate PDF viewer before sharing. The source PDF is not modified.

## Metadata removal

1. Choose **Remove metadata** in the header or visit `/metadata`.
2. Select or drop a PNG, JPG, JPEG (up to 15 MB) or PDF (up to 40 MB).
3. Remove metadata and download the cleaned copy. Images are exported as PNG; PDFs keep their pages and visible content.

Image export re-encodes the pixels to omit source image metadata. PDF export removes the document Info dictionary, XMP metadata entries, and trailer IDs, then saves a new PDF. Metadata embedded inside image data within a PDF may remain. This tool does not remove visible personal information; use the redaction tools for that.

## Architecture

- `app/page.tsx` — home page where you choose a tool.
- `app/image/page.tsx` — image redaction experience.
- `app/pdf/page.tsx` — PDF page rendering, local OCR, review UI, manual drawing, flattened PDF export.
- `app/metadata/page.tsx` — local image/PDF metadata cleanup.
- `components/` — shared header, theme toggle and icons.
- `lib/download.ts` — one-click blob download helper.
- `app/globals.css` — light/dark theme tokens and all styles.
- `app/layout.tsx` — root layout and page metadata.
- `lib/codeScan.ts` — browser QR/barcode decoding and detection merging.
- `lib/codeLocate.ts` — shape-based fallback detection for unreadable codes.
- `lib/detectPatterns.ts` — deterministic OCR-word text matching and union of word bounding boxes.
- `lib/faceDetection.ts` — local YuNet/ONNX face detection and padded review boxes.
- `lib/imageExport.ts` — canvas-based opaque pixel redaction and PNG encoding.
- `lib/metadata.ts` — image re-encoding and PDF metadata removal.
- `lib/types.ts` — shared TypeScript types.
- `tests/` — unit and fixture-based coverage for text patterns, code detection, face boxes, and metadata removal.

## Privacy and security model

- Source image bytes are loaded with a browser object URL and are processed in the browser. There is no application backend or upload endpoint.
- OCR text is kept in component memory only; it is not stored in localStorage, cookies, a database, or a server.
- Tesseract.js worker/language assets may be fetched from its configured package asset source, especially on first use. Those requests load OCR code/data, not the image or OCR text.
- Export draws the original pixels to a fresh canvas, then paints selected rectangles as opaque black pixels, and encodes that canvas to a new PNG blob. The exported file is not the original file.
- Canvas re-encoding generally omits source PNG/JPEG metadata, but this project does not independently inspect the generated file for metadata. Do not treat this as a universal metadata sanitizer.
- A screenshot of the editor or the unredacted source can still reveal sensitive information. Only share the downloaded protected PNG after reviewing it.

## Detection limitations

- Regex detection operates on OCR-recognized English text and can miss text because of image quality, font, rotation, low contrast, or OCR mistakes.
- Pakistani phone matching covers common mobile formats (03xx, +92/0092 3xx, with optional spaces/dashes/brackets) and several common landline area codes. It can still miss unusual extensions, OCR errors, or less common formatting.
- Secret matches are heuristics, not a credential scanner. They may miss secrets or flag harmless text.
- IPv4 matches are range-validated by octet.
- Multiword or punctuation-heavy detections may have approximate boxes because OCR words are joined with spaces for matching; a union box can include adjacent words. Inspect the overlay and add a manual box where needed.
- Address detection is a conservative local heuristic, not named-entity recognition. Explicit address labels (such as “Address in Pakistan”) are used to detect the value after the label; unlabeled addresses require stronger house/street/locality cues and usually a number. City names and administrative terms such as Faisalabad, Lahore, Karachi, tehsil, or district do not trigger redaction on their own. Detection is line-based to avoid combining nearby document headings and paragraphs into large redaction regions. It can still miss unfamiliar, Urdu-only, or badly OCR’d addresses, so review suggestions and manually draw a box for anything missed.
- Detection is a review aid, not a guarantee that an image is safe to share.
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
- No browser end-to-end test suite is included.
- Metadata removal and export output may require independent verification for high-stakes use.
- No Urdu OCR, batch file processing, extension, accounts, cloud storage, or deployment configuration.

### Screenshot OCR improvements

The scanner now preprocesses images locally (upscaling and gentle contrast enhancement) and performs two English OCR passes: the normal layout pass and Tesseract's sparse-text mode, which is better suited to chat bubbles and text scattered around screenshots. Word boxes are mapped back to the original image before detections are drawn. CNIC matching also tolerates OCR-inserted spaces, dots, parentheses, and hyphens. This improves coverage but cannot guarantee detection when text is blurry, tiny, obscured, or recognized incorrectly; always review the image and use manual redaction for missed details.

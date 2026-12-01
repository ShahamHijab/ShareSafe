import type { CustomRule } from "./customRules";
import { loadPdfjs } from "./pdfjs";
import { createOcrWorker, scanSource, type OcrWorker } from "./scanPipeline";
import type { Detection } from "./types";
import { classifyFindings, verifyBlackout, type VerifyReport } from "./verify";

// Browser glue for redaction verification: decode what was exported, check the pixels, and re-scan them.

type VerifyOptions = {
  customRules?: CustomRule[];
  onStatus?: (message: string) => void;
  isCancelled?: () => boolean;
  /** Pass an existing OCR worker to reuse it (batch). Otherwise one is created and closed here. */
  worker?: OcrWorker;
  /** Skip the (slower) re-scan and only run the pixel-exact blackout check. */
  pixelsOnly?: boolean;
  idPrefix?: string;
};

/** Verify one flattened page or image: `canvas` holds the exported pixels, `original` the detections it was made from. */
export async function verifyCanvas(canvas: HTMLCanvasElement, original: Detection[], options: VerifyOptions = {}): Promise<VerifyReport> {
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not read the exported pixels for verification.");
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  options.onStatus?.("Checking that every hidden box is solid black…");
  const blackout = verifyBlackout({ data: pixels.data, width: pixels.width, height: pixels.height }, original.filter((d) => d.selected).map((d) => d.rect));

  if (options.pixelsOnly) return { blackout, findings: [], rescanned: false, extraChecks: [] };

  let worker = options.worker;
  const ownsWorker = !worker;
  try {
    options.onStatus?.("Re-scanning the exported file for anything still visible…");
    if (!worker) worker = await createOcrWorker();
    const outcome = await scanSource(worker, canvas, {
      customRules: options.customRules,
      isCancelled: options.isCancelled,
      onStatus: options.onStatus,
      idPrefix: options.idPrefix ?? "verify",
    });
    if (!outcome) return { blackout, findings: [], rescanned: false, extraChecks: [], note: "Verification was cancelled." };
    return { blackout, findings: classifyFindings(outcome.detections, original), rescanned: true, extraChecks: [] };
  } catch (error) {
    return {
      blackout, findings: [], rescanned: false, extraChecks: [],
      note: `The pixel check ran, but the re-scan could not start (${error instanceof Error ? error.message : "unknown error"}).`,
    };
  } finally {
    if (ownsWorker && worker) await worker.terminate().catch(() => undefined);
  }
}

export async function verifyImageBlob(blob: Blob, original: Detection[], options: VerifyOptions = {}): Promise<VerifyReport> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Could not read the exported image for verification.");
    context.drawImage(bitmap, 0, 0);
    return await verifyCanvas(canvas, original, options);
  } finally {
    bitmap.close();
  }
}

/** Checks on the exported PDF file itself: no text layer is left, and no document metadata. */
export async function inspectExportedPdf(bytes: Uint8Array): Promise<VerifyReport["extraChecks"]> {
  const pdfjs = await loadPdfjs();
  const pdf = await pdfjs.getDocument({ data: bytes.slice(), isEvalSupported: false }).promise;
  try {
    let textItems = 0;
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const content = await page.getTextContent();
      textItems += content.items.filter((item: { str?: string }) => (item.str ?? "").trim().length > 0).length;
    }
    const meta = await pdf.getMetadata().catch(() => null);
    const info = (meta?.info ?? {}) as Record<string, unknown>;
    const filled = ["Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate"].filter((k) => typeof info[k] === "string" && (info[k] as string).trim());
    const hasXmp = !!meta?.metadata;
    return [
      { label: "No selectable text is left in the PDF", ok: textItems === 0, detail: textItems ? `${textItems} text item${textItems === 1 ? "" : "s"} found` : undefined },
      { label: "No document metadata (author, title, producer, dates)", ok: filled.length === 0 && !hasXmp, detail: filled.length || hasXmp ? [...filled, ...(hasXmp ? ["XMP"] : [])].join(", ") : undefined },
    ];
  } finally {
    await pdf.destroy();
  }
}

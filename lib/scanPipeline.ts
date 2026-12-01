import { createWorker, PSM } from "tesseract.js";
import { codeDetections, mergeCodeDetections, scanCodes } from "./codeScan";
import { toPatternRules, type CustomRule } from "./customRules";
import { detectPatterns, type OCRWord } from "./detectPatterns";
import { detectFaces } from "./faceDetection";
import { findSignatures } from "./signatureDetect";
import type { Detection, Rect } from "./types";

// The scan used by every tool (Image, PDF, Batch and the post-export verifier): faces, QR codes and barcodes
// from pixels, then OCR for text patterns, then handwriting/signature shapes. Everything runs in this tab.

export type OcrWorker = Awaited<ReturnType<typeof createWorker>>;
export type RasterSource = HTMLImageElement | HTMLCanvasElement;

export async function createOcrWorker(onLog?: (info: { status?: string; progress?: number }) => void): Promise<OcrWorker> {
  return createWorker("eng", 1, onLog ? { logger: (info) => onLog({ status: info.status, progress: info.progress }) } : undefined);
}

export function sourceSize(source: RasterSource): { width: number; height: number } {
  return source instanceof HTMLImageElement
    ? { width: source.naturalWidth, height: source.naturalHeight }
    : { width: source.width, height: source.height };
}

/** Upscale and add contrast so small text is easier to read. Coordinates map back by dividing by `scale`. */
export function prepareOcrCanvas(source: RasterSource): { canvas: HTMLCanvasElement; scale: number } {
  const { width, height } = sourceSize(source);
  const scale = Math.min(2.4, 5000 / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not prepare this image for text recognition.");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < pixels.data.length; i += 4) {
    const gray = 0.299 * pixels.data[i] + 0.587 * pixels.data[i + 1] + 0.114 * pixels.data[i + 2];
    const enhanced = Math.max(0, Math.min(255, (gray - 128) * 1.18 + 128));
    pixels.data[i] = enhanced; pixels.data[i + 1] = enhanced; pixels.data[i + 2] = enhanced;
  }
  context.putImageData(pixels, 0, 0);
  return { canvas, scale };
}

type TesseractWords = Awaited<ReturnType<OcrWorker["recognize"]>>["data"]["words"];

function toOCRWords(input: TesseractWords | undefined, scale: number): OCRWord[] {
  return (input ?? []).filter((word) => word.text.trim()).map((word) => ({
    text: word.text.trim(),
    bbox: { x0: word.bbox.x0 / scale, y0: word.bbox.y0 / scale, x1: word.bbox.x1 / scale, y1: word.bbox.y1 / scale },
  }));
}

function rectOverlapShare(a: Rect, b: Rect): number {
  const iw = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const ih = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const smallerArea = Math.min(a.width * a.height, b.width * b.height);
  return smallerArea > 0 ? (iw * ih) / smallerArea : 0;
}

/**
 * Combine the two OCR passes. The normal-layout pass is the source of truth for heuristics (addresses, names);
 * the sparse-text pass only adds explicit pattern matches (phones, IDs, emails, URLs...) that the first pass missed.
 */
export function combineDetections(primaryWords: OCRWord[], sparseWords: OCRWord[], customRules: CustomRule[] = []): Detection[] {
  const options = { customRules: toPatternRules(customRules) };
  const primary = detectPatterns(primaryWords, options);
  if (!sparseWords.length) return primary;
  const supplemental = detectPatterns(sparseWords, options).filter((candidate) =>
    candidate.confidence === "Pattern match" &&
    !primary.some((existing) => {
      if (existing.category !== candidate.category) return false;
      const sameText = existing.text.replace(/\D/g, "") === candidate.text.replace(/\D/g, "") && existing.text.replace(/\D/g, "").length >= 7;
      return sameText || rectOverlapShare(existing.rect, candidate.rect) >= 0.55;
    }),
  );
  return [...primary, ...supplemental];
}

/** Custom-rule detections only, recomputed from stored OCR words (so editing a rule never needs a new scan). */
export function customDetections(primaryWords: OCRWord[], sparseWords: OCRWord[], customRules: CustomRule[], idPrefix = "custom"): Detection[] {
  if (!toPatternRules(customRules).length) return [];
  return combineDetections(primaryWords, sparseWords, customRules)
    .filter((d) => d.category === "Custom rule")
    .map((d, i) => ({ ...d, id: `${idPrefix}-${i}-${d.id}` }));
}

export type ScanOptions = {
  customRules?: CustomRule[];
  isCancelled?: () => boolean;
  onStatus?: (message: string) => void;
  /** 2 = normal + sparse-text passes with upscaling (images). 1 = single pass on the canvas as-is (PDF pages). */
  passes?: 1 | 2;
  idPrefix?: string;
};

export type ScanOutcome = {
  detections: Detection[];
  words: { primary: OCRWord[]; sparse: OCRWord[] };
  faceCount: number;
  faceError: string;
  codeCount: number;
  barcodeEngine: "ready" | "unavailable";
  signatureCount: number;
};

/** Returns null if the scan was cancelled part-way. */
export async function scanSource(worker: OcrWorker, source: RasterSource, options: ScanOptions = {}): Promise<ScanOutcome | null> {
  const cancelled = () => options.isCancelled?.() ?? false;
  const say = (message: string) => options.onStatus?.(message);
  const prefix = options.idPrefix ? `${options.idPrefix}-` : "";
  const passes = options.passes ?? 2;

  say("Looking for faces…");
  let faces: Detection[] = [];
  let faceError = "";
  try {
    faces = await detectFaces(source, options.idPrefix ? `${options.idPrefix}-face` : undefined);
  } catch (error) {
    faceError = error instanceof Error ? error.message : String(error);
  }
  if (cancelled()) return null;

  // QR codes and barcodes need no network, so they run before OCR: a code is still found if OCR data fails to load.
  say("Looking for QR codes and barcodes…");
  let codes: Detection[] = [];
  let barcodeEngine: "ready" | "unavailable" = "ready";
  try {
    const scan = await scanCodes(source, { isCancelled: cancelled });
    barcodeEngine = scan.barcodeEngine;
    codes = codeDetections(scan.hits).map((d) => ({ ...d, id: `${prefix}${d.id}` }));
  } catch {
    barcodeEngine = "unavailable";
  }
  if (cancelled()) return null;

  say("Reading text…");
  let primaryWords: OCRWord[] = [];
  let sparseWords: OCRWord[] = [];
  if (passes === 2) {
    const { canvas, scale } = prepareOcrCanvas(source);
    const first = await worker.recognize(canvas);
    if (cancelled()) return null;
    primaryWords = toOCRWords(first.data.words, scale);
    // Sparse-text mode is better for chat bubbles, captions and text scattered around screenshots.
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    try {
      const second = await worker.recognize(canvas);
      sparseWords = toOCRWords(second.data.words, scale);
    } finally {
      // Put the worker back to tesseract.js's own default so a reused worker reads the next image the same way.
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
    }
    if (cancelled()) return null;
  } else {
    const result = await worker.recognize(source);
    primaryWords = toOCRWords(result.data.words, 1);
  }

  const customRules = options.customRules ?? [];
  const text = combineDetections(primaryWords, sparseWords, customRules).map((d, i) => ({ ...d, id: `${prefix}${i}-${d.id}` }));

  say("Looking for signatures…");
  const signatures = findSignatureDetections(source, primaryWords.length ? primaryWords : sparseWords, prefix);
  // A signature box that mostly sits on a face or code is that, not handwriting.
  const keptSignatures = signatures.filter((s) => ![...faces, ...codes].some((d) => rectOverlapShare(s.rect, d.rect) > 0.5));

  return {
    detections: [...mergeCodeDetections(text, codes), ...faces, ...keptSignatures],
    words: { primary: primaryWords, sparse: sparseWords },
    faceCount: faces.length,
    faceError,
    codeCount: codes.length,
    barcodeEngine,
    signatureCount: keptSignatures.length,
  };
}

const SIGNATURE_MAX_SIDE = 1600;

function findSignatureDetections(source: RasterSource, words: OCRWord[], prefix: string): Detection[] {
  try {
    const { width, height } = sourceSize(source);
    const s = Math.min(1, SIGNATURE_MAX_SIDE / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * s));
    canvas.height = Math.max(1, Math.round(height * s));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) return [];
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(source, 0, 0, canvas.width, canvas.height);
    const data = context.getImageData(0, 0, canvas.width, canvas.height);
    const scaledWords = words.map((w) => ({ text: w.text, bbox: { x0: w.bbox.x0 * s, y0: w.bbox.y0 * s, x1: w.bbox.x1 * s, y1: w.bbox.y1 * s } }));
    return findSignatures({ data: data.data, width: data.width, height: data.height }, scaledWords).map((hit, i) => ({
      id: `${prefix}Signature-${i}-${Math.round(hit.rect.x / s)}-${Math.round(hit.rect.y / s)}`,
      category: "Signature" as const,
      text: hit.labelled ? "Possible signature (next to a signature label)" : "Possible signature or handwriting",
      confidence: "Heuristic" as const,
      rect: { x: hit.rect.x / s, y: hit.rect.y / s, width: hit.rect.width / s, height: hit.rect.height / s },
      selected: true,
    }));
  } catch {
    return [];
  }
}

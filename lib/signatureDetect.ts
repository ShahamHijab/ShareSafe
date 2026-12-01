import type { Raster } from "./codeScan";
import { COMMON_ENGLISH } from "./englishWords";
import type { OCRWord } from "./detectPatterns";
import type { Rect } from "./types";

// ---------------------------------------------------------------------------
// Signatures and handwriting.
//
// No handwriting model ships with ShareSafe, so this works from pixels and layout:
//   1. Find "ink": pixels clearly darker than their surroundings.
//   2. Erase everything OCR recognised as ordinary printed words.
//   3. Merge the remaining strokes into blobs and judge each blob's shape.
//      A signature is wide and short, sparsely filled, made of curved rather than ruler-straight strokes,
//      and not a table, chart, photo or logo.
//   4. Boxes found NEXT TO a signature label ("Signature", "Signed", "Authorised signatory", "Sincerely") get
//      much looser thresholds, because the label is strong evidence.
// This is a heuristic aid: it will miss some signatures and flag some doodles/logos. Results always go through
// the same human review as every other detection.
// ---------------------------------------------------------------------------

export type SignatureHit = { rect: Rect; labelled: boolean };

const LABEL_WORD = /^(?:signature|signatures|signed|signing|sign|signatory|sincerely|regards|yours|authori[sz]ed|witness)[:.,;]?$/i;
const STRONG_LABEL = /^(?:signature|signatures|signed|signatory|sign)[:.,;]?$/i;

/** Output coordinates are in the raster's own pixel space. Pass words already scaled to that space. */
export function findSignatures(raster: Raster, words: OCRWord[], options: { maxResults?: number } = {}): SignatureHit[] {
  const { width: W, height: H } = raster;
  if (W < 80 || H < 60) return [];
  const gray = toGray(raster);
  const ink = adaptiveInk(gray, W, H);

  let inkCount = 0;
  for (let i = 0; i < ink.length; i++) inkCount += ink[i];
  // Photographs and dark screenshots are mostly "ink" under this test; signatures live on clean paper.
  if (inkCount / ink.length > 0.22) return [];

  // Erase printed text. Words that look like handwriting junk are kept as ink.
  const textHeights: number[] = [];
  for (const word of words) {
    if (!isRealWord(word.text)) continue;
    textHeights.push(word.bbox.y1 - word.bbox.y0);
    const pad = 2;
    const x0 = Math.max(0, Math.floor(word.bbox.x0 - pad)), x1 = Math.min(W, Math.ceil(word.bbox.x1 + pad));
    const y0 = Math.max(0, Math.floor(word.bbox.y0 - pad)), y1 = Math.min(H, Math.ceil(word.bbox.y1 + pad));
    for (let y = y0; y < y1; y++) ink.fill(0, y * W + x0, y * W + x1);
  }
  textHeights.sort((a, b) => a - b);
  const medianText = textHeights.length ? textHeights[Math.floor(textHeights.length / 2)] : 14;

  const longLine = longStraightRuns(ink, W, H, Math.max(28, Math.round(W * 0.03)));
  const rx = clamp(Math.round(medianText * 0.55), 3, 14);
  const ry = clamp(Math.round(rx / 2), 2, 7);
  const merged = dilate(ink, W, H, rx, ry);
  const blobs = components(merged, ink, longLine, W, H);

  const hits: SignatureHit[] = [];

  // Labelled signatures: ink in the window above, or to the right of, a signature label.
  for (const word of words) {
    if (!LABEL_WORD.test(word.text.trim())) continue;
    const strong = STRONG_LABEL.test(word.text.trim());
    const lh = Math.max(8, word.bbox.y1 - word.bbox.y0);
    const lw = Math.max(lh, word.bbox.x1 - word.bbox.x0);
    const windows: Rect[] = [
      // Above the label (a line to sign on, with the caption underneath).
      { x: word.bbox.x0 - lw * 0.4, y: word.bbox.y0 - lh * 7, width: Math.max(lw * 5, W * 0.28), height: lh * 7.2 },
      // To the right of the label ("Signature: ______").
      { x: word.bbox.x1 + lh * 0.2, y: word.bbox.y0 - lh * 3, width: Math.max(lw * 8, W * 0.35), height: lh * 6 },
      // Below the label ("Sincerely," then the signature).
      ...(strong ? [] : [{ x: word.bbox.x0 - lw * 0.2, y: word.bbox.y1, width: Math.max(lw * 5, W * 0.28), height: lh * 6 }]),
    ];
    for (const window of windows) {
      const inside = blobs.filter((blob) => {
        const cx = blob.x + blob.width / 2, cy = blob.y + blob.height / 2;
        return cx >= window.x && cx <= window.x + window.width && cy >= window.y && cy <= window.y + window.height && labelledShape(blob, W, H);
      });
      if (!inside.length) continue;
      const rect = pad(unionRect(inside), 5, W, H);
      if (!hits.some((hit) => overlapRatio(rect, hit.rect) > 0.5)) hits.push({ rect, labelled: true });
      break; // first window with ink wins: above, then right, then below
    }
  }

  // Unlabelled: only strongly signature-shaped blobs.
  const candidates = blobs
    .filter((blob) => freeShape(blob, W, H))
    .filter((blob) => !hits.some((hit) => overlapRatio(blob, hit.rect) > 0.3))
    .sort((a, b) => b.ink - a.ink)
    .slice(0, 3);
  for (const blob of candidates) hits.push({ rect: pad(blob, 5, W, H), labelled: false });

  return hits.slice(0, options.maxResults ?? 6);
}

// ---- shape tests ------------------------------------------------------------------------------------------

type Blob = Rect & { ink: number; lineFraction: number };

function labelledShape(blob: Blob, W: number, H: number): boolean {
  const aspect = blob.width / Math.max(1, blob.height);
  const fill = blob.ink / Math.max(1, blob.width * blob.height);
  if (blob.ink < 40 || blob.width < 22 || blob.height < 8) return false;
  if (blob.width > W * 0.7 || blob.height > H * 0.3) return false;
  if (blob.lineFraction > 0.92) return false; // a ruler-straight underline or box edge, not handwriting
  return aspect >= 0.8 && fill >= 0.015 && fill <= 0.6;
}

function freeShape(blob: Blob, W: number, H: number): boolean {
  const aspect = blob.width / Math.max(1, blob.height);
  const fill = blob.ink / Math.max(1, blob.width * blob.height);
  if (blob.ink < 150) return false;
  if (blob.width < Math.max(70, W * 0.06) || blob.height < Math.max(18, H * 0.012)) return false;
  if (blob.width > W * 0.55 || blob.height > H * 0.22) return false;
  if (aspect < 1.2 || aspect > 9) return false;
  if (fill < 0.03 || fill > 0.4) return false;
  return blob.lineFraction < 0.3; // tables, charts and boxes are mostly straight lines
}

// ---- pixel work -------------------------------------------------------------------------------------------

function toGray(r: Raster): Uint8ClampedArray {
  const out = new Uint8ClampedArray(r.width * r.height);
  const d = r.data;
  for (let i = 0, p = 0; i < out.length; i++, p += 4) {
    const a = d[p + 3] / 255;
    // Composite onto white so transparent pixels count as paper.
    out[i] = 0.299 * (d[p] * a + 255 * (1 - a)) + 0.587 * (d[p + 1] * a + 255 * (1 - a)) + 0.114 * (d[p + 2] * a + 255 * (1 - a));
  }
  return out;
}

/** Pixels clearly darker than the local average (integral-image box mean). Returns a 0/1 map. */
function adaptiveInk(gray: Uint8ClampedArray, W: number, H: number): Uint8Array {
  const radius = clamp(Math.round(Math.min(W, H) / 40), 8, 30);
  const integral = new Float64Array((W + 1) * (H + 1));
  for (let y = 0; y < H; y++) {
    let row = 0;
    for (let x = 0; x < W; x++) {
      row += gray[y * W + x];
      integral[(y + 1) * (W + 1) + x + 1] = integral[y * (W + 1) + x + 1] + row;
    }
  }
  const ink = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const y0 = Math.max(0, y - radius), y1 = Math.min(H, y + radius + 1);
    for (let x = 0; x < W; x++) {
      const x0 = Math.max(0, x - radius), x1 = Math.min(W, x + radius + 1);
      const sum = integral[y1 * (W + 1) + x1] - integral[y0 * (W + 1) + x1] - integral[y1 * (W + 1) + x0] + integral[y0 * (W + 1) + x0];
      const mean = sum / ((x1 - x0) * (y1 - y0));
      const g = gray[y * W + x];
      if (mean - g > 28 && g < 175) ink[y * W + x] = 1;
    }
  }
  return ink;
}

/** Marks ink pixels that belong to a perfectly horizontal or vertical run of at least `minRun` pixels. */
function longStraightRuns(ink: Uint8Array, W: number, H: number, minRun: number): Uint8Array {
  const mark = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    let x = 0;
    while (x < W) {
      if (!ink[y * W + x]) { x++; continue; }
      let e = x;
      while (e < W && ink[y * W + e]) e++;
      if (e - x >= minRun) mark.fill(1, y * W + x, y * W + e);
      x = e;
    }
  }
  for (let x = 0; x < W; x++) {
    let y = 0;
    while (y < H) {
      if (!ink[y * W + x]) { y++; continue; }
      let e = y;
      while (e < H && ink[e * W + x]) e++;
      if (e - y >= minRun) for (let k = y; k < e; k++) mark[k * W + x] = 1;
      y = e;
    }
  }
  return mark;
}

/** Binary dilation with a (2rx+1) x (2ry+1) box, using running sums. */
function dilate(src: Uint8Array, W: number, H: number, rx: number, ry: number): Uint8Array {
  const horizontal = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    let count = 0;
    for (let x = -rx; x < W; x++) {
      const add = x + rx;
      if (add < W && src[y * W + add]) count++;
      const drop = x - rx - 1;
      if (drop >= 0 && src[y * W + drop]) count--;
      if (x >= 0 && count > 0) horizontal[y * W + x] = 1;
    }
  }
  const out = new Uint8Array(W * H);
  for (let x = 0; x < W; x++) {
    let count = 0;
    for (let y = -ry; y < H; y++) {
      const add = y + ry;
      if (add < H && horizontal[add * W + x]) count++;
      const drop = y - ry - 1;
      if (drop >= 0 && horizontal[drop * W + x]) count--;
      if (y >= 0 && count > 0) out[y * W + x] = 1;
    }
  }
  return out;
}

function components(merged: Uint8Array, ink: Uint8Array, longLine: Uint8Array, W: number, H: number): Blob[] {
  const seen = new Uint8Array(W * H);
  const stack = new Int32Array(W * H);
  const blobs: Blob[] = [];
  for (let start = 0; start < merged.length; start++) {
    if (!merged[start] || seen[start]) continue;
    let sp = 0;
    stack[sp++] = start;
    seen[start] = 1;
    let minX = W, minY = H, maxX = 0, maxY = 0, inkPixels = 0, linePixels = 0;
    while (sp) {
      const p = stack[--sp];
      const x = p % W, y = (p - x) / W;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (ink[p]) { inkPixels++; if (longLine[p]) linePixels++; }
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= H) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= W || (dx === 0 && dy === 0)) continue;
          const q = ny * W + nx;
          if (merged[q] && !seen[q]) { seen[q] = 1; stack[sp++] = q; }
        }
      }
    }
    if (inkPixels === 0) continue;
    blobs.push({ x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1, ink: inkPixels, lineFraction: linePixels / inkPixels });
  }
  return blobs;
}

// ---- helpers ----------------------------------------------------------------------------------------------

/** Ordinary printed words (dictionary words, numbers, plain capitalised names). Handwriting reads as junk. */
function isRealWord(text: string): boolean {
  const t = text.trim().replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
  if (!t) return false;
  if (/^\d[\d,./:-]*$/.test(t)) return true;
  if (!/^[A-Za-z][a-z]*$|^[A-Z]+$/.test(t)) return false; // mixed case like "mBf" is junk
  if (t.length <= 2) return false; // too short to trust; small blobs are filtered by size anyway
  return COMMON_ENGLISH.has(t.toLowerCase()) || /^[A-Z][a-z]{2,}$/.test(t) || /^[A-Z]{2,}$/.test(t);
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

function unionRect(rects: Rect[]): Rect {
  const x0 = Math.min(...rects.map((r) => r.x)), y0 = Math.min(...rects.map((r) => r.y));
  const x1 = Math.max(...rects.map((r) => r.x + r.width)), y1 = Math.max(...rects.map((r) => r.y + r.height));
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

function pad(r: Rect, amount: number, W: number, H: number): Rect {
  const x = Math.max(0, r.x - amount), y = Math.max(0, r.y - amount);
  return { x, y, width: Math.min(W, r.x + r.width + amount) - x, height: Math.min(H, r.y + r.height + amount) - y };
}

function overlapRatio(a: Rect, b: Rect): number {
  const w = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  const smaller = Math.min(a.width * a.height, b.width * b.height);
  return smaller > 0 ? (w * h) / smaller : 0;
}

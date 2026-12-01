import type { Raster } from "./codeScan";
import type { Category, Detection, Rect } from "./types";

// Redaction verification: after an export is produced, check the OUTPUT itself rather than trusting the editor.
//   1. Blackout check (pixel-exact): every box the person chose to hide must be pure black in the exported pixels.
//   2. Re-scan: run the same detectors over the exported pixels. Anything sensitive that is still visible and was
//      not deliberately left alone is reported as a possible leak.
// The pure parts live here (and are unit-tested); the browser glue that decodes the export and re-scans it is in
// verifyExport.ts.

export type BlackoutResult = {
  boxes: number;
  ok: number;
  failures: { rect: Rect; badPixels: number; totalPixels: number }[];
};

/**
 * The pixel rectangle that actually gets painted for a box. It always covers the whole box (floor the near edges,
 * ceil the far edges), so no sliver of the original shows at a fractional edge. Exporters and the verifier share it.
 */
export function pixelRect(rect: Rect, width: number, height: number) {
  const x0 = Math.max(0, Math.floor(rect.x));
  const y0 = Math.max(0, Math.floor(rect.y));
  const x1 = Math.min(width, Math.ceil(rect.x + rect.width));
  const y1 = Math.min(height, Math.ceil(rect.y + rect.height));
  return { x0, y0, x1, y1 };
}

export function verifyBlackout(raster: Raster, rects: Rect[]): BlackoutResult {
  const failures: BlackoutResult["failures"] = [];
  let boxes = 0;
  for (const rect of rects) {
    const { x0, y0, x1, y1 } = pixelRect(rect, raster.width, raster.height);
    if (x1 <= x0 || y1 <= y0) continue; // a box with no area on the page hides nothing and needs no check
    boxes++;
    let bad = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * raster.width + x) * 4;
        if (raster.data[i] !== 0 || raster.data[i + 1] !== 0 || raster.data[i + 2] !== 0 || raster.data[i + 3] !== 255) bad++;
      }
    }
    if (bad) failures.push({ rect, badPixels: bad, totalPixels: (x1 - x0) * (y1 - y0) });
  }
  return { boxes, ok: boxes - failures.length, failures };
}

export type Finding = {
  category: Category;
  text: string;
  rect: Rect;
  /** "leak": visible and not accounted for. "kept": visible because the person chose not to hide it. */
  kind: "leak" | "kept";
  /** Why it is a leak, shown to the person. */
  reason?: string;
};

function share(inner: Rect, outer: Rect): number {
  const w = Math.max(0, Math.min(inner.x + inner.width, outer.x + outer.width) - Math.max(inner.x, outer.x));
  const h = Math.max(0, Math.min(inner.y + inner.height, outer.y + outer.height) - Math.max(inner.y, outer.y));
  const area = inner.width * inner.height;
  return area > 0 ? (w * h) / area : 0;
}

/**
 * Sort what a re-scan of the export found.
 *  - Inside a hidden box: ignored (the pixels there are black, OCR just reads noise around the edges).
 *  - On top of something the person chose NOT to hide: "kept" (their decision, listed for transparency).
 *  - Anything else: a possible leak. If it partly overlaps a hidden box, the box missed part of it.
 */
export function classifyFindings(found: Detection[], original: Detection[]): Finding[] {
  const hidden = original.filter((d) => d.selected);
  const kept = original.filter((d) => !d.selected);
  const out: Finding[] = [];
  for (const f of found) {
    if (hidden.some((h) => share(f.rect, h.rect) >= 0.8)) continue;
    const onKept = kept.some((k) => share(f.rect, k.rect) >= 0.5 || share(k.rect, f.rect) >= 0.5);
    if (onKept) { out.push({ category: f.category, text: f.text, rect: f.rect, kind: "kept" }); continue; }
    const touchesHidden = hidden.some((h) => share(f.rect, h.rect) > 0.05);
    out.push({
      category: f.category,
      text: f.text,
      rect: f.rect,
      kind: "leak",
      reason: touchesHidden ? "A hidden box covers only part of this." : "Found in the exported file but not in your list.",
    });
  }
  return out;
}

export type VerifyReport = {
  blackout: BlackoutResult;
  findings: Finding[];
  /** False when only the pixel check ran (for example if text recognition could not start). */
  rescanned: boolean;
  /** Extra checks for the file format (PDF: no text layer, no metadata), as plain sentences. */
  extraChecks: { label: string; ok: boolean; detail?: string }[];
  note?: string;
};

export function reportIsClean(report: VerifyReport): boolean {
  return report.blackout.failures.length === 0 && !report.findings.some((f) => f.kind === "leak") && report.extraChecks.every((c) => c.ok);
}

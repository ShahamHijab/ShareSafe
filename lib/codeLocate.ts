import type { Rect } from "./types";

// ---------------------------------------------------------------------------
// Decode-free code locator.
//
// Decoders (jsQR / zxing) only report a code they can fully read. For a redaction tool that is the
// wrong test: a blurry, small, glared, partly covered, damaged or unusual code is just as sensitive
// as a clean one. This module finds code-shaped regions from their *structure* alone:
//   * QR codes      - the three 1:1:3:1:1 corner squares (works rotated and inverted).
//   * 1D barcodes   - many tall bars whose widths sit on one module grid.
//   * other 2D codes (Data Matrix, Aztec, PDF417, dot codes, damaged QR) - a compact block of dense
//     modules whose edges line up on a regular grid in both directions. Text never does that.
// It is deliberately conservative about text: normal paragraphs, tables and UI must not light up.
// ---------------------------------------------------------------------------

export type LocatorRaster = { data: Uint8ClampedArray; width: number; height: number };
export type Located = { rect: Rect; kind: "QR code" | "Barcode"; format: string };

const MAX_ANALYSIS = 2400;

// ---- preparation ----

function toGray(raster: LocatorRaster): { gray: Uint8Array; width: number; height: number; factor: number } {
  const factor = Math.max(1, Math.ceil(Math.max(raster.width, raster.height) / MAX_ANALYSIS));
  const width = Math.floor(raster.width / factor);
  const height = Math.floor(raster.height / factor);
  const gray = new Uint8Array(width * height);
  const d = raster.data;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      for (let dy = 0; dy < factor; dy++) {
        for (let dx = 0; dx < factor; dx++) {
          const o = ((y * factor + dy) * raster.width + (x * factor + dx)) * 4;
          sum += d[o] * 0.299 + d[o + 1] * 0.587 + d[o + 2] * 0.114;
        }
      }
      gray[y * width + x] = Math.round(sum / (factor * factor));
    }
  }
  return { gray, width, height, factor };
}

function halve(gray: Uint8Array, width: number, height: number) {
  const w = width >> 1;
  const h = height >> 1;
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = 2 * y * width + 2 * x;
      out[y * w + x] = (gray[o] + gray[o + 1] + gray[o + width] + gray[o + width + 1]) >> 2;
    }
  }
  return { gray: out, width: w, height: h };
}

/** 1 = ink-like (darker than its surroundings, or plainly dark), 0 = background-like. */
function binarize(gray: Uint8Array, width: number, height: number): Uint8Array {
  const r = Math.max(8, Math.min(48, Math.round(Math.max(width, height) / 25)));
  const stride = width + 1;
  const integral = new Float64Array(stride * (height + 1));
  for (let y = 0; y < height; y++) {
    let row = 0;
    for (let x = 0; x < width; x++) {
      row += gray[y * width + x];
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + row;
    }
  }
  const bin = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(height, y + r + 1);
    for (let x = 0; x < width; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(width, x + r + 1);
      const sum = integral[y1 * stride + x1] - integral[y0 * stride + x1] - integral[y1 * stride + x0] + integral[y0 * stride + x0];
      const mean = sum / ((x1 - x0) * (y1 - y0));
      const g = gray[y * width + x];
      bin[y * width + x] = g < mean - 10 || g < 70 ? 1 : 0;
    }
  }
  return bin;
}

// ---- QR finder patterns ----

type Finder = { x: number; y: number; m: number; n: number };

/** The five runs around index i look like 1:1:3:1:1; returns the module size or 0. */
function finderRatio(a: number, b: number, c: number, d: number, e: number): number {
  const total = a + b + c + d + e;
  const m = total / 7;
  if (m < 1.5) return 0;
  const tol = m * 0.55;
  if (Math.abs(a - m) > tol || Math.abs(b - m) > tol || Math.abs(d - m) > tol || Math.abs(e - m) > tol) return 0;
  if (Math.abs(c - 3 * m) > 1.6 * m) return 0;
  return m;
}

/** Walk from (x, y) along (dx, dy) while the pixel keeps `color`; returns the number of steps taken. */
function walk(bin: Uint8Array, width: number, height: number, x: number, y: number, dx: number, dy: number, color: number): number {
  let n = 0;
  while (x >= 0 && y >= 0 && x < width && y < height && bin[y * width + x] === color) { x += dx; y += dy; n++; }
  return n;
}

/** Vertical 1:1:3:1:1 check through (x, y); returns {m, cy} or null. */
function verticalFinder(bin: Uint8Array, width: number, height: number, x: number, y: number) {
  const color = bin[y * width + x];
  const up2 = walk(bin, width, height, x, y, 0, -1, color);
  const down2 = walk(bin, width, height, x, y + 1, 0, 1, color);
  const centre = up2 + down2;
  const upY = y - up2, downY = y + 1 + down2;
  const other = 1 - color;
  const up1 = upY >= 0 ? walk(bin, width, height, x, upY, 0, -1, other) : 0;
  const down1 = downY < height ? walk(bin, width, height, x, downY, 0, 1, other) : 0;
  const up0 = up1 && upY - up1 >= 0 ? walk(bin, width, height, x, upY - up1, 0, -1, color) : 0;
  const down0 = down1 && downY + down1 < height ? walk(bin, width, height, x, downY + down1, 0, 1, color) : 0;
  if (!up0 || !down0) return null;
  const m = finderRatio(up0, up1, centre, down1, down0);
  if (!m) return null;
  return { m, cy: (upY + downY) / 2 };
}

function findFinders(bin: Uint8Array, width: number, height: number): Finder[] {
  const clusters: Finder[] = [];
  const runStart: number[] = [];
  const runLen: number[] = [];
  for (let y = 0; y < height; y++) {
    runStart.length = 0;
    runLen.length = 0;
    const row = y * width;
    let start = 0;
    for (let x = 1; x <= width; x++) {
      if (x === width || bin[row + x] !== bin[row + x - 1]) {
        runStart.push(start);
        runLen.push(x - start);
        start = x;
      }
    }
    for (let i = 0; i + 4 < runLen.length; i++) {
      const m = finderRatio(runLen[i], runLen[i + 1], runLen[i + 2], runLen[i + 3], runLen[i + 4]);
      if (!m) continue;
      const cx = Math.round(runStart[i + 2] + runLen[i + 2] / 2 - 0.5);
      const v = verticalFinder(bin, width, height, cx, y);
      if (!v) continue;
      const mm = (m + v.m) / 2;
      if (v.m / m > 1.7 || m / v.m > 1.7) continue;
      const hit = clusters.find((c) => Math.abs(c.x - cx) < c.m * 1.5 && Math.abs(c.y - v.cy) < c.m * 1.5 && Math.abs(c.m - mm) < c.m * 0.5);
      if (hit) {
        hit.x = (hit.x * hit.n + cx) / (hit.n + 1);
        hit.y = (hit.y * hit.n + v.cy) / (hit.n + 1);
        hit.m = (hit.m * hit.n + mm) / (hit.n + 1);
        hit.n++;
      } else clusters.push({ x: cx, y: v.cy, m: mm, n: 1 });
    }
  }
  return clusters.filter((c) => c.n >= Math.max(2, c.m * 0.8));
}

function transitionsIn(bin: Uint8Array, width: number, height: number, r: Rect): number {
  const x0 = Math.max(0, Math.floor(r.x)), x1 = Math.min(width - 1, Math.ceil(r.x + r.width));
  const y0 = Math.max(0, Math.floor(r.y)), y1 = Math.min(height, Math.ceil(r.y + r.height));
  let n = 0;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (bin[y * width + x] !== bin[y * width + x + 1]) n++;
  return n;
}

function locateQR(bin: Uint8Array, width: number, height: number): Rect[] {
  const f = findFinders(bin, width, height);
  // Corner-square-like patterns that fall inside a box but belong to no member of it. A genuine code can
  // contain one or two by accident in its data; a box that spans several neighbouring codes holds many.
  const foreignCount = (box: Rect, ...own: number[]) =>
    f.filter((p, idx) => !own.includes(idx) && p.x > box.x && p.x < box.x + box.width && p.y > box.y && p.y < box.y + box.height).length;
  const hasForeign = (box: Rect, ...own: number[]) => foreignCount(box, ...own) >= 4;
  const used = new Set<number>();
  const out: Rect[] = [];
  const ext = (m: number, ax: number, ay: number) => {
    const len = Math.hypot(ax, ay) || 1;
    return 3.5 * m * (Math.abs(ax / len) + Math.abs(ay / len));
  };
  const boxOf = (pts: { x: number; y: number; e: number }[]): Rect => {
    const x0 = Math.min(...pts.map((p) => p.x - p.e)), x1 = Math.max(...pts.map((p) => p.x + p.e));
    const y0 = Math.min(...pts.map((p) => p.y - p.e)), y1 = Math.max(...pts.map((p) => p.y + p.e));
    return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  };

  // Triples: a right-angle corner with two equal legs.
  const triples: { i: number; j: number; k: number; score: number }[] = [];
  for (let c = 0; c < f.length; c++) {
    for (let i = 0; i < f.length; i++) {
      for (let j = i + 1; j < f.length; j++) {
        if (i === c || j === c) continue;
        const A = f[c], B = f[i], C = f[j];
        const m = (A.m + B.m + C.m) / 3;
        if ([A, B, C].some((p) => Math.abs(p.m - m) > m * 0.45)) continue;
        const l1 = Math.hypot(B.x - A.x, B.y - A.y), l2 = Math.hypot(C.x - A.x, C.y - A.y);
        if (l1 / m < 12 || l1 / m > 190 || l2 / m < 12 || l2 / m > 190) continue;
        if (Math.max(l1, l2) / Math.min(l1, l2) > 1.3) continue;
        const dot = ((B.x - A.x) * (C.x - A.x) + (B.y - A.y) * (C.y - A.y)) / (l1 * l2);
        if (Math.abs(dot) > 0.3) continue;
        triples.push({ i, j, k: c, score: Math.abs(dot) + Math.abs(l1 - l2) / Math.max(l1, l2) });
      }
    }
  }
  triples.sort((a, b) => a.score - b.score);
  for (const t of triples) {
    if (used.has(t.i) || used.has(t.j) || used.has(t.k)) continue;
    const A = f[t.k], B = f[t.i], C = f[t.j];
    const p4 = { x: B.x + C.x - A.x, y: B.y + C.y - A.y };
    const m = (A.m + B.m + C.m) / 3;
    const ax = B.x - A.x, ay = B.y - A.y;
    const e = ext(m, ax, ay);
    const box = boxOf([{ ...A, e }, { ...B, e }, { ...C, e }, { ...p4, e }]);
    // A real code owns exactly its three corner squares. Another one inside means we joined squares of
    // different neighbouring codes.
    if (foreignCount(box, t.i, t.j, t.k) >= 3) continue;
    out.push(box);
    used.add(t.i); used.add(t.j); used.add(t.k);
  }

  // Pairs: the third corner square is covered or damaged. Pick the side that actually holds modules.
  for (let i = 0; i < f.length; i++) {
    for (let j = i + 1; j < f.length; j++) {
      if (used.has(i) || used.has(j)) continue;
      const A = f[i], B = f[j];
      const m = (A.m + B.m) / 2;
      if (Math.abs(A.m - B.m) > m * 0.4) continue;
      const dx = B.x - A.x, dy = B.y - A.y;
      const d = Math.hypot(dx, dy);
      if (d / m < 12 || d / m > 190) continue;
      const e = 3.5 * m;
      // Diagonal pair (top-right + bottom-left, say): the two squares span the whole code.
      if (Math.abs(Math.abs(dx) - Math.abs(dy)) < d * 0.2 && Math.abs(dx) > d * 0.5) {
        const rect = boxOf([{ ...A, e }, { ...B, e }]);
        if (!hasForeign(rect, i, j) && transitionsIn(bin, width, height, rect) >= rect.width * rect.height * 0.04 / Math.max(1, m * 0.5)) {
          out.push(rect);
          used.add(i); used.add(j);
        }
        continue;
      }
      const aligned = Math.abs(dx) < d * 0.15 || Math.abs(dy) < d * 0.15;
      if (!aligned) continue;
      const nx = -dy, ny = dx; // perpendicular, length d
      const candidates = [1, -1].map((s) => {
        const C = { x: A.x + s * nx, y: A.y + s * ny };
        const D = { x: B.x + s * nx, y: B.y + s * ny };
        const rect = boxOf([{ ...A, e }, { ...B, e }, { ...C, e }, { ...D, e }]);
        return { rect, t: transitionsIn(bin, width, height, rect) };
      });
      const clean = candidates.filter((c) => !hasForeign(c.rect, i, j));
      if (!clean.length) continue;
      const best = clean.reduce((a, b) => (a.t >= b.t ? a : b));
      const area = best.rect.width * best.rect.height;
      if (best.t < area * 0.04 / Math.max(1, m * 0.5)) continue; // empty square: not a code
      out.push(best.rect);
      used.add(i); used.add(j);
    }
  }
  return out;
}

// ---- 1D barcodes ----

function locateBars(bin: Uint8Array, width: number, height: number): Rect[] {
  const LMIN = 14;
  const vlen = new Uint16Array(width * height);
  for (let x = 0; x < width; x++) {
    let y = 0;
    while (y < height) {
      let e = y;
      while (e + 1 < height && bin[(e + 1) * width + x] === bin[y * width + x]) e++;
      const len = Math.min(65535, e - y + 1);
      for (let k = y; k <= e; k++) vlen[k * width + x] = len;
      y = e + 1;
    }
  }
  type Region = { x0: number; x1: number; y0: number; y1: number; last: number };
  const active: Region[] = [];
  const done: Region[] = [];
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const found: { x0: number; x1: number }[] = [];
    let x = 0;
    while (x < width) {
      if (vlen[row + x] < LMIN) { x++; continue; }
      let e = x;
      while (e + 1 < width && vlen[row + e + 1] >= LMIN) e++;
      // transitions inside [x, e]
      const edges: number[] = [];
      for (let k = x; k < e; k++) if (bin[row + k] !== bin[row + k + 1]) edges.push(k + 1);
      if (edges.length >= 12) {
        const runs: number[] = [];
        for (let k = 1; k < edges.length; k++) runs.push(edges[k] - edges[k - 1]);
        const sorted = [...runs].sort((a, b) => a - b);
        const m = Math.max(1, sorted[Math.floor(sorted.length * 0.1)]);
        if (m <= 24) {
          // Split wherever a run is too wide to be a bar or gap: separate shapes must not merge.
          let from = 0;
          for (let k = 0; k <= runs.length; k++) {
            if (k === runs.length || runs[k] > 10 * m) {
              if (k - from >= 11) {
                const x0 = edges[from], x1 = edges[k];
                if (x1 - x0 >= 24) found.push({ x0, x1 });
              }
              from = k + 1;
            }
          }
        }
      }
      x = e + 1;
    }
    for (const seg of found) {
      const hit = active.find((r) => {
        const ov = Math.min(r.x1, seg.x1) - Math.max(r.x0, seg.x0);
        return ov > 0.6 * Math.min(r.x1 - r.x0, seg.x1 - seg.x0) && y - r.last <= 2;
      });
      if (hit) { hit.x0 = Math.min(hit.x0, seg.x0); hit.x1 = Math.max(hit.x1, seg.x1); hit.y1 = y; hit.last = y; }
      else active.push({ x0: seg.x0, x1: seg.x1, y0: y, y1: y, last: y });
    }
    for (let i = active.length - 1; i >= 0; i--) {
      if (y - active[i].last > 2) { done.push(active[i]); active.splice(i, 1); }
    }
  }
  done.push(...active);
  const rects = done
    .filter((r) => r.y1 - r.y0 + 1 >= LMIN)
    .map((r) => ({ x: r.x0, y: r.y0, width: r.x1 - r.x0, height: r.y1 - r.y0 + 1 }));
  // A bar code split by one unusually wide bar comes back in pieces: stitch neighbours on the same band.
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        const a = rects[i], b = rects[j];
        const vOv = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
        const gap = Math.max(a.x, b.x) - Math.min(a.x + a.width, b.x + b.width);
        if (vOv >= 0.7 * Math.min(a.height, b.height) && gap <= Math.max(8, 0.1 * (a.width + b.width))) {
          const x0 = Math.min(a.x, b.x), y0 = Math.min(a.y, b.y);
          rects[i] = { x: x0, y: y0, width: Math.max(a.x + a.width, b.x + b.width) - x0, height: Math.max(a.y + a.height, b.y + b.height) - y0 };
          rects.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }
  return rects;
}

// ---- other dense 2D codes ----

/** How strongly the transition positions line up on a single regular pitch (0 = random, 1 = perfect). */
function gridCoherence(positions: number[]): { r: number; m: number } {
  if (positions.length < 40) return { r: 0, m: 0 };
  const step = Math.max(1, Math.floor(positions.length / 4000));
  let best = 0, bestM = 0;
  for (let m = 2; m <= 40; m += 0.25) {
    let c = 0, s = 0, n = 0;
    for (let i = 0; i < positions.length; i += step) {
      const a = (2 * Math.PI * positions[i]) / m;
      c += Math.cos(a); s += Math.sin(a); n++;
    }
    const r = Math.hypot(c, s) / n;
    if (r > best) { best = r; bestM = m; }
  }
  return { r: best, m: bestM };
}

function locateDense(bin: Uint8Array, width: number, height: number): Rect[] {
  const G = 6;
  const cw = Math.floor(width / G), ch = Math.floor(height / G);
  if (cw < 5 || ch < 5) return [];
  const active = new Uint8Array(cw * ch);
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      let tx = 0, ty = 0;
      for (let y = 0; y < G; y++) {
        for (let x = 0; x < G; x++) {
          const o = (cy * G + y) * width + cx * G + x;
          if (x < G - 1 && bin[o] !== bin[o + 1]) tx++;
          if (y < G - 1 && bin[o] !== bin[o + width]) ty++;
        }
      }
      active[cy * cw + cx] = tx >= 3 && ty >= 3 ? 1 : 0;
    }
  }
  // Solid dark/light blocks inside a code have no edges of their own: close those gaps by growing the
  // active cells by one, group, then measure everything on the shrunk box.
  const grown = new Uint8Array(cw * ch);
  for (let cy = 0; cy < ch; cy++) {
    for (let cx = 0; cx < cw; cx++) {
      if (!active[cy * cw + cx]) continue;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const nx = cx + dx, ny = cy + dy;
        if (nx >= 0 && ny >= 0 && nx < cw && ny < ch) grown[ny * cw + nx] = 1;
      }
    }
  }
  const seen = new Uint8Array(cw * ch);
  const out: Rect[] = [];
  for (let s = 0; s < grown.length; s++) {
    if (!grown[s] || seen[s]) continue;
    const stack = [s];
    seen[s] = 1;
    let x0 = cw, x1 = -1, y0 = ch, y1 = -1;
    while (stack.length) {
      const p = stack.pop() as number;
      const px = p % cw, py = (p - px) / cw;
      if (active[p]) { if (px < x0) x0 = px; if (px > x1) x1 = px; if (py < y0) y0 = py; if (py > y1) y1 = py; }
      for (const [nx, ny] of [[px + 1, py], [px - 1, py], [px, py + 1], [px, py - 1]]) {
        if (nx < 0 || ny < 0 || nx >= cw || ny >= ch) continue;
        const q = ny * cw + nx;
        if (grown[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
      }
    }
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    if (w < 1 || h < 1) continue;
    if (w * G < 24 || h * G < 24) continue;
    if (w * G > width * 0.6 || h * G > height * 0.6) continue;
    const aspect = w / h;
    if (aspect > 4 || aspect < 0.25) continue;
        let count = 0;
    for (let cy = y0; cy <= y1; cy++) for (let cx = x0; cx <= x1; cx++) count += active[cy * cw + cx];
    const fill = count / (w * h);
    if (fill < 0.25) continue;
    const rect = { x: x0 * G, y: y0 * G, width: w * G, height: h * G };
    const xs: number[] = [], ys: number[] = [];
    for (let y = rect.y; y < rect.y + rect.height - 1; y++) {
      for (let x = rect.x; x < rect.x + rect.width - 1; x++) {
        const o = y * width + x;
        if (bin[o] !== bin[o + 1]) xs.push(x + 0.5);
        if (bin[o] !== bin[o + width]) ys.push(y + 0.5);
      }
    }
    const gx = gridCoherence(xs), gy = gridCoherence(ys);
    // Real modules are square: the pitch must agree in both directions (text has char width != line pitch).
    if (gx.r >= 0.45 && gy.r >= 0.45 && Math.abs(gx.m - gy.m) <= 0.3 * Math.min(gx.m, gy.m)) out.push(rect);
  }
  return out;
}

// ---- grow a box to everything that is still part of the code ----

/** Fraction of ink along a line of the binary image. */
function inkAlong(bin: Uint8Array, width: number, height: number, horizontal: boolean, at: number, from: number, to: number): number {
  let n = 0, total = 0;
  for (let k = Math.max(0, Math.floor(from)); k < Math.min(horizontal ? width : height, Math.ceil(to)); k++) {
    n += horizontal ? bin[at * width + k] : bin[k * width + at];
    total++;
  }
  return total ? n / total : 0;
}

/**
 * Solid end-bars, a Data Matrix "L", or the printed digits under a barcode have no edges of their own and
 * are easy to leave half-covered. Grow each side while ink keeps appearing within a short gap.
 */
function growToInk(bin: Uint8Array, width: number, height: number, r: Rect, opts: { sides: ("l" | "r" | "t" | "b")[]; threshold: number; gap: number; maxFrac: number }): Rect {
  let { x, y } = r;
  let x1 = r.x + r.width, y1 = r.y + r.height;
  const w0 = r.width, h0 = r.height;
  for (const side of opts.sides) {
    const horizontal = side === "t" || side === "b"; // a row scan for top/bottom, a column scan for left/right
    const limit = (horizontal ? h0 : w0) * opts.maxFrac;
    const dir = side === "l" || side === "t" ? -1 : 1;
    let pos = Math.round(dir < 0 ? (horizontal ? y : x) - 1 : (horizontal ? y1 : x1));
    let last: number | null = null;
    let miss = 0;
    const start = pos;
    while (pos >= 0 && pos < (horizontal ? height : width) && Math.abs(pos - start) <= limit) {
      const ink = horizontal ? inkAlong(bin, width, height, true, pos, x, x1) : inkAlong(bin, width, height, false, pos, y, y1);
      if (ink >= opts.threshold) { last = pos; miss = 0; } else if (++miss > opts.gap) break;
      pos += dir;
    }
    if (last !== null) {
      if (side === "l") x = last; else if (side === "r") x1 = last + 1;
      else if (side === "t") y = last; else y1 = last + 1;
    }
  }
  return { x, y, width: x1 - x, height: y1 - y };
}

// ---- combine ----

function shareInside(inner: Rect, outer: Rect): number {
  const w = Math.max(0, Math.min(inner.x + inner.width, outer.x + outer.width) - Math.max(inner.x, outer.x));
  const h = Math.max(0, Math.min(inner.y + inner.height, outer.y + outer.height) - Math.max(inner.y, outer.y));
  const area = inner.width * inner.height;
  return area > 0 ? (w * h) / area : 0;
}

function grow(r: Rect, factor: number, max: { width: number; height: number }): Rect {
  const pad = Math.max(3, Math.round(Math.max(r.width, r.height) * 0.04)) * factor;
  const x = Math.max(0, r.x * factor - pad), y = Math.max(0, r.y * factor - pad);
  return {
    x, y,
    width: Math.min(max.width, r.x * factor + r.width * factor + pad) - x,
    height: Math.min(max.height, r.y * factor + r.height * factor + pad) - y,
  };
}

/**
 * Find regions of the raster that look like a QR code or barcode, whether or not a decoder can read
 * them. Rectangles are in the raster's own pixel coordinates.
 */
export function locateCodes(raster: LocatorRaster): Located[] {
  const base = toGray(raster);
  const found: Located[] = [];
  const add = (rect: Rect, kind: Located["kind"], format: string, factor: number) =>
    found.push({ rect: grow(rect, factor, raster), kind, format });

  let { gray, width, height } = base;
  for (let level = 0; level < 4; level++) {
    if (level > 0) ({ gray, width, height } = halve(gray, width, height));
    if (width < 60 || height < 60) break;
    const factor = base.factor * (1 << level);
    const bin = binarize(gray, width, height);
    for (const r of locateQR(bin, width, height)) add(r, "QR code", "QR Code", factor);
    const gap = Math.max(4, Math.round(10 / (1 << level)));
    for (const r of locateBars(bin, width, height)) {
      // Wide end bars sideways; printed digits above/below (the digits are the data too).
      const g = growToInk(bin, width, height, r, { sides: ["l", "r"], threshold: 0.5, gap, maxFrac: 0.2 });
      const t = growToInk(bin, width, height, g, { sides: ["t", "b"], threshold: 0.06, gap: Math.max(5, gap), maxFrac: 0.45 });
      add(t, "Barcode", "1D barcode", factor);
    }
    for (const r of locateDense(bin, width, height)) {
      add(growToInk(bin, width, height, r, { sides: ["l", "r", "t", "b"], threshold: 0.5, gap, maxFrac: 0.15 }), "Barcode", "2D code", factor);
    }
  }

  // The same code shows up at several scales and from several finders: keep the best-explained region.
  const priority = (l: Located) => (l.kind === "QR code" ? 0 : l.format === "1D barcode" ? 1 : 2);
  found.sort((a, b) => priority(a) - priority(b));
  const out: Located[] = [];
  const dupOf = (cand: Located) => out.find((o) => shareInside(cand.rect, o.rect) >= 0.6 || shareInside(o.rect, cand.rect) >= 0.6);
  for (const cand of found.filter((l) => l.kind === "QR code")) if (!dupOf(cand)) out.push(cand);
  const qrs = [...out];
  for (const cand of found.filter((l) => l.kind !== "QR code")) {
    // Bars/dense blocks that sit mostly on a QR code are just its modules.
    if (qrs.some((q) => shareInside(cand.rect, q.rect) >= 0.2)) continue;
    if (!dupOf(cand)) out.push(cand);
  }
  // A fragment that straddles two separate codes would chain them into one giant box when results are merged.
  for (let i = out.length - 1; i >= 0; i--) {
    if (out[i].kind === "QR code") continue;
    if (out[i].format === "2D code" && out.some((o) => o.format === "1D barcode" && shareInside(out[i].rect, o.rect) >= 0.25)) { out.splice(i, 1); continue; }
    const touching = out.filter((o, j) => j !== i && shareInside(out[i].rect, o.rect) >= 0.2).length;
    if (touching >= 2) out.splice(i, 1);
  }
  return out;
}

import assert from "node:assert/strict";
import test from "node:test";
import type { Raster } from "../lib/codeScan";
import type { OCRWord } from "../lib/detectPatterns";
import { findSignatures } from "../lib/signatureDetect";
import { rng } from "./helpers";

function blank(width: number, height: number, shade = 255): Raster {
  const data = new Uint8ClampedArray(width * height * 4).fill(shade);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { data, width, height };
}
function dot(r: Raster, x: number, y: number, radius: number, rgb: [number, number, number] = [20, 30, 120]) {
  for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
    if (dx * dx + dy * dy > radius * radius) continue;
    const px = Math.round(x + dx), py = Math.round(y + dy);
    if (px < 0 || py < 0 || px >= r.width || py >= r.height) continue;
    const i = (py * r.width + px) * 4;
    r.data[i] = rgb[0]; r.data[i + 1] = rgb[1]; r.data[i + 2] = rgb[2];
  }
}
function line(r: Raster, x0: number, y0: number, x1: number, y1: number, radius = 1) {
  const steps = Math.ceil(Math.hypot(x1 - x0, y1 - y0));
  for (let s = 0; s <= steps; s++) dot(r, x0 + ((x1 - x0) * s) / steps, y0 + ((y1 - y0) * s) / steps, radius);
}
/** A scribbly cursive-looking stroke: sine wave with loops, drawn with a 2px pen. */
function scribble(r: Raster, x: number, y: number, w: number, h: number) {
  let px = x, py = y + h / 2;
  for (let t = 0; t <= 1; t += 0.004) {
    const nx = x + t * w + Math.sin(t * 38) * h * 0.18;
    const ny = y + h / 2 + Math.sin(t * 21) * h * 0.4 + Math.cos(t * 57) * h * 0.1;
    line(r, px, py, nx, ny, 1);
    px = nx; py = ny;
  }
}
const word = (text: string, x0: number, y0: number, x1: number, y1: number): OCRWord => ({ text, bbox: { x0, y0, x1, y1 } });

/** Draw a printed-looking block of text lines as thick dashes, so there is "printed ink" for OCR words to cover. */
function printedLine(r: Raster, x: number, y: number, len: number) {
  for (let cx = x; cx < x + len; cx += 9) line(r, cx, y, cx + 5, y, 2);
}

test("finds a signature next to a Signature label (above the line)", () => {
  const r = blank(900, 500);
  scribble(r, 120, 300, 260, 70);
  line(r, 100, 385, 420, 385, 1); // signature line
  printedLine(r, 100, 410, 90);
  const words = [word("Signature", 100, 400, 190, 418), word("Date", 560, 400, 610, 418)];
  const hits = findSignatures(r, words);
  assert.equal(hits.length >= 1, true);
  const hit = hits[0];
  assert.equal(hit.labelled, true);
  // The box should cover the scribble.
  assert.ok(hit.rect.x <= 135 && hit.rect.x + hit.rect.width >= 360, JSON.stringify(hit.rect));
  assert.ok(hit.rect.y <= 320 && hit.rect.y + hit.rect.height >= 355, JSON.stringify(hit.rect));
});

test("finds a signature to the right of a 'Signature:' label", () => {
  const r = blank(900, 400);
  scribble(r, 260, 150, 240, 60);
  const hits = findSignatures(r, [word("Signature:", 100, 170, 235, 190)]);
  assert.ok(hits.some((h) => h.labelled && h.rect.x < 280 && h.rect.x + h.rect.width > 450), JSON.stringify(hits));
});

test("finds an unlabelled signature-like scribble on clean paper", () => {
  const r = blank(1000, 600);
  scribble(r, 500, 380, 300, 80);
  const hits = findSignatures(r, []);
  assert.equal(hits.length, 1);
  assert.equal(hits[0].labelled, false);
  assert.ok(hits[0].rect.x < 520 && hits[0].rect.x + hits[0].rect.width > 780);
});

test("ignores tables, straight rules, and printed text covered by OCR words", () => {
  const r = blank(1000, 600);
  // A table grid.
  for (let i = 0; i <= 4; i++) line(r, 100, 100 + i * 50, 700, 100 + i * 50, 1);
  for (let i = 0; i <= 6; i++) line(r, 100 + i * 100, 100, 100 + i * 100, 300, 1);
  // A long horizontal rule.
  line(r, 100, 450, 800, 450, 1);
  // Printed text with matching OCR words.
  const words: OCRWord[] = [];
  for (let row = 0; row < 3; row++) {
    printedLine(r, 120, 340 + row * 22, 400);
    words.push(word("Meeting", 120, 330 + row * 22, 190, 348 + row * 22), word("minutes", 200, 330 + row * 22, 280, 348 + row * 22));
  }
  assert.deepEqual(findSignatures(r, words), []);
});

test("ignores photo-like noise and tiny scraps", () => {
  const next = rng(7);
  const photo = blank(600, 400);
  for (let i = 0; i < photo.data.length; i += 4) {
    const v = Math.floor(next() * 255);
    photo.data[i] = v; photo.data[i + 1] = v; photo.data[i + 2] = v;
  }
  assert.deepEqual(findSignatures(photo, []), []);

  const scraps = blank(800, 500);
  dot(scraps, 200, 200, 3);
  line(scraps, 300, 300, 330, 310, 1);
  assert.deepEqual(findSignatures(scraps, []), []);
});

test("a label with nothing near it produces no box", () => {
  const r = blank(800, 400);
  printedLine(r, 100, 300, 90);
  assert.deepEqual(findSignatures(r, [word("Signature", 100, 290, 190, 308)]), []);
});

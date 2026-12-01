import assert from "node:assert/strict";
import test from "node:test";
import type { Raster } from "../lib/codeScan";
import type { Detection } from "../lib/types";
import { classifyFindings, pixelRect, reportIsClean, verifyBlackout } from "../lib/verify";

function raster(width: number, height: number): Raster {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = 255; data[i + 1] = 255; data[i + 2] = 255; data[i + 3] = 255; }
  return { data, width, height };
}
function fillBlack(r: Raster, x: number, y: number, w: number, h: number) {
  for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) {
    const i = (yy * r.width + xx) * 4;
    r.data[i] = 0; r.data[i + 1] = 0; r.data[i + 2] = 0; r.data[i + 3] = 255;
  }
}
const det = (over: Partial<Detection> & { rect: Detection["rect"] }): Detection => ({
  id: "d", category: "Email", text: "x", confidence: "Pattern match", selected: true, ...over,
});

test("blackout check passes for solid boxes, using the exporter's rounding", () => {
  const r = raster(100, 60);
  // Box 10.4,5.6 size 20.2 x 10.3 spans x 10.4-30.6 and y 5.6-15.9, so it is painted as x 10-31, y 5-16 (21 x 11 pixels).
  fillBlack(r, 10, 5, 21, 11);
  const result = verifyBlackout(r, [{ x: 10.4, y: 5.6, width: 20.2, height: 10.3 }]);
  assert.deepEqual({ boxes: result.boxes, ok: result.ok, failures: result.failures.length }, { boxes: 1, ok: 1, failures: 0 });
});

test("the painted rectangle always covers the whole box, including fractional far edges", () => {
  // x 10.9 to 15.9: the old floor(x)+ceil(width) rule painted 10-15 and left pixel 15 showing.
  assert.deepEqual(pixelRect({ x: 10.9, y: 0.5, width: 5, height: 1 }, 100, 100), { x0: 10, y0: 0, x1: 16, y1: 2 });
  assert.deepEqual(pixelRect({ x: -5, y: -5, width: 20, height: 20 }, 10, 10), { x0: 0, y0: 0, x1: 10, y1: 10 });
});

test("blackout check fails on a single stray pixel and on translucent black", () => {
  const r = raster(50, 50);
  fillBlack(r, 5, 5, 20, 20);
  const i = (10 * 50 + 10) * 4;
  r.data[i] = 3; // one pixel is not quite black
  const result = verifyBlackout(r, [{ x: 5, y: 5, width: 20, height: 20 }]);
  assert.equal(result.failures.length, 1);
  assert.equal(result.failures[0].badPixels, 1);

  const t = raster(30, 30);
  fillBlack(t, 0, 0, 30, 30);
  t.data[3] = 128; // semi-transparent pixel would show what is underneath
  assert.equal(verifyBlackout(t, [{ x: 0, y: 0, width: 30, height: 30 }]).failures.length, 1);
});

test("blackout check handles boxes that run off the edge and boxes with no area", () => {
  const r = raster(40, 40);
  fillBlack(r, 30, 30, 10, 10);
  const result = verifyBlackout(r, [{ x: 30, y: 30, width: 50, height: 50 }, { x: 5, y: 5, width: 0, height: 10 }, { x: 100, y: 100, width: 5, height: 5 }]);
  assert.equal(result.boxes, 1);
  assert.equal(result.failures.length, 0);
  // A box left unpainted is caught.
  assert.equal(verifyBlackout(raster(40, 40), [{ x: 2, y: 2, width: 10, height: 10 }]).failures.length, 1);
});

test("re-scan findings are classified as ignored, kept, or leaks", () => {
  const original = [
    det({ id: "hidden", category: "Email", rect: { x: 10, y: 10, width: 100, height: 20 }, selected: true }),
    det({ id: "kept", category: "URL", text: "example.com", rect: { x: 10, y: 100, width: 100, height: 20 }, selected: false }),
  ];
  const found = [
    det({ category: "Email", text: "noise", rect: { x: 12, y: 12, width: 60, height: 15 } }), // inside a hidden box: ignored
    det({ category: "URL", text: "example.com", rect: { x: 10, y: 100, width: 100, height: 20 } }), // person kept it
    det({ category: "Pakistan phone", text: "0300 1234567", rect: { x: 10, y: 200, width: 100, height: 20 } }), // new leak
    det({ category: "Email", text: "partial", rect: { x: 90, y: 10, width: 100, height: 20 } }), // box covers only part
  ];
  const out = classifyFindings(found, original);
  assert.deepEqual(out.map((f) => f.kind), ["kept", "leak", "leak"]);
  assert.match(out[2].reason ?? "", /only part/);
  assert.match(out[1].reason ?? "", /not in your list/);
});

test("a report is clean only with no failures, no leaks and passing extra checks", () => {
  const base = { blackout: { boxes: 1, ok: 1, failures: [] }, findings: [], rescanned: true, extraChecks: [] };
  assert.equal(reportIsClean(base), true);
  assert.equal(reportIsClean({ ...base, findings: [{ category: "Email", text: "a", rect: { x: 0, y: 0, width: 1, height: 1 }, kind: "kept" }] }), true);
  assert.equal(reportIsClean({ ...base, findings: [{ category: "Email", text: "a", rect: { x: 0, y: 0, width: 1, height: 1 }, kind: "leak" }] }), false);
  assert.equal(reportIsClean({ ...base, extraChecks: [{ label: "x", ok: false }] }), false);
  assert.equal(reportIsClean({ ...base, blackout: { boxes: 1, ok: 0, failures: [{ rect: { x: 0, y: 0, width: 1, height: 1 }, badPixels: 1, totalPixels: 1 }] } }), false);
});

import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { PNG } from "pngjs";
import jpeg from "jpeg-js";
import { locateCodes } from "../lib/codeLocate";
import { codeDetections, dedupeHits, type CodeHit } from "../lib/codeScan";
import type { Rect } from "../lib/types";

function load(name: string) {
  const file = `tests/fixtures/${name}`;
  if (file.endsWith(".png")) {
    const r = PNG.sync.read(fs.readFileSync(file));
    return { data: new Uint8ClampedArray(r.data), width: r.width, height: r.height };
  }
  const r = jpeg.decode(fs.readFileSync(file), { useTArray: true });
  return { data: new Uint8ClampedArray(r.data), width: r.width, height: r.height };
}
const truth: Record<string, number[]> = JSON.parse(fs.readFileSync("tests/fixtures/truth.json", "utf8"));

function covered(truthRect: Rect, found: Rect): number {
  const w = Math.max(0, Math.min(truthRect.x + truthRect.width, found.x + found.width) - Math.max(truthRect.x, found.x));
  const h = Math.max(0, Math.min(truthRect.y + truthRect.height, found.y + found.height) - Math.max(truthRect.y, found.y));
  return (w * h) / (truthRect.width * truthRect.height);
}

// Screenshots with one code each, in conditions that defeat decoders: tiny, blurred, JPEG-crushed,
// rotated, inverted, damaged, logo over the middle, or a corner square hidden.
for (const name of Object.keys(truth)) {
  test(`locates the code in ${name} without decoding it`, () => {
    const [x, y, width, height] = truth[name];
    const want = { x, y, width, height };
    const found = locateCodes(load(`${name}.png`));
    const best = found.find((f) => covered(want, f.rect) >= 0.85);
    assert.ok(best, `no region covers the code; got ${JSON.stringify(found.map((f) => f.rect))}`);
    assert.ok(best.rect.width * best.rect.height <= want.width * want.height * 2.3, "region should not swallow much more than the code");
    assert.equal(found.length, 1, "nothing else on the page should be flagged");
  });
}

for (const name of ["text_only", "text_dense"]) {
  test(`does not flag plain text, tables and UI (${name})`, () => {
    assert.deepEqual(locateCodes(load(`${name}.png`)), []);
  });
}

test("a picture full of stylised codes: flags most of them, never invents a QR code on blank space", () => {
  const found = locateCodes(load("stock_codes.jpg"));
  assert.ok(found.length >= 10, `expected most of the 16 codes to be located, got ${found.length}`);
  for (const f of found) {
    // Regression: squares from three different neighbouring QR codes once combined into one 590px "QR".
    assert.ok(f.rect.width * f.rect.height < 1200 * 1050 * 0.1, `region too large: ${JSON.stringify(f.rect)}`);
    assert.ok(f.rect.x >= 0 && f.rect.y >= 0 && f.rect.x + f.rect.width <= 1200 && f.rect.y + f.rect.height <= 1050);
  }
});

test("printed digits under and above a barcode are covered too (they are the data)", () => {
  const found = locateCodes(load("stock_codes.jpg"));
  const covers = (x: number, y: number) => found.some((f) => x >= f.rect.x && x <= f.rect.x + f.rect.width && y >= f.rect.y && y <= f.rect.y + f.rect.height);
  assert.ok(covers(940, 349), "A0132456782 label");
  assert.ok(covers(250, 760), "1234567891239 label");
  assert.ok(covers(940, 480), "12345 label");
});

test("unreadable regions are labelled honestly and stay selected for redaction", () => {
  const hit: CodeHit = { kind: "QR code", format: "QR Code", payload: "", rect: { x: 10, y: 10, width: 100, height: 100 }, unreadable: true };
  const [d] = codeDetections([hit]);
  assert.match(d.text, /couldn't be read/);
  assert.equal(d.selected, true);
  assert.equal(d.confidence, "Heuristic");
});

test("when a decoder reads a code that was also located by shape, the readable result wins", () => {
  const rect = { x: 10, y: 10, width: 100, height: 100 };
  const out = dedupeHits([
    { kind: "QR code", format: "QR Code", payload: "", rect, unreadable: true },
    { kind: "QR code", format: "QR Code", payload: "https://pay.example", rect },
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].unreadable, false);
  assert.equal(out[0].payload, "https://pay.example");
});

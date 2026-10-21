import assert from "node:assert/strict";
import test from "node:test";
import { decodeYuNetOutputs, faceDetections } from "../lib/faceDetection";

test("face detections expand boxes and select them for redaction", () => {
  const detections = faceDetections([{ originX: 20, originY: 30, width: 40, height: 50, score: 0.9 }], 100, 100);
  assert.equal(detections.length, 1);
  assert.deepEqual(detections[0], {
    id: "face-0",
    category: "Face",
    text: "Face detected",
    confidence: "Model detection",
    rect: { x: 12, y: 17.5, width: 56, height: 75 },
    selected: true,
  });
});

test("face detection boxes are clamped to image edges and empty boxes are ignored", () => {
  const detections = faceDetections([
    { originX: 0, originY: 0, width: 20, height: 20, score: 0.9 },
    { originX: 150, originY: 150, width: 10, height: 10, score: 0.9 },
  ], 100, 100, "page-2-face");
  assert.equal(detections.length, 1);
  assert.equal(detections[0].id, "page-2-face-0");
  assert.deepEqual(detections[0].rect, { x: 0, y: 0, width: 24, height: 25 });
});

test("YuNet outputs decode to face boxes and suppress duplicate anchors", () => {
  const outputs: Record<string, Float32Array> = {};
  for (const stride of [8, 16, 32]) {
    const count = (640 / stride) ** 2;
    outputs[`cls_${stride}`] = new Float32Array(count);
    outputs[`obj_${stride}`] = new Float32Array(count);
    outputs[`bbox_${stride}`] = new Float32Array(count * 4);
  }
  const index8 = 40 * 80 + 40;
  outputs["cls_8"][index8] = 0.9;
  outputs["obj_8"][index8] = 0.9;
  outputs["bbox_8"][index8 * 4 + 2] = Math.log(4);
  outputs["bbox_8"][index8 * 4 + 3] = Math.log(4);
  const index16 = 20 * 40 + 20;
  outputs["cls_16"][index16] = 0.9;
  outputs["obj_16"][index16] = 0.9;
  outputs["bbox_16"][index16 * 4 + 2] = Math.log(2);
  outputs["bbox_16"][index16 * 4 + 3] = Math.log(2);

  const boxes = decodeYuNetOutputs(outputs, 1, 1);
  assert.equal(boxes.length, 1);
  assert.ok(Math.abs(boxes[0].originX - 304) < 0.001);
  assert.ok(Math.abs(boxes[0].originY - 304) < 0.001);
  assert.ok(Math.abs(boxes[0].width - 32) < 0.001);
  assert.ok(Math.abs(boxes[0].height - 32) < 0.001);
  assert.ok(boxes[0].score > 0.89);
});

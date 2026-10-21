import type { InferenceSession } from "onnxruntime-web";
import type { Detection, Rect } from "./types";

const INPUT_SIZE = 640;
const SCORE_THRESHOLD = 0.3;
const NMS_THRESHOLD = 0.3;
const STRIDES = [8, 16, 32] as const;

let sessionPromise: Promise<InferenceSession> | undefined;
type OrtRuntime = typeof import("onnxruntime-web/wasm");
let runtimePromise: Promise<OrtRuntime> | undefined;

declare global {
  interface Window {
    ort?: OrtRuntime;
  }
}

function loadRuntime(): Promise<OrtRuntime> {
  if (window.ort) return Promise.resolve(window.ort);
  if (!runtimePromise) {
    const pending = new Promise<OrtRuntime>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = "/ort.wasm.min.js";
      script.onload = () => {
        if (window.ort) resolve(window.ort);
        else reject(new Error("The ONNX Runtime Web script loaded without exposing its API."));
      };
      script.onerror = () => reject(new Error("Could not load the local ONNX Runtime Web script."));
      document.head.appendChild(script);
    });
    runtimePromise = pending.catch((error: unknown) => {
      runtimePromise = undefined;
      throw error;
    });
  }
  const pending = runtimePromise;
  if (!pending) throw new Error("Could not initialize ONNX Runtime Web.");
  return pending;
}

async function loadSession(): Promise<InferenceSession> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      const ort = await loadRuntime();
      ort.env.wasm.wasmPaths = "/";
      ort.env.wasm.numThreads = 1;
      const response = await fetch("/face_detection_yunet_2023mar.onnx");
      if (!response.ok) throw new Error(`Could not load the face detector model (${response.status}).`);
      const model = new Uint8Array(await response.arrayBuffer());
      return ort.InferenceSession.create(model, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
    })().catch((error: unknown) => {
      sessionPromise = undefined;
      throw error;
    });
  }
  return sessionPromise;
}

function inputTensor(source: HTMLImageElement | HTMLCanvasElement) {
  const width = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
  const height = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
  const scale = Math.min(INPUT_SIZE / width, INPUT_SIZE / height);
  const scaledWidth = Math.max(1, Math.round(width * scale));
  const scaledHeight = Math.max(1, Math.round(height * scale));
  const scaleX = scaledWidth / width;
  const scaleY = scaledHeight / height;
  const canvas = document.createElement("canvas");
  canvas.width = INPUT_SIZE;
  canvas.height = INPUT_SIZE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Could not prepare an image for face detection.");
  context.fillStyle = "#000000";
  context.fillRect(0, 0, INPUT_SIZE, INPUT_SIZE);
  context.drawImage(source, 0, 0, scaledWidth, scaledHeight);

  const pixels = context.getImageData(0, 0, INPUT_SIZE, INPUT_SIZE).data;
  const planeSize = INPUT_SIZE * INPUT_SIZE;
  const data = new Float32Array(planeSize * 3);
  for (let pixel = 0; pixel < planeSize; pixel++) {
    const rgba = pixel * 4;
    data[pixel] = pixels[rgba + 2];
    data[planeSize + pixel] = pixels[rgba + 1];
    data[planeSize * 2 + pixel] = pixels[rgba];
  }

  return { data, scaleX, scaleY };
}

type YuNetOutput = ArrayLike<number> | { data: ArrayLike<number> };
type YuNetOutputs = Record<string, YuNetOutput>;
type FaceBox = { originX: number; originY: number; width: number; height: number; score: number };

function outputData(output: YuNetOutput | undefined): ArrayLike<number> | undefined {
  if (!output) return undefined;
  return "data" in output ? output.data : output;
}

function intersectionOverUnion(a: FaceBox, b: FaceBox): number {
  const width = Math.max(0, Math.min(a.originX + a.width, b.originX + b.width) - Math.max(a.originX, b.originX));
  const height = Math.max(0, Math.min(a.originY + a.height, b.originY + b.height) - Math.max(a.originY, b.originY));
  const intersection = width * height;
  const union = a.width * a.height + b.width * b.height - intersection;
  return union > 0 ? intersection / union : 0;
}

export function decodeYuNetOutputs(outputs: YuNetOutputs, scaleX: number, scaleY: number): FaceBox[] {
  const boxes: FaceBox[] = [];
  for (const stride of STRIDES) {
    const columns = INPUT_SIZE / stride;
    const rows = INPUT_SIZE / stride;
    const classifications = outputData(outputs[`cls_${stride}`]);
    const objectness = outputData(outputs[`obj_${stride}`]);
    const bounds = outputData(outputs[`bbox_${stride}`]);
    if (!classifications || !objectness || !bounds) {
      throw new Error(`The face detector model is missing stride-${stride} outputs.`);
    }

    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < columns; column++) {
        const index = row * columns + column;
        const score = Math.sqrt(Math.max(0, Math.min(1, classifications[index]) * Math.min(1, objectness[index])));
        if (score < SCORE_THRESHOLD) continue;

        const centerX = (column + bounds[index * 4]) * stride;
        const centerY = (row + bounds[index * 4 + 1]) * stride;
        const width = Math.exp(bounds[index * 4 + 2]) * stride;
        const height = Math.exp(bounds[index * 4 + 3]) * stride;
        boxes.push({
          originX: (centerX - width / 2) / scaleX,
          originY: (centerY - height / 2) / scaleY,
          width: width / scaleX,
          height: height / scaleY,
          score,
        });
      }
    }
  }

  boxes.sort((a, b) => b.score - a.score);
  const kept: FaceBox[] = [];
  for (const box of boxes) {
    if (kept.every((existing) => intersectionOverUnion(box, existing) <= NMS_THRESHOLD)) kept.push(box);
  }
  return kept;
}

export function faceDetections(
  boxes: readonly FaceBox[],
  imageWidth: number,
  imageHeight: number,
  idPrefix = "face",
): Detection[] {
  return boxes.flatMap((box, index) => {
    const padX = box.width * 0.2;
    const padY = box.height * 0.25;
    const left = Math.max(0, box.originX - padX);
    const top = Math.max(0, box.originY - padY);
    const right = Math.min(imageWidth, box.originX + box.width + padX);
    const bottom = Math.min(imageHeight, box.originY + box.height + padY);
    if (right <= left || bottom <= top) return [];

    const rect: Rect = { x: left, y: top, width: right - left, height: bottom - top };
    return [{
      id: `${idPrefix}-${index}`,
      category: "Face",
      text: "Face detected",
      confidence: "Model detection",
      rect,
      selected: true,
    }];
  });
}

export async function detectFaces(
  source: HTMLImageElement | HTMLCanvasElement,
  idPrefix?: string,
): Promise<Detection[]> {
  const session = await loadSession();
  const width = source instanceof HTMLImageElement ? source.naturalWidth : source.width;
  const height = source instanceof HTMLImageElement ? source.naturalHeight : source.height;
  const ort = await loadRuntime();

  async function scan(input: HTMLImageElement | HTMLCanvasElement, offsetX = 0, offsetY = 0): Promise<FaceBox[]> {
    const prepared = inputTensor(input);
    const tensor = new ort.Tensor("float32", prepared.data, [1, 3, INPUT_SIZE, INPUT_SIZE]);
    let outputs: Awaited<ReturnType<typeof session.run>> | undefined;
    try {
      outputs = await session.run({ input: tensor });
      const numericOutputs: YuNetOutputs = {};
      for (const [name, output] of Object.entries(outputs)) {
        const values = output.data;
        if (output.type !== "float32" || !(values instanceof Float32Array)) {
          throw new Error(`The face detector returned an unexpected ${output.type} tensor.`);
        }
        numericOutputs[name] = values;
      }
      return decodeYuNetOutputs(numericOutputs, prepared.scaleX, prepared.scaleY).map((box) => ({
        ...box,
        originX: box.originX + offsetX,
        originY: box.originY + offsetY,
      }));
    } finally {
      tensor.dispose();
      for (const output of Object.values(outputs ?? {})) output.dispose();
    }
  }

  let boxes = await scan(source);
  if (!boxes.length && width > 1 && height > 1) {
    const tileWidth = Math.max(1, Math.ceil(width * 0.6));
    const tileHeight = Math.max(1, Math.ceil(height * 0.6));
    const lefts = [...new Set([0, Math.max(0, width - tileWidth)])];
    const tops = [...new Set([0, Math.max(0, height - tileHeight)])];
    for (const top of tops) {
      for (const left of lefts) {
        if (tileWidth === width && tileHeight === height) continue;
        const tile = document.createElement("canvas");
        tile.width = tileWidth;
        tile.height = tileHeight;
        const context = tile.getContext("2d");
        if (!context) throw new Error("Could not prepare an image tile for face detection.");
        context.drawImage(source, left, top, tileWidth, tileHeight, 0, 0, tileWidth, tileHeight);
        boxes.push(...await scan(tile, left, top));
      }
    }
  }

  return faceDetections(boxes, width, height, idPrefix);
}

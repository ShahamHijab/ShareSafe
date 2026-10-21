// Copies browser WebAssembly runtimes into public/ so they are served by this site.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "node_modules", "zxing-wasm", "dist", "reader", "zxing_reader.wasm");
const target = join(root, "public", "zxing_reader.wasm");
const ortRuntimeFiles = ["ort.wasm.min.js", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"];

if (!existsSync(source)) {
  console.warn("copy-wasm: zxing-wasm is not installed yet; skipping (barcodes need public/zxing_reader.wasm).");
} else {
  mkdirSync(dirname(target), { recursive: true });
  copyFileSync(source, target);
  console.log("copy-wasm: public/zxing_reader.wasm is ready");
}

for (const file of ortRuntimeFiles) {
  const ortSource = join(root, "node_modules", "onnxruntime-web", "dist", file);
  const ortTarget = join(root, "public", file);
  if (!existsSync(ortSource)) {
    console.warn(`copy-wasm: ${file} is missing; face detection needs onnxruntime-web installed.`);
    continue;
  }
  mkdirSync(dirname(ortTarget), { recursive: true });
  copyFileSync(ortSource, ortTarget);
  console.log(`copy-wasm: public/${file} is ready`);
}

import type { Detection } from "./types";
import { pixelRect } from "./verify";

/** Paint every selected detection as an opaque black box. Shared by the image, batch and PDF exporters. */
export function paintRedactions(context: CanvasRenderingContext2D, detections: Detection[], width: number, height: number) {
  context.save();
  context.globalAlpha = 1;
  context.globalCompositeOperation = "source-over";
  context.fillStyle = "#000000";
  for (const detection of detections) {
    if (!detection.selected) continue;
    const { x0, y0, x1, y1 } = pixelRect(detection.rect, width, height);
    if (x1 > x0 && y1 > y0) context.fillRect(x0, y0, x1 - x0, y1 - y0);
  }
  context.restore();
}

export function renderRedactedPNG(image: HTMLImageElement, detections: Detection[]): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context) {
      reject(new Error("Your browser could not create a canvas for export."));
      return;
    }
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    paintRedactions(context, detections, canvas.width, canvas.height);
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("PNG export failed. Try a different image or browser."));
    }, "image/png");
  });
}

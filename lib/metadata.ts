import { PDFDict, PDFDocument, PDFName, PDFRef } from "pdf-lib";

const MAX_IMAGE_PIXELS = 60_000_000;

export async function stripImageMetadata(file: File): Promise<Blob> {
  const image = await createImageBitmap(file);
  try {
    if (image.width > 12000 || image.height > 12000 || image.width * image.height > MAX_IMAGE_PIXELS) {
      throw new Error("This image has very large dimensions. Choose an image under 60 megapixels.");
    }

    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Your browser could not prepare this image for export.");
    context.drawImage(image, 0, 0);

    return await new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error("PNG export failed. Try a different image or browser."));
      }, "image/png");
    });
  } finally {
    image.close();
  }
}

export async function stripPdfMetadata(bytes: Uint8Array): Promise<Uint8Array> {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const metadataKey = PDFName.of("Metadata");
  const metadataRefs = new Set<PDFRef>();

  for (const [ref, object] of document.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict) || !object.has(metadataKey)) continue;
    const metadata = object.get(metadataKey);
    if (metadata instanceof PDFRef) metadataRefs.add(metadata);
    object.delete(metadataKey);
  }

  // Annotations (comments, highlights, stamps) carry the author's name (/T) and edit dates (/M, /CreationDate).
  for (const [, object] of document.context.enumerateIndirectObjects()) {
    if (object instanceof PDFDict && object.has(PDFName.of("Rect")) && object.has(PDFName.of("Subtype"))) {
      for (const key of ["T", "M", "CreationDate"]) object.delete(PDFName.of(key));
    }
  }

  const info = document.context.trailerInfo.Info;
  if (info instanceof PDFRef) metadataRefs.add(info);
  document.context.trailerInfo.Info = undefined;
  document.context.trailerInfo.ID = undefined;

  for (const ref of metadataRefs) document.context.delete(ref);
  return document.save({ addDefaultPage: false });
}

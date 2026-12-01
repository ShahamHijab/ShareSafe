// Loads PDF.js on demand (the worker script comes from the PDF.js CDN, as before).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function loadPdfjs(): Promise<any> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const pdfjsAny = pdfjs as any;
  pdfjsAny.GlobalWorkerOptions.workerSrc = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${pdfjsAny.version}/pdf.worker.min.js`;
  return pdfjsAny;
}

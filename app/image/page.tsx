"use client";

import { ChangeEvent, DragEvent, PointerEvent, useEffect, useRef, useState } from "react";
import { Header } from "@/components/Header";
import { CustomRulesPanel } from "@/components/CustomRulesPanel";
import { DownloadIcon, LockIcon, PenIcon, RefreshIcon, ShieldIcon, UploadIcon } from "@/components/Icons";
import { VerifyPanel, viewFromReport, type VerifyView } from "@/components/VerifyPanel";
import { categoryIcons } from "@/lib/categoryIcons";
import { useCustomRules } from "@/lib/customRulesStore";
import type { OCRWord } from "@/lib/detectPatterns";
import { downloadBlob } from "@/lib/download";
import { renderRedactedPNG } from "@/lib/imageExport";
import { createOcrWorker, customDetections, scanSource } from "@/lib/scanPipeline";
import { detectionTitle, type Detection, type Rect } from "@/lib/types";
import { verifyImageBlob } from "@/lib/verifyExport";

const MAX_BYTES = 15 * 1024 * 1024;

export default function ImagePage() {
  const [fileName, setFileName] = useState("");
  const [imageSrc, setImageSrc] = useState("");
  const [detections, setDetections] = useState<Detection[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error" | "exported">("idle");
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState("");
  const [manualMode, setManualMode] = useState(false);
  const [draft, setDraft] = useState<Rect | null>(null);
  const [dragging, setDragging] = useState(false);
  const [, setPreviewSize] = useState({ width: 0, height: 0 });
  const imageRef = useRef<HTMLImageElement>(null);
  const sourceUrlRef = useRef("");
  const dragOrigin = useRef<{ x: number; y: number } | null>(null);
  const activeWorker = useRef<{ terminate: () => Promise<unknown> } | null>(null);
  const scanGeneration = useRef(0);
  const ocrWords = useRef<{ primary: OCRWord[]; sparse: OCRWord[] } | null>(null);
  const { rules: customRules } = useCustomRules();
  const customRulesRef = useRef(customRules);
  const [verifyView, setVerifyView] = useState<VerifyView | null>(null);
  const [verifyRunning, setVerifyRunning] = useState(false);
  const [verifyMessage, setVerifyMessage] = useState("");
  const [verifyError, setVerifyError] = useState("");
  const lastExport = useRef<{ blob: Blob; detections: Detection[] } | null>(null);

  useEffect(() => () => {
    if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
    if (activeWorker.current) void activeWorker.current.terminate();
  }, []);

  useEffect(() => {
    const image = imageRef.current;
    if (!image || !imageSrc) { setPreviewSize({ width: 0, height: 0 }); return; }
    const measure = () => {
      const bounds = image.getBoundingClientRect();
      setPreviewSize({ width: bounds.width, height: bounds.height });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(image);
    return () => observer.disconnect();
  }, [imageSrc]);

  // Editing a rule re-applies it to the stored OCR text. No new scan is needed.
  useEffect(() => {
    customRulesRef.current = customRules;
    const words = ocrWords.current;
    if (!words) return;
    setDetections((items) => {
      const manual = items.filter((d) => d.ruleName === undefined && d.category !== "Custom rule");
      const previousChoice = new Map(items.filter((d) => d.category === "Custom rule").map((d) => [d.text.toLowerCase() + d.ruleName, d.selected]));
      const fresh = customDetections(words.primary, words.sparse, customRules, "custom").map((d) => ({ ...d, selected: previousChoice.get(d.text.toLowerCase() + d.ruleName) ?? true }));
      return [...manual, ...fresh];
    });
  }, [customRules]);

  async function loadFile(file?: File) {
    if (!file) return;
    if (!["image/png", "image/jpeg"].includes(file.type)) {
      setStatus("error"); setMessage("Choose a PNG, JPG, or JPEG image."); return;
    }
    if (file.size > MAX_BYTES) {
      setStatus("error"); setMessage("This image is over 15 MB. Choose a smaller file."); return;
    }
    const generation = ++scanGeneration.current;
    if (activeWorker.current) {
      await activeWorker.current.terminate().catch(() => undefined);
      activeWorker.current = null;
    }
    if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
    setFileName(file.name);
    ocrWords.current = null;
    lastExport.current = null;
    setVerifyView(null); setVerifyError(""); setVerifyRunning(false);
    setDetections([]);
    setDraft(null);
    setManualMode(false);
    setProgress(0);
    setMessage("Warming up the scanner…");
    const url = URL.createObjectURL(file);
    sourceUrlRef.current = url;
    setImageSrc(url);
    setStatus("loading");
    try {
      const image = new Image();
      image.src = url;
      await image.decode();
      if (generation !== scanGeneration.current) return;
      if (image.naturalWidth > 12000 || image.naturalHeight > 12000 || image.naturalWidth * image.naturalHeight > 60_000_000) {
        throw new Error("This image has very large dimensions. Choose an image under 60 megapixels.");
      }
      setMessage("Warming up the scanner…");
      const worker = await createOcrWorker((info) => {
        if (typeof info.progress === "number") setProgress(Math.round(info.progress * 100));
        if (info.status) setMessage(info.status);
      });
      if (generation !== scanGeneration.current) { await worker.terminate(); return; }
      activeWorker.current = worker;
      let outcome;
      try {
        outcome = await scanSource(worker, image, {
          customRules: customRulesRef.current,
          isCancelled: () => generation !== scanGeneration.current,
          onStatus: setMessage,
        });
      } finally {
        if (activeWorker.current === worker) activeWorker.current = null;
        await worker.terminate().catch(() => undefined);
      }
      if (!outcome || generation !== scanGeneration.current) return;

      ocrWords.current = outcome.words;
      const finalDetections = outcome.detections;
      const wordCount = Math.max(outcome.words.primary.length, outcome.words.sparse.length);
      const { faceCount, faceError, codeCount, signatureCount } = outcome;
      const faceNote = faceError
        ? ` Face detection failed: ${faceError}. Check your connection and draw boxes over any faces.`
        : faceCount ? ` ${faceCount} face${faceCount === 1 ? "" : "s"} detected.` : " No faces detected automatically; check the image and draw boxes over any faces.";
      const codeNote = codeCount ? ` ${codeCount} ${codeCount === 1 ? "is a QR code or barcode" : "are QR codes or barcodes"}.` : "";
      const signatureNote = signatureCount ? ` ${signatureCount} possible signature${signatureCount === 1 ? "" : "s"} or handwriting. Check the box fits.` : "";
      const engineNote = outcome.barcodeEngine === "unavailable" ? " Barcode scanning couldn't start here, so only QR codes were checked." : "";
      setDetections(finalDetections);
      setStatus("ready");
      setMessage(wordCount || codeCount || faceCount
        ? `Scan done — ${finalDetections.length} spot${finalDetections.length === 1 ? "" : "s"} flagged.${faceNote}${codeNote}${signatureNote} Tap any box to toggle it.${engineNote}`
        : `No readable English text found.${faceNote}${engineNote}`);
    } catch (error) {
      if (generation !== scanGeneration.current) return;
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "Could not scan this image. Try another PNG or JPEG.");
    }
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    void loadFile(event.target.files?.[0]);
    event.target.value = "";
  }
  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault(); setDragging(false);
    void loadFile(event.dataTransfer.files?.[0]);
  }
  function toggleDetection(id: string) {
    setDetections((items) => items.map((item) => item.id === id ? { ...item, selected: !item.selected } : item));
  }

  function pointerPosition(event: PointerEvent<HTMLDivElement>) {
    const image = imageRef.current;
    const bounds = image?.getBoundingClientRect();
    if (!image || !bounds || !bounds.width || !bounds.height) return null;
    return {
      x: Math.max(0, Math.min(image.naturalWidth, (event.clientX - bounds.left) * image.naturalWidth / bounds.width)),
      y: Math.max(0, Math.min(image.naturalHeight, (event.clientY - bounds.top) * image.naturalHeight / bounds.height)),
    };
  }
  function startDraw(event: PointerEvent<HTMLDivElement>) {
    if (!manualMode || !imageSrc) return;
    const position = pointerPosition(event);
    if (!position) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    dragOrigin.current = position;
    setDraft({ x: position.x, y: position.y, width: 0, height: 0 });
  }
  function moveDraw(event: PointerEvent<HTMLDivElement>) {
    if (!manualMode || !dragOrigin.current) return;
    const position = pointerPosition(event);
    if (!position) return;
    const o = dragOrigin.current;
    setDraft({ x: Math.min(o.x, position.x), y: Math.min(o.y, position.y), width: Math.abs(position.x - o.x), height: Math.abs(position.y - o.y) });
  }
  function finishDraw(event: PointerEvent<HTMLDivElement>) {
    if (!manualMode || !dragOrigin.current) return;
    const position = pointerPosition(event);
    const o = dragOrigin.current;
    dragOrigin.current = null;
    if (!position) { setDraft(null); return; }
    const rect = { x: Math.min(o.x, position.x), y: Math.min(o.y, position.y), width: Math.abs(position.x - o.x), height: Math.abs(position.y - o.y) };
    setDraft(null);
    if (rect.width < 4 || rect.height < 4) return;
    setDetections((items) => [...items, {
      id: `manual-${Date.now()}`, category: "Possible secret", text: "Manual redaction",
      confidence: "Heuristic", rect, selected: true,
    }]);
    setManualMode(false);
    setMessage("Box added. It'll be burned into the download.");
  }

  async function runVerify(blob: Blob, snapshot: Detection[]) {
    setVerifyRunning(true); setVerifyView(null); setVerifyError(""); setVerifyMessage("Opening the exported image…");
    try {
      const report = await verifyImageBlob(blob, snapshot, { customRules: customRulesRef.current, onStatus: setVerifyMessage });
      setVerifyView(viewFromReport(report));
    } catch (error) {
      setVerifyError(error instanceof Error ? error.message : "Verification could not run.");
    } finally {
      setVerifyRunning(false);
    }
  }

  async function exportImage() {
    const image = imageRef.current;
    if (!image || !image.complete) return;
    try {
      const snapshot = detections.map((d) => ({ ...d }));
      const blob = await renderRedactedPNG(image, snapshot);
      downloadBlob(blob, `${fileName.replace(/\.[^.]+$/, "") || "sharesafe"}-protected.png`);
      setStatus("exported");
      setMessage("Saved! Redactions are baked into the new image's pixels.");
      lastExport.current = { blob, detections: snapshot };
      void runVerify(blob, snapshot);
    } catch (error) {
      setStatus("error");
      setMessage(error instanceof Error ? error.message : "Could not export this image.");
    }
  }

  function reset() {
    scanGeneration.current += 1;
    if (activeWorker.current) { void activeWorker.current.terminate(); activeWorker.current = null; }
    if (sourceUrlRef.current) URL.revokeObjectURL(sourceUrlRef.current);
    sourceUrlRef.current = "";
    ocrWords.current = null; lastExport.current = null;
    setVerifyView(null); setVerifyError(""); setVerifyRunning(false);
    setImageSrc(""); setFileName(""); setDetections([]); setStatus("idle");
    setProgress(0); setMessage(""); setManualMode(false); setDraft(null);
    dragOrigin.current = null;
  }

  const selectedCount = detections.filter((d) => d.selected).length;
  const image = imageRef.current;
  const scaleX = image && image.clientWidth ? image.clientWidth / image.naturalWidth : 1;
  const scaleY = image && image.clientHeight ? image.clientHeight / image.naturalHeight : 1;

  return (
    <main className="tool tool-image">
      <Header />
      <div className="tool-wrap">
        <div className="tool-title">
          <span className="tool-emoji">🖼️</span>
          <div><h1>Image redaction</h1><p>Drop it in. Tap what to hide. Download.</p></div>
          {imageSrc && <button className="btn btn-ghost" onClick={reset}><RefreshIcon /> Start over</button>}
        </div>

        <p className="metadata-note"><ShieldIcon /> Source metadata is removed from every export.</p>
        <CustomRulesPanel />

        {!imageSrc ? (
          <div className={`dropzone ${dragging ? "is-dragging" : ""}`}
            onDragEnter={(e) => { e.preventDefault(); setDragging(true); }}
            onDragOver={(e) => e.preventDefault()}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
            onDrop={onDrop}>
            <div className="drop-icon"><UploadIcon /></div>
            <h2>Drop your image here</h2>
            <p>PNG, JPG or JPEG · up to 15 MB</p>
            <label className="btn btn-primary file-btn">Choose an image
              <input aria-label="Choose an image file" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg" onChange={onFileChange} />
            </label>
            <span className="drop-note"><LockIcon /> Processed locally. Nothing is uploaded.</span>
            {status === "error" && message && <div className="alert alert-error" role="alert">{message}</div>}
          </div>
        ) : (
          <div className="editor">
            <section className="card stage-card">
              <div className="card-bar">
                <span className="file-name" title={fileName}>{fileName}</span>
                <button className={`btn ${manualMode ? "btn-on" : "btn-soft"}`} onClick={() => { setManualMode((v) => !v); setDraft(null); dragOrigin.current = null; }}>
                  <PenIcon /> {manualMode ? "Drag on the image…" : "Draw a box"}
                </button>
              </div>
              <div className={`image-stage ${manualMode ? "draw-mode" : ""}`}
                onPointerDown={startDraw} onPointerMove={moveDraw} onPointerUp={finishDraw} onPointerCancel={finishDraw}
                style={{ touchAction: manualMode ? "none" : "auto" }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img ref={imageRef} src={imageSrc} alt="Image being reviewed for redaction" draggable={false} />
                {detections.map((item) => (
                  <button type="button" key={item.id}
                    aria-label={`${item.selected ? "Selected" : "Unselected"} ${detectionTitle(item)}: ${item.text}. Click to toggle redaction.`}
                    title={`${detectionTitle(item)}: ${item.text}`}
                    onPointerDown={(e) => { if (manualMode) e.stopPropagation(); }}
                    onClick={() => { if (!manualMode) toggleDetection(item.id); }}
                    className={`redaction-overlay ${item.selected ? "is-selected" : "is-unselected"}`}
                    style={{ left: item.rect.x * scaleX, top: item.rect.y * scaleY, width: Math.max(item.rect.width * scaleX, 2), height: Math.max(item.rect.height * scaleY, 2), pointerEvents: manualMode ? "none" : "auto" }} />
                ))}
                {draft && <div className="redaction-overlay draft-overlay" style={{ left: draft.x * scaleX, top: draft.y * scaleY, width: draft.width * scaleX, height: draft.height * scaleY }} />}
                {status === "loading" && (
                  <div className="scan-overlay">
                    <div className="spinner" />
                    <strong>Sniffing out secrets…</strong>
                    <span>{message} {progress}%</span>
                    <div className="progress-track"><div style={{ width: `${progress}%` }} /></div>
                  </div>
                )}
              </div>
            </section>

            <aside className="side">
              <section className="card">
                <div className="card-bar"><h2>Found</h2><span className="badge">{selectedCount} to hide</span></div>
                {status === "loading" ? (
                  <div className="empty"><div className="spinner" /><span>Reading text on this device…</span></div>
                ) : detections.length ? (
                  <div className="det-list">
                    {detections.map((item) => (
                      <button key={item.id} className={`det ${item.selected ? "on" : ""}`} onClick={() => toggleDetection(item.id)}>
                        <span className="det-check">{item.selected ? "✓" : ""}</span>
                        <span className="det-icon">{categoryIcons[item.category]}</span>
                        <span className="det-copy"><strong>{detectionTitle(item)}</strong><span title={item.text}>{item.text}</span></span>
                      </button>
                    ))}
                  </div>
                ) : (
                  <div className="empty"><span className="empty-emoji">🕵️</span><span>Nothing flagged. Draw a box to cover anything yourself.</span></div>
                )}
              </section>

              <button className="btn btn-primary btn-big" onClick={() => void exportImage()} disabled={status === "loading" || selectedCount === 0}>
                <DownloadIcon /> Download protected PNG
              </button>
              {message && status !== "loading" && (
                <p className={`status ${status === "error" ? "status-error" : status === "exported" ? "status-ok" : ""}`} role={status === "error" ? "alert" : "status"}>{message}</p>
              )}
              <VerifyPanel running={verifyRunning} message={verifyMessage} view={verifyView} error={verifyError}
                onRerun={lastExport.current ? () => { const l = lastExport.current; if (l) void runVerify(l.blob, l.detections); } : undefined} />
              <p className="fine">Auto-detection can miss things. Check the result before you share it.</p>
            </aside>
          </div>
        )}
      </div>
    </main>
  );
}

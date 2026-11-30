"use client";

import { ChangeEvent, DragEvent, useState } from "react";
import { Header } from "@/components/Header";
import { DownloadIcon, LockIcon, RefreshIcon, ShieldIcon, UploadIcon } from "@/components/Icons";
import { downloadBlob } from "@/lib/download";
import { stripImageMetadata, stripPdfMetadata } from "@/lib/metadata";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_PDF_BYTES = 40 * 1024 * 1024;

function isPdf(file: File) {
  return file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf");
}

function isSupportedImage(file: File) {
  const extension = file.name.toLowerCase().split(".").pop();
  return ["image/png", "image/jpeg"].includes(file.type) || ["png", "jpg", "jpeg"].includes(extension ?? "");
}

export default function MetadataPage() {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");

  function chooseFile(selected?: File) {
    if (!selected) return;
    const pdf = isPdf(selected);
    if (!pdf && !isSupportedImage(selected)) {
      setFile(null);
      setMessage("");
      setError("Choose a PNG, JPG, JPEG, or PDF file.");
      return;
    }
    const sizeLimit = pdf ? MAX_PDF_BYTES : MAX_IMAGE_BYTES;
    if (selected.size > sizeLimit) {
      setFile(null);
      setMessage("");
      setError(`This file is over ${pdf ? "40" : "15"} MB. Choose a smaller file.`);
      return;
    }
    setFile(selected);
    setError("");
    setMessage("");
  }

  function onFileChange(event: ChangeEvent<HTMLInputElement>) {
    chooseFile(event.target.files?.[0]);
    event.target.value = "";
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    chooseFile(event.dataTransfer.files?.[0]);
  }

  async function cleanMetadata() {
    if (!file) return;
    setBusy(true);
    setError("");
    setMessage("");
    const pdf = isPdf(file);
    const baseName = file.name.replace(/\.[^.]+$/, "") || "sharesafe";
    try {
      if (pdf) {
        const cleaned = await stripPdfMetadata(new Uint8Array(await file.arrayBuffer()));
        downloadBlob(new Blob([cleaned as BlobPart], { type: "application/pdf" }), `${baseName}-metadata-removed.pdf`);
        setMessage("Saved a clean PDF copy. Its pages and content were kept.");
      } else {
        const cleaned = await stripImageMetadata(file);
        downloadBlob(cleaned, `${baseName}-metadata-removed.png`);
        setMessage("Saved a clean PNG copy. Its pixels were kept; no redactions were applied.");
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not remove metadata from this file.");
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setFile(null);
    setError("");
    setMessage("");
  }

  return (
    <main className="tool tool-metadata">
      <Header />
      <div className="tool-wrap">
        <div className="tool-title">
          <span className="tool-emoji">🧼</span>
          <div><h1>Remove metadata</h1><p>Clean up file details without redacting or changing visible content.</p></div>
          {file && <button className="btn btn-ghost" onClick={reset} disabled={busy}><RefreshIcon /> Start over</button>}
        </div>

        <p className="metadata-note"><ShieldIcon /> Files stay on this device. Nothing is uploaded.</p>

        {!file ? (
          <div className={`dropzone ${dragging ? "is-dragging" : ""}`}
            onDragEnter={(event) => { event.preventDefault(); setDragging(true); }}
            onDragOver={(event) => event.preventDefault()}
            onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node)) setDragging(false); }}
            onDrop={onDrop}>
            <div className="drop-icon"><UploadIcon /></div>
            <h2>Drop an image or PDF here</h2>
            <p>PNG, JPG, JPEG up to 15 MB · PDF up to 40 MB</p>
            <label className="btn btn-primary file-btn">Choose a file
              <input aria-label="Choose an image or PDF file" type="file" accept="image/png,image/jpeg,application/pdf,.png,.jpg,.jpeg,.pdf" onChange={onFileChange} />
            </label>
            <span className="drop-note"><LockIcon /> Processed locally. Nothing is uploaded.</span>
            {error && <div className="alert alert-error" role="alert">{error}</div>}
          </div>
        ) : (
          <section className="card metadata-file">
            <div className="metadata-file-icon" aria-hidden="true">{isPdf(file) ? "📄" : "🖼️"}</div>
            <div className="metadata-file-copy">
              <strong title={file.name}>{file.name}</strong>
              <span>{isPdf(file) ? "PDF document" : "Image"} · {(file.size / (1024 * 1024)).toFixed(1)} MB</span>
            </div>
            <button className="btn btn-primary" onClick={() => void cleanMetadata()} disabled={busy}>
              {busy ? <><span className="spinner" /> Cleaning…</> : <><DownloadIcon /> Remove metadata &amp; download</>}
            </button>
          </section>
        )}

        {error && file && <div className="alert alert-error" role="alert">{error}</div>}
        {message && <p className="status status-ok" role="status">{message}</p>}
        <p className="fine metadata-disclaimer">
          Images are re-encoded as PNG, which removes embedded image metadata. PDFs have their document Info and XMP metadata removed while pages are preserved; metadata stored inside embedded image data may remain. This does not remove sensitive information visible in the file.
        </p>
      </div>
    </main>
  );
}

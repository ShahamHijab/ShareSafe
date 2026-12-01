"use client";

import { ChangeEvent, DragEvent, useEffect, useRef, useState } from "react";
import { Header } from "@/components/Header";
import { DownloadIcon, LockIcon, RefreshIcon, ShieldIcon, UploadIcon } from "@/components/Icons";
import { downloadBlob } from "@/lib/download";
import { stripImageMetadata, stripPdfMetadata } from "@/lib/metadata";
import { readMetadata, riskCounts, type MetaItem, type MetaReport } from "@/lib/metadataRead";
import { DEFAULT_SCRUB, scrubPackage, type ScrubOptions } from "@/lib/officeScrub";
import { MAX_OFFICE_BYTES, officeKindOf, openPackage, savePackage, type OfficeKind } from "@/lib/ooxml";
import { buildZip, uniqueNames } from "@/lib/zip";

const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_PDF_BYTES = 40 * 1024 * 1024;
const MAX_FILES = 30;

type Kind = "image" | "pdf" | OfficeKind;
type Cleaned = { name: string; bytes: Uint8Array; mime: string; after: MetaReport; steps: string[] };
type Entry = { id: string; file: File; kind: Kind; report?: MetaReport; readError?: string; cleaned?: Cleaned; cleanError?: string };

const MIME: Record<OfficeKind, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const ICON: Record<Kind, string> = { image: "🖼️", pdf: "📄", docx: "📝", xlsx: "📊", pptx: "📽️" };
const LABEL: Record<Kind, string> = { image: "Image", pdf: "PDF document", docx: "Word document", xlsx: "Excel workbook", pptx: "PowerPoint presentation" };
// Groups that describe what the document contains, not metadata about it. Cleaning keeps these on purpose.
const CONTENT_GROUPS = new Set(["Contents", "Hidden content", "Revisions", "Comments"]);

function kindOf(file: File): Kind | null {
  const name = file.name.toLowerCase();
  const office = officeKindOf(name);
  if (office) return office;
  if (file.type === "application/pdf" || name.endsWith(".pdf")) return "pdf";
  const ext = name.split(".").pop();
  if (["image/png", "image/jpeg"].includes(file.type) || ["png", "jpg", "jpeg"].includes(ext ?? "")) return "image";
  return null;
}
const limitFor = (kind: Kind) => (kind === "image" ? MAX_IMAGE_BYTES : kind === "pdf" ? MAX_PDF_BYTES : MAX_OFFICE_BYTES);

let counter = 0;

export default function MetadataPage() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [scrub, setScrub] = useState<ScrubOptions>(DEFAULT_SCRUB);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const hasOffice = entries.some((e) => e.kind === "docx" || e.kind === "xlsx" || e.kind === "pptx");
  const hasDocx = entries.some((e) => e.kind === "docx");

  async function addFiles(list?: FileList | File[] | null) {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    const problems: string[] = [];
    const fresh: Entry[] = [];
    for (const file of files) {
      const kind = kindOf(file);
      if (!kind) { problems.push(`${file.name}: not a supported type`); continue; }
      if (file.size > limitFor(kind)) { problems.push(`${file.name}: over ${Math.round(limitFor(kind) / 1048576)} MB`); continue; }
      if (entries.length + fresh.length >= MAX_FILES) { problems.push(`${file.name}: limit of ${MAX_FILES} files`); continue; }
      fresh.push({ id: `m${++counter}`, file, kind });
    }
    setError(problems.length ? `Skipped ${problems.slice(0, 3).join("; ")}${problems.length > 3 ? ` and ${problems.length - 3} more` : ""}.` : "");
    setMessage("");
    if (!fresh.length) return;
    setEntries((all) => [...all, ...fresh]);
    for (const entry of fresh) {
      try {
        const report = await readMetadata(entry.file.name, new Uint8Array(await entry.file.arrayBuffer()));
        if (live.current) setEntries((all) => all.map((e) => (e.id === entry.id ? { ...e, report } : e)));
      } catch (cause) {
        if (live.current) setEntries((all) => all.map((e) => (e.id === entry.id ? { ...e, readError: cause instanceof Error ? cause.message : "Could not read this file." } : e)));
      }
    }
  }

  async function cleanOne(entry: Entry): Promise<Cleaned> {
    const base = entry.file.name.replace(/\.[^.]+$/, "") || "sharesafe";
    const raw = new Uint8Array(await entry.file.arrayBuffer());
    let bytes: Uint8Array, ext: string, mime: string, steps: string[] = [];
    if (entry.kind === "pdf") { bytes = await stripPdfMetadata(raw); ext = "pdf"; mime = "application/pdf"; }
    else if (entry.kind === "image") { bytes = new Uint8Array(await (await stripImageMetadata(entry.file)).arrayBuffer()); ext = "png"; mime = "image/png"; }
    else {
      const files = openPackage(raw, entry.kind);
      steps = scrubPackage(files, entry.kind, scrub);
      bytes = savePackage(files); ext = entry.kind; mime = MIME[entry.kind];
    }
    const name = `${base}-metadata-removed.${ext}`;
    // Verify the output itself: read it back the same way the viewer reads the original.
    const after = await readMetadata(name, bytes);
    return { name, bytes, mime, after, steps };
  }

  async function cleanAll() {
    if (!entries.length) return;
    setBusy(true); setError(""); setMessage("");
    const results: Cleaned[] = [];
    let failed = 0;
    const next: Entry[] = [];
    for (const entry of entries) {
      try {
        const cleaned = await cleanOne(entry);
        results.push(cleaned);
        next.push({ ...entry, cleaned, cleanError: undefined });
      } catch (cause) {
        failed++;
        next.push({ ...entry, cleaned: undefined, cleanError: cause instanceof Error ? cause.message : "Could not clean this file." });
      }
    }
    if (!live.current) return;
    setEntries(next);
    try {
      if (results.length === 1) downloadBlob(new Blob([results[0].bytes as BlobPart], { type: results[0].mime }), results[0].name);
      else if (results.length > 1) {
        const names = uniqueNames(results.map((r) => r.name));
        downloadBlob(new Blob([buildZip(results.map((r, i) => ({ name: names[i], data: r.bytes }))) as BlobPart], { type: "application/zip" }), "sharesafe-metadata-removed.zip");
      }
      const residual = results.filter((r) => leftover(r.after).length).length;
      setMessage(results.length
        ? `Saved ${results.length === 1 ? "a clean copy" : `${results.length} clean copies in one ZIP`}. ${residual ? `${residual} still show${residual === 1 ? "s" : ""} items below. Those are part of the content.` : "We read each file back: no metadata is left."}${failed ? ` ${failed} could not be cleaned.` : ""}`
        : "");
      if (failed && !results.length) setError("None of the files could be cleaned.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the files.");
    } finally {
      setBusy(false);
    }
  }

  const remove = (id: string) => setEntries((all) => all.filter((e) => e.id !== id));
  const reset = () => { setEntries([]); setError(""); setMessage(""); };
  const reading = entries.some((e) => !e.report && !e.readError);

  return (
    <main className="tool tool-metadata">
      <Header />
      <div className="tool-wrap">
        <div className="tool-title">
          <span className="tool-emoji">🧼</span>
          <div><h1>Metadata viewer &amp; remover</h1><p>See what a file is hiding, then clean it. Visible content is not changed.</p></div>
          {entries.length > 0 && <button className="btn btn-ghost" onClick={reset} disabled={busy}><RefreshIcon /> Start over</button>}
        </div>

        <p className="metadata-note"><ShieldIcon /> Files stay on this device. Nothing is uploaded.</p>

        {entries.length === 0 ? (
          <div className={`dropzone ${dragging ? "is-dragging" : ""}`}
            onDragEnter={(e) => { e.preventDefault(); setDragging(true); }} onDragOver={(e) => e.preventDefault()}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
            onDrop={(e: DragEvent<HTMLDivElement>) => { e.preventDefault(); setDragging(false); void addFiles(e.dataTransfer.files); }}>
            <div className="drop-icon"><UploadIcon /></div>
            <h2>Drop files here</h2>
            <p>Images (PNG, JPG), PDF, Word, Excel, PowerPoint · up to {MAX_FILES} files</p>
            <label className="btn btn-primary file-btn">Choose files
              <input aria-label="Choose files" type="file" multiple accept="image/png,image/jpeg,application/pdf,.png,.jpg,.jpeg,.pdf,.docx,.xlsx,.pptx" onChange={(e: ChangeEvent<HTMLInputElement>) => { void addFiles(e.target.files); e.target.value = ""; }} />
            </label>
            <span className="drop-note"><LockIcon /> Processed locally. Nothing is uploaded.</span>
            {error && <div className="alert alert-error" role="alert">{error}</div>}
          </div>
        ) : (
          <>
            <div className="meta-list">
              {entries.map((entry) => <FileCard key={entry.id} entry={entry} busy={busy} onRemove={() => remove(entry.id)} />)}
            </div>

            {hasOffice && (
              <section className="card opts-card">
                <div className="card-bar"><h2>Office clean-up options</h2></div>
                <div className="opts">
                  <label><input type="checkbox" checked={scrub.removeComments} onChange={(e) => setScrub({ ...scrub, removeComments: e.target.checked })} /> <span>Remove comments and notes<small>Commenter names are removed with them.</small></span></label>
                  {hasDocx && <label><input type="checkbox" checked={scrub.acceptRevisions} onChange={(e) => setScrub({ ...scrub, acceptRevisions: e.target.checked })} /> <span>Accept tracked changes in Word files<small>Deleted text stays stored in the file until changes are accepted.</small></span></label>}
                </div>
              </section>
            )}

            <div className="meta-actions">
              <button className="btn btn-primary btn-big" onClick={() => void cleanAll()} disabled={busy || reading}>
                {busy ? <><span className="spinner" /> Cleaning…</> : <><DownloadIcon /> Remove metadata &amp; download{entries.length > 1 ? ` (${entries.length} files, ZIP)` : ""}</>}
              </button>
              {entries.length < MAX_FILES && (
                <label className="btn btn-soft file-btn">Add more files
                  <input aria-label="Add more files" type="file" multiple accept="image/png,image/jpeg,application/pdf,.png,.jpg,.jpeg,.pdf,.docx,.xlsx,.pptx" onChange={(e: ChangeEvent<HTMLInputElement>) => { void addFiles(e.target.files); e.target.value = ""; }} />
                </label>
              )}
            </div>
          </>
        )}

        {error && entries.length > 0 && <div className="alert alert-error" role="alert">{error}</div>}
        {message && <p className="status status-ok" role="status">{message}</p>}
        <p className="fine metadata-disclaimer">
          Images are re-encoded as PNG, which removes embedded image metadata. PDFs have their document Info, XMP and annotation author names removed while pages are preserved; metadata stored inside embedded image data may remain.
          Word, Excel and PowerPoint files lose their document properties, thumbnails, custom data, comments and edit history. This does not remove sensitive information visible in the file. Use the redaction tools for that.
        </p>
      </div>
    </main>
  );
}

/** Items still present after cleaning that count as metadata, not content. */
function leftover(after: MetaReport): MetaItem[] {
  return after.items.filter((i) => !CONTENT_GROUPS.has(i.group));
}

function FileCard({ entry, busy, onRemove }: { entry: Entry; busy: boolean; onRemove: () => void }) {
  const { report, cleaned } = entry;
  const counts = report ? riskCounts(report) : null;
  const groups = new Map<string, MetaItem[]>();
  for (const item of report?.items ?? []) groups.set(item.group, [...(groups.get(item.group) ?? []), item]);
  const left = cleaned ? leftover(cleaned.after) : [];
  return (
    <section className="card meta-card">
      <div className="meta-head">
        <div className="metadata-file-icon" aria-hidden="true">{ICON[entry.kind]}</div>
        <div className="metadata-file-copy">
          <strong title={entry.file.name}>{entry.file.name}</strong>
          <span>{LABEL[entry.kind]} · {(entry.file.size / 1048576).toFixed(1)} MB</span>
        </div>
        {counts && (
          <span className="meta-risks" aria-label={`${counts.high} high, ${counts.medium} medium, ${counts.low} low risk items`}>
            {counts.high > 0 && <span className="risk risk-high">{counts.high} high</span>}
            {counts.medium > 0 && <span className="risk risk-medium">{counts.medium} medium</span>}
            {counts.low > 0 && <span className="risk risk-low">{counts.low} low</span>}
            {report && report.items.length === 0 && <span className="risk risk-none">None found</span>}
          </span>
        )}
        <button className="btn btn-ghost" onClick={onRemove} disabled={busy} aria-label={`Remove ${entry.file.name}`}>✕</button>
      </div>
      {entry.readError && <p className="alert alert-error" role="alert">{entry.readError}</p>}
      {!report && !entry.readError && <p className="fine pad"><span className="spinner" /> Reading…</p>}
      {report && report.items.length > 0 && (
        <details className="meta-details" open={counts !== null && counts.high > 0}>
          <summary>What this file is hiding ({report.items.length})</summary>
          {[...groups.entries()].map(([group, items]) => (
            <div key={group} className="meta-group">
              <h3>{group}</h3>
              <dl>
                {items.map((item, i) => (
                  <div key={i} className={`meta-row risk-${item.risk}`}>
                    <dt><span className={`dot dot-${item.risk}`} aria-hidden="true" /><span className="sr-only">{item.risk} risk: </span>{item.label}</dt>
                    <dd title={item.value}>{item.value}</dd>
                  </div>
                ))}
              </dl>
            </div>
          ))}
        </details>
      )}
      {report && report.items.length === 0 && !entry.readError && <p className="fine pad">✓ No metadata found in this file.</p>}
      {report?.notes.filter((n) => !/^No EXIF/.test(n)).map((n, i) => <p key={i} className="fine pad">{n}</p>)}
      {entry.cleanError && <p className="alert alert-error" role="alert">{entry.cleanError}</p>}
      {cleaned && (
        <div className={`meta-after ${left.length ? "warn" : "ok"}`}>
          <strong>{left.length ? "After cleaning, the file still shows:" : "✓ Checked the cleaned file: no metadata left"}</strong>
          {cleaned.steps.length > 0 && <small>Removed: {cleaned.steps.join("; ")}.</small>}
          {left.length > 0 && <ul>{left.map((i, n) => <li key={n}><strong>{i.label}</strong> {i.value}</li>)}</ul>}
        </div>
      )}
    </section>
  );
}

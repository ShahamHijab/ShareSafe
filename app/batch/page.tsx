"use client";

import { ChangeEvent, DragEvent, useEffect, useMemo, useRef, useState } from "react";
import { CustomRulesPanel } from "@/components/CustomRulesPanel";
import { Header } from "@/components/Header";
import { DownloadIcon, LockIcon, RefreshIcon, ShieldIcon, UploadIcon } from "@/components/Icons";
import { ImageReviewStage } from "@/components/ImageReviewStage";
import { categoryIcons } from "@/lib/categoryIcons";
import { useCustomRules } from "@/lib/customRulesStore";
import type { OCRWord } from "@/lib/detectPatterns";
import { downloadBlob } from "@/lib/download";
import { renderRedactedPNG } from "@/lib/imageExport";
import { createOcrWorker, customDetections, scanSource, type OcrWorker } from "@/lib/scanPipeline";
import { detectionTitle, type Category, type Detection, type Rect } from "@/lib/types";
import { buildZip, textEntry, uniqueNames } from "@/lib/zip";
import { verifyImageBlob } from "@/lib/verifyExport";
import { reportIsClean, type VerifyReport } from "@/lib/verify";

const MAX_FILES = 30;
const MAX_BYTES = 15 * 1024 * 1024;

type Item = {
  id: string;
  file: File;
  url: string;
  status: "queued" | "scanning" | "ready" | "error";
  error?: string;
  detections: Detection[];
  words?: { primary: OCRWord[]; sparse: OCRWord[] };
  verify?: { clean: boolean; leaks: number; blackoutFailures: number; rescanned: boolean };
};

let counter = 0;

export default function BatchPage() {
  const [items, setItems] = useState<Item[]>([]);
  const [current, setCurrent] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [note, setNote] = useState("");
  const [scanning, setScanning] = useState(false);
  const [exporting, setExporting] = useState<string>("");
  const [rescan, setRescan] = useState(true);
  const [done, setDone] = useState("");
  const { rules: customRules } = useCustomRules();
  const rulesRef = useRef(customRules);
  const itemsRef = useRef<Item[]>([]);
  const cancelled = useRef(false);
  const workerRef = useRef<OcrWorker | null>(null);
  const running = useRef(false);

  itemsRef.current = items;
  useEffect(() => () => {
    cancelled.current = true;
    for (const it of itemsRef.current) URL.revokeObjectURL(it.url);
    void workerRef.current?.terminate();
  }, []);

  // Editing a rule re-applies it to every scanned image from its stored OCR text.
  useEffect(() => {
    rulesRef.current = customRules;
    setItems((all) => all.map((it) => {
      if (!it.words) return it;
      const kept = it.detections.filter((d) => d.category !== "Custom rule");
      const prev = new Map(it.detections.filter((d) => d.category === "Custom rule").map((d) => [d.text.toLowerCase() + d.ruleName, d.selected]));
      const fresh = customDetections(it.words.primary, it.words.sparse, customRules, `${it.id}-custom`).map((d) => ({ ...d, selected: prev.get(d.text.toLowerCase() + d.ruleName) ?? true }));
      return { ...it, detections: [...kept, ...fresh] };
    }));
  }, [customRules]);

  function addFiles(list: FileList | File[] | null | undefined) {
    const files = Array.from(list ?? []);
    if (!files.length) return;
    const skipped: string[] = [];
    const fresh: Item[] = [];
    for (const file of files) {
      if (!["image/png", "image/jpeg"].includes(file.type)) { skipped.push(`${file.name} (not PNG/JPEG)`); continue; }
      if (file.size > MAX_BYTES) { skipped.push(`${file.name} (over 15 MB)`); continue; }
      if (itemsRef.current.length + fresh.length >= MAX_FILES) { skipped.push(`${file.name} (limit of ${MAX_FILES})`); continue; }
      fresh.push({ id: `b${++counter}`, file, url: URL.createObjectURL(file), status: "queued", detections: [] });
    }
    setNote(skipped.length ? `Skipped: ${skipped.slice(0, 4).join(", ")}${skipped.length > 4 ? ` and ${skipped.length - 4} more` : ""}.` : "");
    if (!fresh.length) return;
    setDone("");
    setItems((all) => [...all, ...fresh]);
    setCurrent((c) => c ?? fresh[0].id);
    void runQueue();
  }

  async function runQueue() {
    if (running.current) return; // one runner drains the queue and picks up items added meanwhile
    running.current = true;
    setScanning(true); cancelled.current = false;
    let worker: OcrWorker | null = null;
    try {
      worker = await createOcrWorker();
      workerRef.current = worker;
      for (;;) {
        if (cancelled.current) break;
        let next = itemsRef.current.find((it) => it.status === "queued");
        if (!next) {
          // Files dropped a moment ago may not have rendered into the list yet: look once more before stopping.
          await new Promise((resolve) => setTimeout(resolve, 150));
          next = itemsRef.current.find((it) => it.status === "queued");
          if (!next) break;
        }
        patch(next.id, { status: "scanning" });
        try {
          const image = new Image();
          image.src = next.url;
          await image.decode();
          if (image.naturalWidth > 12000 || image.naturalHeight > 12000 || image.naturalWidth * image.naturalHeight > 60_000_000) throw new Error("Image is over 60 megapixels.");
          const outcome = await scanSource(worker, image, { customRules: rulesRef.current, idPrefix: next.id, isCancelled: () => cancelled.current });
          if (!outcome) { patch(next.id, { status: "queued" }); break; }
          patch(next.id, { status: "ready", detections: outcome.detections, words: outcome.words });
        } catch (error) {
          patch(next.id, { status: "error", error: error instanceof Error ? error.message : "Could not scan this image." });
        }
      }
    } catch (error) {
      setNote(error instanceof Error ? `The scanner could not start: ${error.message}` : "The scanner could not start.");
      setItems((all) => all.map((it) => (it.status === "scanning" ? { ...it, status: "queued" } : it)));
    } finally {
      if (worker) await worker.terminate().catch(() => undefined);
      workerRef.current = null;
      running.current = false;
      setScanning(false);
    }
  }

  const patch = (id: string, change: Partial<Item>) => setItems((all) => all.map((it) => (it.id === id ? { ...it, ...change } : it)));
  const stopScan = () => { cancelled.current = true; };

  function remove(id: string) {
    setItems((all) => {
      const gone = all.find((it) => it.id === id);
      if (gone) URL.revokeObjectURL(gone.url);
      const rest = all.filter((it) => it.id !== id);
      setCurrent((c) => (c === id ? rest[0]?.id ?? null : c));
      return rest;
    });
  }
  function reset() {
    cancelled.current = true;
    for (const it of itemsRef.current) URL.revokeObjectURL(it.url);
    setItems([]); setCurrent(null); setNote(""); setDone("");
  }

  const toggle = (itemId: string, detId: string) => { setDone(""); setItems((all) => all.map((it) => it.id !== itemId ? it : { ...it, verify: undefined, detections: it.detections.map((d) => d.id === detId ? { ...d, selected: !d.selected } : d) })); };
  const addBox = (itemId: string, rect: Rect) => { setDone(""); setItems((all) => all.map((it) => it.id !== itemId ? it : { ...it, verify: undefined, detections: [...it.detections, { id: `manual-${Date.now()}`, category: "Possible secret", text: "Manual redaction", confidence: "Heuristic", rect, selected: true }] })); };
  const setCategory = (category: Category, selected: boolean) => { setDone(""); setItems((all) => all.map((it) => ({ ...it, verify: undefined, detections: it.detections.map((d) => d.category === category ? { ...d, selected } : d) }))); };

  const categories = useMemo(() => {
    const map = new Map<Category, { total: number; on: number }>();
    for (const it of items) for (const d of it.detections) {
      const e = map.get(d.category) ?? { total: 0, on: 0 };
      e.total++; if (d.selected) e.on++;
      map.set(d.category, e);
    }
    return [...map.entries()].sort((a, b) => b[1].total - a[1].total);
  }, [items]);

  const waiting = items.filter((it) => it.status === "queued").length;
  const active = items.find((it) => it.id === current) ?? null;
  const readyItems = items.filter((it) => it.status === "ready");
  const totalHidden = readyItems.reduce((n, it) => n + it.detections.filter((d) => d.selected).length, 0);

  async function exportAll() {
    if (!readyItems.length || exporting) return;
    setDone(""); setExporting("Preparing…");
    let worker: OcrWorker | null = null;
    try {
      const names = uniqueNames(readyItems.map((it) => `${it.file.name.replace(/\.[^.]+$/, "") || "image"}-protected.png`));
      const entries = [];
      const lines: string[] = ["ShareSafe batch report", `Created locally on this device. This report lists categories and counts only, never the hidden content.`, ""];
      let problems = 0;
      if (rescan) worker = await createOcrWorker();
      for (let i = 0; i < readyItems.length; i++) {
        const it = readyItems[i];
        setExporting(`${rescan ? "Exporting and verifying" : "Exporting"} ${i + 1} of ${readyItems.length}…`);
        const image = new Image();
        image.src = it.url;
        await image.decode();
        const snapshot = it.detections.map((d) => ({ ...d }));
        const blob = await renderRedactedPNG(image, snapshot);
        let report: VerifyReport;
        try {
          report = await verifyImageBlob(blob, snapshot, { worker: worker ?? undefined, pixelsOnly: !rescan, customRules: rulesRef.current, idPrefix: `${it.id}v` });
        } catch {
          report = { blackout: { boxes: 0, ok: 0, failures: [] }, findings: [], rescanned: false, extraChecks: [{ label: "Verification could not run", ok: false }] };
        }
        const leaks = report.findings.filter((f) => f.kind === "leak").length;
        const clean = reportIsClean(report);
        if (!clean) problems++;
        patch(it.id, { verify: { clean, leaks, blackoutFailures: report.blackout.failures.length, rescanned: report.rescanned } });
        entries.push({ name: names[i], data: new Uint8Array(await blob.arrayBuffer()) });
        const byCat = new Map<string, number>();
        for (const d of snapshot) if (d.selected) byCat.set(detectionTitle(d), (byCat.get(detectionTitle(d)) ?? 0) + 1);
        lines.push(`${names[i]}`, `  hidden: ${[...byCat.entries()].map(([c, n]) => `${n} ${c}`).join(", ") || "nothing"}`,
          `  blackout check: ${report.blackout.failures.length ? `FAILED (${report.blackout.failures.length} boxes)` : `passed (${report.blackout.boxes} boxes)`}`,
          `  re-scan: ${report.rescanned ? (leaks ? `${leaks} possible leftover(s)` : "nothing found") : "not run"}`, "");
      }
      entries.push(textEntry("sharesafe-report.txt", lines.join("\n")));
      const zip = buildZip(entries);
      downloadBlob(new Blob([zip as BlobPart], { type: "application/zip" }), "sharesafe-batch-protected.zip");
      setDone(problems ? `Saved ${readyItems.length} images, but ${problems} need${problems === 1 ? "s" : ""} a look. Open the flagged items, fix them and export again.` : `Saved ${readyItems.length} protected image${readyItems.length === 1 ? "" : "s"} in one ZIP. Every export passed verification.`);
    } catch (error) {
      setDone(error instanceof Error ? `Export failed: ${error.message}` : "Export failed.");
    } finally {
      if (worker) await worker.terminate().catch(() => undefined);
      setExporting("");
    }
  }

  return (
    <main className="tool tool-image">
      <Header />
      <div className="tool-wrap">
        <div className="tool-title">
          <span className="tool-emoji">🗂️</span>
          <div><h1>Batch redaction</h1><p>Drop in up to {MAX_FILES} screenshots. Review each. Download one ZIP.</p></div>
          {items.length > 0 && <button className="btn btn-ghost" onClick={reset}><RefreshIcon /> Start over</button>}
        </div>
        <p className="metadata-note"><ShieldIcon /> Source metadata is removed from every export. Everything runs in this tab.</p>
        <CustomRulesPanel />

        {items.length === 0 ? (
          <div className={`dropzone ${dragging ? "is-dragging" : ""}`}
            onDragEnter={(e) => { e.preventDefault(); setDragging(true); }} onDragOver={(e) => e.preventDefault()}
            onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragging(false); }}
            onDrop={(e: DragEvent<HTMLDivElement>) => { e.preventDefault(); setDragging(false); addFiles(e.dataTransfer.files); }}>
            <div className="drop-icon"><UploadIcon /></div>
            <h2>Drop your screenshots here</h2>
            <p>PNG, JPG or JPEG · up to {MAX_FILES} files · 15 MB each</p>
            <label className="btn btn-primary file-btn">Choose images
              <input aria-label="Choose image files" type="file" multiple accept="image/png,image/jpeg,.png,.jpg,.jpeg" onChange={(e: ChangeEvent<HTMLInputElement>) => { addFiles(e.target.files); e.target.value = ""; }} />
            </label>
            <span className="drop-note"><LockIcon /> Processed locally. Nothing is uploaded.</span>
            {note && <div className="alert alert-error" role="alert">{note}</div>}
          </div>
        ) : (
          <div className="batch">
            <aside className="card batch-queue">
              <div className="card-bar">
                <h2>Queue</h2>
                <span className="badge">{readyItems.length}/{items.length} scanned</span>
              </div>
              {scanning && <div className="batch-progress"><div className="spinner" /><span>Scanning…</span><button className="btn btn-ghost" onClick={stopScan}>Stop</button></div>}
              {!scanning && waiting > 0 && <button className="btn btn-soft queue-add" onClick={() => void runQueue()}>Scan the {waiting} waiting</button>}
              <ul className="queue-list">
                {items.map((it) => {
                  const flagged = it.detections.filter((d) => d.selected).length;
                  return (
                    <li key={it.id} className={it.id === current ? "active" : ""}>
                      <button className="queue-item" onClick={() => setCurrent(it.id)} aria-current={it.id === current}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={it.url} alt="" />
                        <span className="queue-copy">
                          <strong title={it.file.name}>{it.file.name}</strong>
                          <small>
                            {it.status === "queued" && "Waiting…"}
                            {it.status === "scanning" && "Scanning…"}
                            {it.status === "error" && (it.error ?? "Could not scan")}
                            {it.status === "ready" && `${flagged} to hide`}
                            {it.verify && (it.verify.clean ? " · ✓ verified" : ` · ! ${it.verify.leaks ? `${it.verify.leaks} leftover` : "check failed"}`)}
                          </small>
                        </span>
                      </button>
                      <button className="btn btn-ghost queue-remove" onClick={() => remove(it.id)} aria-label={`Remove ${it.file.name}`}>✕</button>
                    </li>
                  );
                })}
              </ul>
              {items.length < MAX_FILES && (
                <label className="btn btn-soft file-btn queue-add">Add more
                  <input aria-label="Add more images" type="file" multiple accept="image/png,image/jpeg,.png,.jpg,.jpeg" onChange={(e: ChangeEvent<HTMLInputElement>) => { addFiles(e.target.files); e.target.value = ""; }} />
                </label>
              )}
              {note && <p className="fine pad">{note}</p>}
            </aside>

            <div className="batch-main">
              {active && active.status !== "error" ? (
                <ImageReviewStage src={active.url} name={active.file.name} detections={active.detections}
                  onToggle={(id) => toggle(active.id, id)} onAddBox={(rect) => addBox(active.id, rect)}
                  loading={active.status === "queued" || active.status === "scanning"} loadingLabel={active.status === "queued" ? "Waiting in the queue…" : "Sniffing out secrets…"} />
              ) : active ? (
                <div className="card empty"><span className="empty-emoji">⚠️</span><span>{active.error ?? "This image could not be scanned."}</span></div>
              ) : null}
              {active && active.detections.length > 0 && (
                <section className="card">
                  <div className="card-bar"><h2>Found in this image</h2><span className="badge">{active.detections.filter((d) => d.selected).length} to hide</span></div>
                  <div className="det-list det-list-flat">
                    {active.detections.map((d) => (
                      <button key={d.id} className={`det ${d.selected ? "on" : ""}`} onClick={() => toggle(active.id, d.id)}>
                        <span className="det-check">{d.selected ? "✓" : ""}</span>
                        <span className="det-icon">{categoryIcons[d.category]}</span>
                        <span className="det-copy"><strong>{detectionTitle(d)}</strong><span title={d.text}>{d.text}</span></span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </div>

            <aside className="batch-side">
              <section className="card">
                <div className="card-bar"><h2>Apply to all</h2></div>
                {categories.length ? (
                  <ul className="cat-list">
                    {categories.map(([cat, c]) => (
                      <li key={cat}>
                        <span className="det-icon">{categoryIcons[cat]}</span>
                        <span className="cat-name">{cat}<small>{c.on} of {c.total} hidden</small></span>
                        <button className="btn btn-soft" onClick={() => setCategory(cat, c.on < c.total)}>{c.on < c.total ? "Hide all" : "Keep all"}</button>
                      </li>
                    ))}
                  </ul>
                ) : <p className="fine pad">Categories found across the batch appear here, so you can hide or keep a whole type at once.</p>}
              </section>
              <label className="rule-remember">
                <input type="checkbox" checked={rescan} onChange={(e) => setRescan(e.target.checked)} />
                <span>Re-scan every export to verify it<small>Slower, but catches anything still visible. The pixel check always runs.</small></span>
              </label>
              <button className="btn btn-primary btn-big" onClick={() => void exportAll()} disabled={!readyItems.length || !!exporting || totalHidden === 0}>
                <DownloadIcon /> {exporting || `Download ZIP (${readyItems.length} image${readyItems.length === 1 ? "" : "s"})`}
              </button>
              {done && <p className={`status ${/need|failed/i.test(done) ? "status-error" : "status-ok"}`} role="status">{done}</p>}
              <p className="fine">Auto-detection can miss things. Look through every image before you share the ZIP.</p>
            </aside>
          </div>
        )}
      </div>
    </main>
  );
}

"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { CustomRulesPanel } from "@/components/CustomRulesPanel";
import { Header } from "@/components/Header";
import { DownloadIcon, RefreshIcon, ShieldIcon } from "@/components/Icons";
import { VerifyPanel, type VerifyView } from "@/components/VerifyPanel";
import { categoryIcons } from "@/lib/categoryIcons";
import { newRuleId, type CustomRule } from "@/lib/customRules";
import { useCustomRules } from "@/lib/customRulesStore";
import { downloadBlob } from "@/lib/download";
import { readMetadata, type MetaReport } from "@/lib/metadataRead";
import { redactOffice, scanOffice, verifyOfficeOutput, type OfficeHit, type OfficeScan } from "@/lib/officeRedact";
import { DEFAULT_SCRUB, type ScrubOptions } from "@/lib/officeScrub";
import { OFFICE_LABEL, officeKindOf, openPackage, type Files, type OfficeKind } from "@/lib/ooxml";
import type { Category } from "@/lib/types";

const MIME: Record<OfficeKind, string> = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Review screen for Word and Excel files. Real text redaction: matches are overwritten inside the file's XML. */
export function OfficeRedactor({ file, onReset }: { file: File; onReset: () => void }) {
  const kind = officeKindOf(file.name) as OfficeKind;
  const { rules: customRules } = useCustomRules();
  const filesRef = useRef<Files | null>(null);
  const bytesRef = useRef<Uint8Array | null>(null);
  const [loadError, setLoadError] = useState("");
  const [ready, setReady] = useState(false);
  const [scan, setScan] = useState<OfficeScan | null>(null);
  const [unselected, setUnselected] = useState<Set<string>>(new Set());
  const [scrub, setScrub] = useState<ScrubOptions>(DEFAULT_SCRUB);
  const [terms, setTerms] = useState<string[]>([]);
  const [termDraft, setTermDraft] = useState("");
  const [meta, setMeta] = useState<MetaReport | null>(null);
  const [scanning, setScanning] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState("");
  const [saved, setSaved] = useState("");
  const [verifyView, setVerifyView] = useState<VerifyView | null>(null);
  const [filter, setFilter] = useState<"all" | Category>("all");

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const bytes = new Uint8Array(await file.arrayBuffer());
        const files = openPackage(bytes, kind);
        if (cancelled) return;
        bytesRef.current = bytes; filesRef.current = files;
        setMeta(await readMetadata(file.name, bytes));
        setReady(true);
      } catch (error) {
        if (!cancelled) setLoadError(error instanceof Error ? error.message : "Could not open this file.");
      }
    })();
    return () => { cancelled = true; };
  }, [file, kind]);

  const manualRules: CustomRule[] = useMemo(() => terms.map((t) => ({
    id: `manual-${t}`, name: "Added by you", kind: "keywords" as const, pattern: t, caseSensitive: false, wholeWord: false, enabled: true,
  })), [terms]);

  useEffect(() => {
    if (!ready || !filesRef.current) return;
    setScanning(true);
    // Let the "Scanning…" state paint before the (synchronous) scan runs.
    const timer = setTimeout(() => {
      try {
        setScan(scanOffice(filesRef.current as Files, kind, { customRules: [...customRules, ...manualRules], scrub }));
      } catch (error) {
        setLoadError(error instanceof Error ? error.message : "Could not scan this file.");
      } finally { setScanning(false); }
    }, 30);
    return () => clearTimeout(timer);
  }, [ready, kind, customRules, manualRules, scrub]);

  const hits = scan?.hits ?? [];
  const selected = hits.filter((h) => !unselected.has(h.id));
  const categories = useMemo(() => [...new Set(hits.map((h) => h.category))], [hits]);
  const shown = filter === "all" ? hits : hits.filter((h) => h.category === filter);

  const toggle = (id: string) => setUnselected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const setMany = (items: OfficeHit[], on: boolean) => setUnselected((s) => { const n = new Set(s); for (const h of items) { if (on) n.delete(h.id); else n.add(h.id); } return n; });

  function addTerm() {
    const t = termDraft.trim();
    if (t.length < 2 || terms.includes(t)) return;
    setTerms([...terms, t]); setTermDraft("");
  }

  function exportFile() {
    const files = filesRef.current;
    if (!files) return;
    setExporting(true); setExportError(""); setSaved(""); setVerifyView(null);
    // Yield so the button state paints.
    setTimeout(() => {
      try {
        const result = redactOffice(files, kind, selected, { scrub, customRules: [...customRules, ...manualRules] });
        const name = `${file.name.replace(/\.[^.]+$/, "") || "sharesafe"}-protected.${kind}`;
        downloadBlob(new Blob([result.bytes as BlobPart], { type: MIME[kind] }), name);
        const kept = hits.filter((h) => unselected.has(h.id)).map((h) => h.text);
        const verdict = verifyOfficeOutput(result.bytes, kind, result.redactedStrings, kept, scrub);
        setVerifyView({
          checks: verdict.checks,
          leaks: verdict.leaks.slice(0, 20).map((l) => ({ title: "Still in the file", text: l.text, reason: `Found in ${l.part}` })),
          kept: kept.slice(0, 20).map((t) => ({ title: "Kept", text: t })),
          note: result.scrubbed.length ? `Metadata removed: ${result.scrubbed.join("; ")}.` : undefined,
        });
        setSaved(`Saved. ${result.redactedCount} item${result.redactedCount === 1 ? "" : "s"} overwritten inside the file.`);
      } catch (error) {
        setExportError(error instanceof Error ? error.message : "Could not export this file.");
      } finally { setExporting(false); }
    }, 30);
  }

  const metaHigh = meta?.items.filter((i) => i.risk === "high") ?? [];

  return (
    <main className="tool tool-pdf">
      <Header />
      <div className="tool-wrap">
        <div className="tool-title">
          <span className="tool-emoji">{kind === "docx" ? "📝" : "📊"}</span>
          <div><h1>{OFFICE_LABEL[kind]} redaction</h1><p>Sensitive text is overwritten inside the file. Layout stays the same.</p></div>
          <button className="btn btn-ghost" onClick={onReset}><RefreshIcon /> Start over</button>
        </div>
        <p className="metadata-note"><ShieldIcon /> Author, company, comments, edit history and other metadata are removed from the export.</p>
        <CustomRulesPanel hint="Rules also apply to this document. Words you add here are matched in every paragraph and cell." />

        {loadError ? <div className="alert alert-error" role="alert">{loadError}</div> : !ready || !scan ? (
          <div className="card empty"><div className="spinner" /><span>{ready ? "Scanning the text…" : "Opening the file…"}</span></div>
        ) : (
          <div className="editor office-editor">
            <section className="card">
              <div className="card-bar">
                <h2 title={file.name}>{file.name}</h2>
                <span className="badge">{selected.length} of {hits.length} to hide</span>
              </div>
              {categories.length > 1 && (
                <div className="chips" role="group" aria-label="Filter by type">
                  <button className={`chip ${filter === "all" ? "on" : ""}`} onClick={() => setFilter("all")}>All ({hits.length})</button>
                  {categories.map((c) => <button key={c} className={`chip ${filter === c ? "on" : ""}`} onClick={() => setFilter(c)}>{categoryIcons[c]} {c} ({hits.filter((h) => h.category === c).length})</button>)}
                </div>
              )}
              {hits.length > 0 && (
                <div className="bulk">
                  <button className="btn btn-soft" onClick={() => setMany(shown, true)}>Select {filter === "all" ? "all" : "these"}</button>
                  <button className="btn btn-soft" onClick={() => setMany(shown, false)}>Select none</button>
                  {scanning && <span className="fine">Rescanning…</span>}
                </div>
              )}
              {shown.length ? (
                <div className="det-list office-hits">
                  {shown.slice(0, 400).map((h) => {
                    const on = !unselected.has(h.id);
                    return (
                      <button key={h.id} className={`det ${on ? "on" : ""}`} onClick={() => toggle(h.id)} aria-pressed={on}>
                        <span className="det-check">{on ? "✓" : ""}</span>
                        <span className="det-icon">{categoryIcons[h.category]}</span>
                        <span className="det-copy">
                          <strong>{h.category === "Custom rule" && h.ruleName ? `Custom rule · ${h.ruleName}` : h.category} <small className="loc">{h.location}</small></strong>
                          <span className="ctx" title={h.context}>{h.context}</span>
                        </span>
                      </button>
                    );
                  })}
                  {shown.length > 400 && <p className="fine pad">Showing the first 400 of {shown.length}. Use the filter to narrow the list. All selected items are redacted on export.</p>}
                </div>
              ) : (
                <div className="empty"><span className="empty-emoji">🕵️</span><span>{hits.length ? "Nothing in this filter." : "Nothing sensitive was found. You can still add words below."}</span></div>
              )}
              <p className="fine pad">Scanned {scan.unitsScanned.toLocaleString()} paragraph{scan.unitsScanned === 1 ? "" : "s"}/cells. Matches are replaced by █ characters.</p>
            </section>

            <aside className="side">
              <section className="card">
                <div className="card-bar"><h2>Also hide this text</h2></div>
                <div className="term-add">
                  <label htmlFor="office-term" className="sr-only">Text to hide everywhere</label>
                  <input id="office-term" value={termDraft} maxLength={200} placeholder="A name, code or phrase" onChange={(e) => setTermDraft(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addTerm(); }} />
                  <button className="btn btn-soft" onClick={addTerm} disabled={termDraft.trim().length < 2}>Add</button>
                </div>
                {terms.length > 0 && (
                  <ul className="term-list">
                    {terms.map((t) => <li key={t}><span>{t}</span><button className="btn btn-ghost" aria-label={`Remove ${t}`} onClick={() => setTerms(terms.filter((x) => x !== t))}>✕</button></li>)}
                  </ul>
                )}
                <p className="fine pad">Hides every occurrence, ignoring capitals. Use it for anything the detectors cannot know about.</p>
              </section>

              <section className="card">
                <div className="card-bar"><h2>Clean-up options</h2></div>
                <div className="opts">
                  <label><input type="checkbox" checked={scrub.removeComments} onChange={(e) => setScrub({ ...scrub, removeComments: e.target.checked })} /> <span>Remove comments and notes<small>If kept, they are scanned too and commenter names are made anonymous.</small></span></label>
                  {kind === "docx" && <label><input type="checkbox" checked={scrub.acceptRevisions} onChange={(e) => setScrub({ ...scrub, acceptRevisions: e.target.checked })} /> <span>Accept tracked changes<small>Deleted text is still stored in a file until changes are accepted.</small></span></label>}
                </div>
              </section>

              {meta && meta.items.length > 0 && (
                <section className="card">
                  <div className="card-bar"><h2>Metadata being removed</h2><span className="badge">{meta.items.length}</span></div>
                  <ul className="meta-mini">
                    {(metaHigh.length ? metaHigh : meta.items).slice(0, 6).map((i, n) => <li key={n}><strong>{i.label}</strong><span title={i.value}>{i.value}</span></li>)}
                  </ul>
                </section>
              )}

              {scan.warnings.length > 0 && (
                <section className="card warn-card">
                  <div className="card-bar"><h2>Not covered</h2></div>
                  <ul className="warn-list">{scan.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
                </section>
              )}

              <button className="btn btn-primary btn-big" onClick={exportFile} disabled={exporting || scanning}>
                <DownloadIcon /> {exporting ? "Working…" : `Download protected .${kind}`}
              </button>
              {exportError && <p className="status status-error" role="alert">{exportError}</p>}
              {saved && <p className="status status-ok" role="status">{saved}</p>}
              <VerifyPanel running={false} view={verifyView} title="Check of the exported file" />
              <p className="fine">Always open the exported file and look through it before sharing. Detection can miss things.</p>
            </aside>
          </div>
        )}
      </div>
    </main>
  );
}

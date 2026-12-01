"use client";

import { categoryIcons } from "@/lib/categoryIcons";
import { reportIsClean, type VerifyReport } from "@/lib/verify";

export type VerifyCheck = { label: string; ok: boolean; detail?: string };
export type VerifyView = {
  checks: VerifyCheck[];
  leaks: { title: string; text: string; reason?: string; icon?: string }[];
  kept: { title: string; text: string; icon?: string }[];
  note?: string;
};

/** Turn a pixel/re-scan report into the lines the panel shows. */
export function viewFromReport(report: VerifyReport): VerifyView {
  const { blackout } = report;
  const checks: VerifyCheck[] = [];
  if (blackout.boxes === 0) checks.push({ label: "No boxes were selected, so there was nothing to black out", ok: true });
  else if (blackout.failures.length === 0) checks.push({ label: `All ${blackout.boxes} hidden box${blackout.boxes === 1 ? " is" : "es are"} solid black in the exported pixels`, ok: true });
  else checks.push({ label: `${blackout.failures.length} of ${blackout.boxes} hidden boxes are not fully black`, ok: false, detail: "Part of the original may show through. Do not share this file." });
  if (report.rescanned) {
    const leaks = report.findings.filter((f) => f.kind === "leak").length;
    checks.push({ label: leaks ? `${leaks} possible leftover${leaks === 1 ? "" : "s"} found when the export was re-scanned` : "Re-scanning the export found nothing sensitive that is still visible", ok: leaks === 0 });
  }
  checks.push(...report.extraChecks);
  return {
    checks,
    leaks: report.findings.filter((f) => f.kind === "leak").map((f) => ({ title: f.category, text: f.text, reason: f.reason, icon: categoryIcons[f.category] })),
    kept: report.findings.filter((f) => f.kind === "kept").map((f) => ({ title: f.category, text: f.text, icon: categoryIcons[f.category] })),
    note: report.note,
  };
}

export function viewIsClean(view: VerifyView): boolean {
  return view.checks.every((c) => c.ok) && view.leaks.length === 0;
}

export { reportIsClean };

type Props = {
  running: boolean;
  message?: string;
  view?: VerifyView | null;
  error?: string;
  onRerun?: () => void;
  title?: string;
};

export function VerifyPanel({ running, message, view, error, onRerun, title = "Verification" }: Props) {
  if (!running && !view && !error) return null;
  const clean = view ? viewIsClean(view) : false;
  return (
    <section className={`card verify ${running ? "" : error ? "verify-warn" : clean ? "verify-ok" : "verify-warn"}`} aria-live="polite">
      <div className="card-bar">
        <h2>{title}</h2>
        {!running && view && <span className={`badge ${clean ? "badge-ok" : "badge-warn"}`}>{clean ? "Passed" : "Needs a look"}</span>}
      </div>
      {running && <div className="verify-running"><div className="spinner" /><span>{message || "Checking the exported file…"}</span></div>}
      {error && <p className="alert alert-error" role="alert">{error}</p>}
      {view && !running && (
        <>
          <ul className="verify-checks">
            {view.checks.map((c) => (
              <li key={c.label} className={c.ok ? "ok" : "bad"}>
                <span className="verify-mark" aria-hidden="true">{c.ok ? "✓" : "!"}</span>
                <span><span className="sr-only">{c.ok ? "Passed: " : "Problem: "}</span>{c.label}{c.detail && <small>{c.detail}</small>}</span>
              </li>
            ))}
          </ul>
          {view.leaks.length > 0 && (
            <div className="verify-block">
              <h3>Still visible. Review before sharing</h3>
              <ul className="verify-list">
                {view.leaks.map((l, i) => (
                  <li key={`${l.title}-${i}`}><span className="det-icon">{l.icon}</span><span><strong>{l.title}</strong> <span className="mono">{l.text}</span>{l.reason && <small>{l.reason}</small>}</span></li>
                ))}
              </ul>
              <p className="fine">Go back, add or enlarge a box over each one, and export again.</p>
            </div>
          )}
          {view.kept.length > 0 && (
            <details className="verify-block">
              <summary>{view.kept.length} item{view.kept.length === 1 ? "" : "s"} left visible on purpose</summary>
              <ul className="verify-list">
                {view.kept.map((l, i) => <li key={`${l.title}-${i}`}><span className="det-icon">{l.icon}</span><span><strong>{l.title}</strong> <span className="mono">{l.text}</span></span></li>)}
              </ul>
            </details>
          )}
          {view.note && <p className="fine">{view.note}</p>}
          {onRerun && <button className="btn btn-soft" onClick={onRerun}>Verify again</button>}
          <p className="fine">Verification is a second look by the same tools, not a guarantee. Check the file yourself when it matters.</p>
        </>
      )}
    </section>
  );
}

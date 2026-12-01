"use client";

import { useId, useState } from "react";
import { compileCustomRule, MAX_RULES, newRuleId, testCustomRule, type CustomRule } from "@/lib/customRules";
import { setCustomRules, setRememberRules, useCustomRules } from "@/lib/customRulesStore";

const EMPTY = { name: "", kind: "keywords" as CustomRule["kind"], pattern: "", caseSensitive: false, wholeWord: true };

/** Editor for user-defined redaction rules (keywords or regular expressions). Shared by every redaction tool. */
export function CustomRulesPanel({ hint }: { hint?: string }) {
  const { rules, remember } = useCustomRules();
  const [draft, setDraft] = useState(EMPTY);
  const [sample, setSample] = useState("");
  const uid = useId();

  const compiled = draft.pattern.trim() ? compileCustomRule(draft) : null;
  const tested = draft.pattern.trim() && sample ? testCustomRule(draft, sample) : null;
  const activeCount = rules.filter((r) => r.enabled && compileCustomRule(r).ok).length;

  function add() {
    if (!compiled || !compiled.ok || rules.length >= MAX_RULES) return;
    setCustomRules([...rules, { id: newRuleId(), name: draft.name.trim() || (draft.kind === "keywords" ? "Keywords" : "Pattern"), kind: draft.kind, pattern: draft.pattern.trim(), caseSensitive: draft.caseSensitive, wholeWord: draft.wholeWord, enabled: true }]);
    setDraft(EMPTY);
    setSample("");
  }
  const update = (id: string, patch: Partial<CustomRule>) => setCustomRules(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));

  return (
    <details className="card rules">
      <summary>
        <span className="rules-title">★ Your own rules</span>
        <span className="badge">{activeCount} active</span>
      </summary>
      <div className="rules-body">
        <p className="fine">{hint ?? "Add words, names or patterns that only you know are sensitive, like a project code name or an employee ID format. They are applied together with the built-in detectors."}</p>

        {rules.length > 0 && (
          <ul className="rules-list">
            {rules.map((rule) => {
              const result = compileCustomRule(rule);
              return (
                <li key={rule.id} className={result.ok ? "" : "rule-bad"}>
                  <label className="rule-toggle">
                    <input type="checkbox" checked={rule.enabled} onChange={(e) => update(rule.id, { enabled: e.target.checked })} aria-label={`Use rule ${rule.name}`} />
                    <span className="rule-name">{rule.name}</span>
                  </label>
                  <span className="rule-kind">{rule.kind === "regex" ? "pattern" : "keywords"}</span>
                  <code className="rule-pattern" title={rule.pattern}>{rule.pattern}</code>
                  {!result.ok && <span className="rule-error" role="alert">{result.error}</span>}
                  <button className="btn btn-ghost rule-remove" onClick={() => setCustomRules(rules.filter((r) => r.id !== rule.id))} aria-label={`Delete rule ${rule.name}`}>Delete</button>
                </li>
              );
            })}
          </ul>
        )}

        <div className="rule-form">
          <div className="rule-row">
            <label htmlFor={`${uid}-name`}>Name</label>
            <input id={`${uid}-name`} value={draft.name} maxLength={60} placeholder="e.g. Project codes" onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </div>
          <div className="rule-row">
            <label htmlFor={`${uid}-kind`}>Look for</label>
            <select id={`${uid}-kind`} value={draft.kind} onChange={(e) => setDraft({ ...draft, kind: e.target.value as CustomRule["kind"] })}>
              <option value="keywords">Words or phrases</option>
              <option value="regex">A pattern (regular expression)</option>
            </select>
          </div>
          <div className="rule-row">
            <label htmlFor={`${uid}-pattern`}>{draft.kind === "keywords" ? "Words (comma or new line)" : "Pattern"}</label>
            <textarea id={`${uid}-pattern`} rows={draft.kind === "keywords" ? 2 : 1} value={draft.pattern} spellCheck={false}
              placeholder={draft.kind === "keywords" ? "Project Falcon, Acme Corp" : "EMP-\\d{5}"}
              onChange={(e) => setDraft({ ...draft, pattern: e.target.value })} />
          </div>
          <div className="rule-checks">
            <label><input type="checkbox" checked={draft.caseSensitive} onChange={(e) => setDraft({ ...draft, caseSensitive: e.target.checked })} /> Match case</label>
            {draft.kind === "keywords" && <label><input type="checkbox" checked={draft.wholeWord} onChange={(e) => setDraft({ ...draft, wholeWord: e.target.checked })} /> Whole words only</label>}
          </div>
          {compiled && !compiled.ok && <p className="rule-error" role="alert">{compiled.error}</p>}
          <div className="rule-row">
            <label htmlFor={`${uid}-sample`}>Try it</label>
            <input id={`${uid}-sample`} value={sample} placeholder="Paste a sample line to test" onChange={(e) => setSample(e.target.value)} />
          </div>
          {tested && tested.ok && <p className="fine" role="status">{tested.matches.length ? `Matches ${tested.matches.length}: ${tested.matches.slice(0, 5).join(" · ")}` : "No match in that sample."}</p>}
          <button className="btn btn-primary" onClick={add} disabled={!compiled || !compiled.ok || rules.length >= MAX_RULES}>Add rule</button>
        </div>

        <label className="rule-remember">
          <input type="checkbox" checked={remember} onChange={(e) => setRememberRules(e.target.checked)} />
          <span>Remember my rules on this device<small>Saved in this browser only. Off by default, so rules disappear when you close the tab.</small></span>
        </label>
      </div>
    </details>
  );
}

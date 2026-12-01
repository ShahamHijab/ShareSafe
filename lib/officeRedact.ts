import { strFromU8, unzipSync } from "fflate";
import { toPatternRules, type CustomRule } from "./customRules";
import { detectInText } from "./detectPatterns";
import {
  attr, decodeXml, encodeXmlAttr, encodeXmlText, officeKindOf, partsMatching, readText, savePackage, tokenize, writeText,
  type Files, type OfficeKind,
} from "./ooxml";
import { DEFAULT_SCRUB, scrubPackage, type ScrubOptions } from "./officeScrub";
import type { Category, Detection } from "./types";

// Real text redaction for Word and Excel files.
//
// The text is read out of the document's XML, run through the same detectors as images and PDFs, and the chosen
// matches are overwritten with block characters (█) inside the XML itself, so the original characters are gone from
// the file. Nothing is hidden by a cover shape or a font colour. Everything not touched stays byte-identical.
// Detection is per paragraph (Word) or per cell (Excel), never across them.

export const BLOCK = "█";
const MAX_UNITS = 150_000;

export type OfficeHit = {
  id: string;
  part: string;
  unit: number;
  start: number;
  end: number;
  category: Category;
  text: string;
  confidence: Detection["confidence"];
  ruleName?: string;
  /** Short readable place: "Body · paragraph 4", "Sheet1!B7". */
  location: string;
  /** The surrounding sentence, for the review list. */
  context: string;
};

export type OfficeScan = {
  kind: OfficeKind;
  hits: OfficeHit[];
  unitsScanned: number;
  warnings: string[];
};

// ---- extracting text units --------------------------------------------------------------------------------

type Seg = { token: number; text: string } | { token: -1; text: string };
type Unit = { segs: Seg[]; text: string; phonetic: number[]; cellToken: number; cellRef: string };

type Spec = {
  /** Element that groups text into one unit (a paragraph, a shared string). Omit for one unit per text element. */
  unit?: string;
  text: RegExp;
  /** Insert a space for tabs and line breaks between runs. */
  breaks?: boolean;
  /** Text inside this element (phonetic guides) is kept out of the unit text. */
  skip?: string;
};

const selfClosing = (tag: string) => tag.endsWith("/>");
const tagName = (tag: string) => /^<\/?([A-Za-z0-9_:.-]+)/.exec(tag)?.[1] ?? "";

function extractUnits(tokens: string[], spec: Spec): Unit[] {
  const units: Unit[] = [];
  const stack: Unit[] = [];
  let skipDepth = 0;
  let cellToken = -1;
  let cellRef = "";
  const fresh = (): Unit => ({ segs: [], text: "", phonetic: [], cellToken, cellRef });
  const finish = (u: Unit) => {
    u.text = u.segs.map((s) => s.text).join("");
    if (u.segs.some((s) => s.token >= 0)) units.push(u);
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok[0] !== "<") continue;
    const name = tagName(tok);
    const closing = tok.startsWith("</");
    if (!closing && name === "c") { cellToken = i; cellRef = attr(tok, "r") ?? ""; }
    if (spec.skip && name === spec.skip) { skipDepth += closing ? -1 : selfClosing(tok) ? 0 : 1; continue; }
    if (spec.unit && name === spec.unit) {
      if (closing) { const u = stack.pop(); if (u) finish(u); }
      else if (!selfClosing(tok)) stack.push(fresh());
      continue;
    }
    if (!closing && spec.text.test(tok) && !selfClosing(tok)) {
      const next = tokens[i + 1];
      if (next !== undefined && next[0] !== "<") {
        const seg: Seg = { token: i + 1, text: decodeXml(next) };
        if (skipDepth > 0) { stack[stack.length - 1]?.phonetic.push(i + 1); continue; }
        if (spec.unit) {
          if (!stack.length) stack.push(fresh()); // text outside any paragraph gets its own unit
          stack[stack.length - 1].segs.push(seg);
        }
        else { const u = fresh(); u.segs.push(seg); finish(u); }
      }
      continue;
    }
    if (spec.breaks && !closing && stack.length && /^<w:(?:tab|br|cr|noBreakHyphen)\b/.test(tok)) {
      const top = stack[stack.length - 1];
      if (top.segs.length) top.segs.push({ token: -1, text: " " });
    }
  }
  while (stack.length) finish(stack.pop()!);
  return units;
}

type PartPlan = { part: string; label: string; specs: Spec[] };

const W_T = (revisions: boolean) => (revisions ? /^<w:(?:t|delText)(?:\s|>)/ : /^<w:t(?:\s|>)/);
const DRAWING_SPECS: Spec[] = [{ unit: "a:p", text: /^<a:t(?:\s|>)/ }, { text: /^<c:v(?:\s|>)/ }];

function planParts(files: Files, kind: OfficeKind, scrub: ScrubOptions): PartPlan[] {
  const plan: PartPlan[] = [];
  const add = (pattern: RegExp, label: (p: string) => string, specs: Spec[]) => {
    for (const part of partsMatching(files, pattern)) plan.push({ part, label: label(part), specs });
  };
  const keepRevisions = !scrub.acceptRevisions;
  if (kind === "docx") {
    const wspec: Spec[] = [
      { unit: "w:p", text: W_T(keepRevisions), breaks: true },
      { text: /^<w:instrText(?:\s|>)/ }, // field codes such as HYPERLINK "mailto:..."
    ];
    add(/^word\/document\.xml$/, () => "Body", wspec);
    add(/^word\/header\d*\.xml$/, () => "Header", wspec);
    add(/^word\/footer\d*\.xml$/, () => "Footer", wspec);
    add(/^word\/footnotes\.xml$/, () => "Footnotes", wspec);
    add(/^word\/endnotes\.xml$/, () => "Endnotes", wspec);
    if (!scrub.removeComments) add(/^word\/comments\.xml$/, () => "Comments", wspec);
    add(/^word\/(charts|diagrams)\/[^/]+\.xml$/, () => "Chart / diagram", DRAWING_SPECS);
  } else if (kind === "xlsx") {
    add(/^xl\/sharedStrings\.xml$/, () => "Shared strings", [{ unit: "si", text: /^<t(?:\s|>)/, skip: "rPh" }]);
    add(/^xl\/worksheets\/sheet[^/]*\.xml$/, () => "Sheet", [{ unit: "is", text: /^<t(?:\s|>)/ }]);
    if (!scrub.removeComments) add(/^xl\/comments(?:[^/]*\.xml|\/[^/]+\.xml)$/, () => "Comments", [{ unit: "comment", text: /^<t(?:\s|>)/ }]);
    add(/^xl\/(charts|diagrams|drawings)\/[^/]+\.xml$/, () => "Chart / drawing", DRAWING_SPECS);
  }
  return plan;
}

// ---- spreadsheets: sheet names and cell references ---------------------------------------------------------

function sheetNames(files: Files): Map<string, string> {
  const out = new Map<string, string>();
  const wb = readText(files, "xl/workbook.xml");
  const rels = readText(files, "xl/_rels/workbook.xml.rels");
  if (!wb || !rels) return out;
  const targets = new Map<string, string>();
  for (const rel of rels.match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = attr(rel, "Id"), target = attr(rel, "Target");
    if (id && target) targets.set(id, target.startsWith("/") ? target.slice(1) : `xl/${target}`);
  }
  for (const sheet of wb.match(/<sheet\b[^>]*>/g) ?? []) {
    const name = attr(sheet, "name"), id = attr(sheet, "r:id");
    const part = id ? targets.get(id) : undefined;
    if (name && part) out.set(part, name);
  }
  return out;
}

/** Which cells use each shared string, so a hit can say "Sheet1!B4" instead of "string 17". */
function sharedStringUsers(files: Files, names: Map<string, string>): Map<number, string[]> {
  const users = new Map<number, string[]>();
  for (const part of partsMatching(files, /^xl\/worksheets\/sheet[^/]*\.xml$/)) {
    const xml = readText(files, part) ?? "";
    const sheet = names.get(part) ?? part.replace(/^.*\//, "");
    for (const m of xml.matchAll(/<c\b([^>]*)\bt="s"([^>]*)>\s*<v>(\d+)<\/v>/g)) {
      const ref = attr(`<c ${m[1]} ${m[2]}>`, "r");
      if (!ref) continue;
      const list = users.get(Number(m[3])) ?? [];
      if (list.length < 6) list.push(`${sheet}!${ref}`);
      users.set(Number(m[3]), list);
    }
  }
  return users;
}

type ValueCell = { token: number; cellToken: number; ref: string; text: string; hasFormula: boolean };

/** Plain numbers and formula string results (<v> under t="n", no t, or t="str"). */
function valueCells(tokens: string[]): ValueCell[] {
  const out: ValueCell[] = [];
  let cell = -1, ref = "", type = "", hasFormula = false;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok[0] !== "<") continue;
    const name = tagName(tok);
    if (name === "c" && !tok.startsWith("</")) {
      cell = selfClosing(tok) ? -1 : i; ref = attr(tok, "r") ?? ""; type = attr(tok, "t") ?? "n"; hasFormula = false;
    } else if (name === "f" && cell >= 0 && !tok.startsWith("</")) hasFormula = true;
    else if (name === "v" && cell >= 0 && !tok.startsWith("</") && !selfClosing(tok) && (type === "n" || type === "str")) {
      const next = tokens[i + 1];
      if (next !== undefined && next[0] !== "<") out.push({ token: i + 1, cellToken: cell, ref, text: decodeXml(next), hasFormula });
    } else if (name === "c") cell = -1;
  }
  return out;
}

// ---- scanning ---------------------------------------------------------------------------------------------

function snippet(text: string, start: number, end: number): string {
  const before = text.slice(Math.max(0, start - 28), start).replace(/\s+/g, " ");
  const after = text.slice(end, end + 28).replace(/\s+/g, " ");
  return `${start > 28 ? "…" : ""}${before}⟦${text.slice(start, end)}⟧${after}${end + 28 < text.length ? "…" : ""}`;
}

export function scanOffice(files: Files, kind: OfficeKind, options: { customRules?: CustomRule[]; scrub?: ScrubOptions } = {}): OfficeScan {
  const scrub = options.scrub ?? DEFAULT_SCRUB;
  const detectOptions = { customRules: toPatternRules(options.customRules ?? []) };
  const hits: OfficeHit[] = [];
  const warnings: string[] = [];
  let scanned = 0;
  const names = kind === "xlsx" ? sheetNames(files) : new Map<string, string>();
  const users = kind === "xlsx" ? sharedStringUsers(files, names) : new Map<number, string[]>();

  const check = (part: string, label: string, unitIndex: number, text: string, where: string) => {
    if (text.length < 4 || scanned >= MAX_UNITS) return;
    scanned++;
    for (const span of detectInText(text, detectOptions)) {
      hits.push({
        id: `${part}#${unitIndex}:${span.start}-${span.end}`,
        part, unit: unitIndex, start: span.start, end: span.end,
        category: span.category, text: span.text, confidence: span.confidence, ruleName: span.ruleName,
        location: where || label,
        context: snippet(text, span.start, span.end),
      });
    }
  };

  for (const { part, label, specs } of planParts(files, kind, scrub)) {
    const tokens = tokenize(readText(files, part) ?? "");
    const sheet = names.get(part);
    specs.forEach((spec, specIndex) => {
      extractUnits(tokens, spec).forEach((unit, i) => {
        const index = specIndex * 1_000_000 + i;
        let where = `${label} · item ${i + 1}`;
        if (kind === "docx" && !label.startsWith("Chart")) where = `${label} · ${spec.unit ? "paragraph" : "field code"} ${i + 1}`;
        if (part === "xl/sharedStrings.xml") {
          const cells = users.get(i);
          where = cells?.length ? cells.join(", ") : "Shared text";
        } else if (sheet) where = `${sheet}!${unit.cellRef || "?"}`;
        check(part, label, index, unit.text, where);
      });
    });
    if (kind === "xlsx" && sheet) {
      valueCells(tokens).forEach((cell, i) => {
        // Numbers are scanned as text, so a card number or CNIC typed as a number is still found.
        if (cell.text.replace(/\D/g, "").length < 5 && !/[A-Za-z@]/.test(cell.text)) return;
        check(part, label, 2_000_000 + i, cell.text, `${sheet}!${cell.ref}`);
      });
    }
  }
  if (scanned >= MAX_UNITS) warnings.push(`This file has more than ${MAX_UNITS.toLocaleString()} text items. Only the first ones were scanned.`);

  // Content ShareSafe cannot read.
  const images = partsMatching(files, /\/media\/[^/]+\.(png|jpe?g|gif|bmp|tiff?|emf|wmf|webp)$/i).length;
  if (images) warnings.push(`This file contains ${images} embedded image${images === 1 ? "" : "s"}. Text inside pictures is not scanned here. Open the images yourself, or export to PDF and redact that.`);
  const embeddings = partsMatching(files, /\/embeddings\/[^/]+$/).length;
  if (embeddings) warnings.push(`This file contains ${embeddings} embedded object${embeddings === 1 ? "" : "s"} (other documents or spreadsheets) that are not scanned.`);
  if (kind === "xlsx") {
    const wb = readText(files, "xl/workbook.xml") ?? "";
    const hidden = (wb.match(/<sheet\b[^>]*\bstate="(?:hidden|veryHidden)"[^>]*>/g) ?? []).map((s) => attr(s, "name")).filter(Boolean);
    if (hidden.length) warnings.push(`Hidden sheet${hidden.length === 1 ? "" : "s"} (${hidden.join(", ")}) ${hidden.length === 1 ? "was" : "were"} scanned like the rest.`);
    if (partsMatching(files, /^xl\/externalLinks\//).length) warnings.push("This workbook links to other files (external links). Those links, and formulas, are not scanned or changed.");
    warnings.push("Formulas are not scanned. Their displayed results are. Sheet names are not changed.");
  } else {
    warnings.push("File names, bookmarks and the names of styles are not changed.");
  }
  hits.sort((a, b) => a.part.localeCompare(b.part) || a.unit - b.unit || a.start - b.start);
  return { kind, hits, unitsScanned: scanned, warnings };
}

// ---- applying ---------------------------------------------------------------------------------------------

export type RedactResult = {
  bytes: Uint8Array;
  /** Distinct strings that were removed, used to verify the output. */
  redactedStrings: string[];
  redactedCount: number;
  scrubbed: string[];
};

function blockOut(text: string, ranges: [number, number][]): string {
  const chars = [...text.split("")];
  for (const [s, e] of ranges) for (let i = s; i < e && i < chars.length; i++) chars[i] = BLOCK;
  return chars.join("");
}

function mergeRanges(ranges: [number, number][]): [number, number][] {
  const sorted = [...ranges].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const r of sorted) {
    const last = out[out.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else out.push([r[0], r[1]]);
  }
  return out;
}

/** `files` is not modified. `hits` are the ones to hide. */
export function redactOffice(source: Files, kind: OfficeKind, hits: OfficeHit[], options: { scrub?: ScrubOptions; customRules?: CustomRule[] } = {}): RedactResult {
  const scrub = options.scrub ?? DEFAULT_SCRUB;
  const files: Files = { ...source };
  const byPart = new Map<string, OfficeHit[]>();
  for (const hit of hits) byPart.set(hit.part, [...(byPart.get(hit.part) ?? []), hit]);

  for (const { part, specs } of planParts(files, kind, scrub)) {
    const partHits = byPart.get(part);
    if (!partHits) continue;
    const tokens = tokenize(readText(files, part) ?? "");

    specs.forEach((spec, specIndex) => {
      const units = extractUnits(tokens, spec);
      units.forEach((unit, i) => {
        const wanted = partHits.filter((h) => h.unit === specIndex * 1_000_000 + i);
        if (!wanted.length) return;
        const ranges = mergeRanges(wanted.map((h) => [h.start, h.end] as [number, number]));
        let offset = 0;
        for (const seg of unit.segs) {
          const segStart = offset;
          offset += seg.text.length;
          if (seg.token < 0) continue;
          const local = ranges
            .filter(([s, e]) => e > segStart && s < offset)
            .map(([s, e]) => [Math.max(s, segStart) - segStart, Math.min(e, offset) - segStart] as [number, number]);
          if (local.length) tokens[seg.token] = encodeXmlText(blockOut(seg.text, local));
        }
        for (const t of unit.phonetic) tokens[t] = ""; // phonetic readings of a redacted name would reveal it
      });
    });

    if (kind === "xlsx" && part.startsWith("xl/worksheets/")) {
      valueCells(tokens).forEach((cell, i) => {
        const wanted = partHits.filter((h) => h.unit === 2_000_000 + i);
        if (!wanted.length) return;
        tokens[cell.token] = encodeXmlText(blockOut(cell.text, mergeRanges(wanted.map((h) => [h.start, h.end] as [number, number]))));
        // The text is no longer a number, so mark the cell as a text result.
        const open = tokens[cell.cellToken];
        tokens[cell.cellToken] = /\st\s*=/.test(open)
          ? open.replace(/\st\s*=\s*("[^"]*"|'[^']*')/, ' t="str"')
          : open.replace(/^<c\b/, '<c t="str"');
      });
    }
    writeText(files, part, tokens.join(""));
  }

  const strings = [...new Set(hits.map((h) => h.text.trim()).filter((t) => t.length >= 4))];
  sweepLinksAndAlt(files, strings);
  const scrubbed = scrubPackage(files, kind, scrub);
  return { bytes: savePackage(files), redactedStrings: strings, redactedCount: hits.length, scrubbed };
}

/** Hyperlink targets and picture alt text can repeat a redacted value outside the visible text. */
function sweepLinksAndAlt(files: Files, strings: string[]) {
  if (!strings.length) return;
  const lower = strings.map((s) => s.toLowerCase());
  const contains = (value: string) => {
    const v = decodeXml(value).toLowerCase();
    let decoded = v;
    try { decoded = decodeURIComponent(v); } catch { /* keep v */ }
    return lower.some((s) => v.includes(s) || decoded.includes(s));
  };
  for (const path of Object.keys(files)) {
    if (path.endsWith(".rels")) {
      const xml = readText(files, path);
      if (!xml) continue;
      const next = xml.replace(/<Relationship\b[^>]*>/g, (rel) =>
        /TargetMode\s*=\s*["']External["']/.test(rel) && contains(attr(rel, "Target") ?? "")
          ? rel.replace(/\sTarget\s*=\s*("[^"]*"|'[^']*')/, ' Target="https://redacted.invalid/"')
          : rel);
      if (next !== xml) writeText(files, path, next);
    } else if (/^(word|xl|ppt)\/.*\.xml$/.test(path)) {
      const xml = readText(files, path);
      if (!xml || !/\s(?:descr|title)\s*=/.test(xml)) continue;
      const next = xml.replace(/(\s(?:descr|title)\s*=\s*)("([^"]*)"|'([^']*)')/g, (all, lead: string, _q: string, d?: string, s?: string) =>
        contains(d ?? s ?? "") ? `${lead}"${encodeXmlAttr("redacted")}"` : all);
      if (next !== xml) writeText(files, path, next);
    }
  }
}

// ---- verifying the exported file ---------------------------------------------------------------------------

export type OfficeVerify = {
  leaks: { part: string; text: string }[];
  checks: { label: string; ok: boolean; detail?: string }[];
};

/** Re-open the exported bytes and look for anything that should be gone. */
export function verifyOfficeOutput(bytes: Uint8Array, kind: OfficeKind, redacted: string[], kept: string[], scrub: ScrubOptions = DEFAULT_SCRUB): OfficeVerify {
  const files = unzipSync(bytes);
  const keptLower = new Set(kept.map((s) => s.trim().toLowerCase()));
  const needles = redacted.filter((s) => s.length >= 4 && !keptLower.has(s.trim().toLowerCase()));
  const leaks: OfficeVerify["leaks"] = [];
  for (const path of Object.keys(files)) {
    if (!/\.(xml|rels|vml)$/i.test(path)) continue;
    const raw = strFromU8(files[path]);
    const hay = raw.toLowerCase();
    const plain = decodeXml(raw).toLowerCase();
    for (const needle of needles) {
      const n = needle.toLowerCase();
      if (hay.includes(n) || plain.includes(n) || hay.includes(encodeXmlText(n))) leaks.push({ part: path, text: needle });
    }
  }
  const core = readText(files, "docProps/core.xml") ?? "";
  const app = readText(files, "docProps/app.xml") ?? "";
  const fieldsLeft = ["dc:creator", "cp:lastModifiedBy", "dc:title", "dc:subject", "cp:keywords", "dc:description"].filter((t) => new RegExp(`<${t}[ >]`).test(core) && !new RegExp(`<${t}\\s*/>|<${t}[^>]*></${t}>`).test(core));
  const checks: OfficeVerify["checks"] = [
    { label: "Document properties (author, last editor, title) are empty", ok: fieldsLeft.length === 0 && !/<(Company|Manager|Template|Application)[ >]/.test(app), detail: fieldsLeft.join(", ") || undefined },
    { label: "No preview thumbnail or custom properties are left", ok: !partsMatching(files, /^docProps\/(thumbnail\.[a-z]+|custom\.xml)$/i).length },
    { label: "Every part is valid XML text", ok: Object.keys(files).filter((p) => /\.(xml|rels)$/i.test(p)).every((p) => !/^\s*<[^>]*$/.test(strFromU8(files[p]))) },
  ];
  if (kind === "docx") {
    const doc = readText(files, "word/document.xml") ?? "";
    if (scrub.removeComments) checks.push({ label: "No comments are left", ok: !files["word/comments.xml"] && !/<w:commentReference\b/.test(doc) });
    if (scrub.acceptRevisions) checks.push({ label: "No tracked changes or deleted text are left", ok: !/<w:(?:del|ins|moveFrom|moveTo)[\s>]/.test(doc) && !/<w:delText[\s>]/.test(doc) });
  }
  if (kind === "xlsx" && scrub.removeComments) checks.push({ label: "No cell comments are left", ok: !partsMatching(files, /^xl\/(comments|threadedComments)/).length });
  checks.push({
    label: leaks.length ? "A redacted value still appears in the file" : "None of the redacted values appear anywhere in the file",
    ok: leaks.length === 0,
    detail: leaks.length ? [...new Set(leaks.map((l) => l.part))].slice(0, 6).join(", ") : undefined,
  });
  return { leaks, checks };
}

export { officeKindOf };

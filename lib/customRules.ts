import type { PatternRule } from "./rules";

// User-defined redaction rules. A rule is either a regular expression or a list of keywords / phrases.
// Rules are compiled into the same PatternRule shape the built-in detectors use.

export type CustomRule = {
  id: string;
  name: string;
  kind: "regex" | "keywords";
  /** Regex source, or keywords separated by commas / new lines. */
  pattern: string;
  caseSensitive: boolean;
  /** Keywords only: match whole words, so "ali" does not hit "Pakistani". */
  wholeWord: boolean;
  enabled: boolean;
};

export type CompileResult = { ok: true; regex: RegExp } | { ok: false; error: string };

export const MAX_PATTERN_LENGTH = 400;
export const MAX_RULES = 40;

const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Splits a keyword list on commas and new lines, trimming blanks and duplicates. */
export function parseKeywords(pattern: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of pattern.split(/[\n,]/)) {
    const word = raw.trim().replace(/\s+/g, " ");
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    out.push(word);
  }
  return out;
}

// A group that repeats something which itself repeats, e.g. (a+)+ or (.*)*, can take exponential time to fail.
// Refusing the obvious shapes keeps a typo from freezing the tab.
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*}](?:[^()\\]|\\.)*\)\s*(?:[+*]|\{\d+,\d*\})/;

export function compileCustomRule(rule: Pick<CustomRule, "kind" | "pattern" | "caseSensitive" | "wholeWord">): CompileResult {
  const pattern = rule.pattern.trim();
  if (!pattern) return { ok: false, error: "Enter something to look for." };
  if (pattern.length > MAX_PATTERN_LENGTH) return { ok: false, error: `Keep rules under ${MAX_PATTERN_LENGTH} characters.` };
  const flags = rule.caseSensitive ? "g" : "gi";

  let source: string;
  if (rule.kind === "keywords") {
    const words = parseKeywords(pattern);
    if (!words.length) return { ok: false, error: "Enter at least one keyword." };
    // Spaces in a phrase match any run of whitespace, because OCR and documents space words unevenly.
    const alternatives = words
      .sort((a, b) => b.length - a.length)
      .map((word) => escapeRegex(word).replace(/ /g, "\\s+"));
    source = `(?:${alternatives.join("|")})`;
    if (rule.wholeWord) source = `(?<![\\p{L}\\p{N}_])${source}(?![\\p{L}\\p{N}_])`;
  } else {
    if (NESTED_QUANTIFIER.test(pattern)) {
      return { ok: false, error: "This pattern repeats a repeating group, which can freeze the browser. Simplify it." };
    }
    source = pattern;
  }

  let regex: RegExp;
  try {
    regex = new RegExp(source, flags + (rule.kind === "keywords" && rule.wholeWord ? "u" : ""));
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message.replace(/^Invalid regular expression: /, "") : "That pattern is not valid." };
  }
  if (regex.test("")) return { ok: false, error: "This pattern matches empty text, so it would flag everything." };
  regex.lastIndex = 0;
  return { ok: true, regex };
}

/** Compile every enabled, valid rule. Invalid rules are skipped (the editor shows their error). */
export function toPatternRules(rules: CustomRule[]): PatternRule[] {
  const out: PatternRule[] = [];
  for (const rule of rules) {
    if (!rule.enabled) continue;
    const compiled = compileCustomRule(rule);
    if (!compiled.ok) continue;
    out.push({
      category: "Custom rule",
      regex: compiled.regex,
      confidence: "Pattern match",
      ruleName: rule.name.trim() || "Custom rule",
      validate: (value) => value.trim().length > 0,
    });
  }
  return out;
}

/** Quick check used by the editor's "try it" box: how many times does this rule match the sample? */
export function testCustomRule(rule: Pick<CustomRule, "kind" | "pattern" | "caseSensitive" | "wholeWord">, sample: string): { ok: true; matches: string[] } | { ok: false; error: string } {
  const compiled = compileCustomRule(rule);
  if (!compiled.ok) return compiled;
  const matches: string[] = [];
  compiled.regex.lastIndex = 0;
  for (const match of sample.slice(0, 5000).matchAll(compiled.regex)) {
    if (match[0].trim()) matches.push(match[0]);
    if (matches.length >= 50) break;
  }
  return { ok: true, matches };
}

export function newRuleId() {
  return `rule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

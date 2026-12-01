import type { Category, Detection } from "./types";

export type RuleContext = { text: string; start: number; end: number };

/** One regex-based detector. Rules run over the OCR (or document) text with words joined by single spaces. */
export type PatternRule = {
  category: Category;
  regex: RegExp;
  confidence: Detection["confidence"];
  /** Return false to reject a regex match (checksums, stop-lists, context checks). */
  validate?: (match: string, context: RuleContext) => boolean;
  /** Name shown for user-defined rules. */
  ruleName?: string;
};

/** Build a case-insensitive character-class version of a literal, so a label can be matched in any case
 *  while the rest of the pattern stays case-sensitive (JS has no inline flag groups in older browsers). */
export function ci(literal: string): string {
  return literal.replace(/[A-Za-z]/g, (c) => `[${c.toUpperCase()}${c.toLowerCase()}]`);
}

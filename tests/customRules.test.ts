import assert from "node:assert/strict";
import test from "node:test";
import { compileCustomRule, parseKeywords, testCustomRule, toPatternRules, type CustomRule } from "../lib/customRules";
import { detectInText, detectPatterns } from "../lib/detectPatterns";
import { ocrLines } from "./helpers";

const rule = (over: Partial<CustomRule>): CustomRule => ({
  id: "r1", name: "Test", kind: "keywords", pattern: "", caseSensitive: false, wholeWord: true, enabled: true, ...over,
});

test("keyword rules match phrases across uneven spacing and respect whole-word", () => {
  const rules = toPatternRules([rule({ name: "Project", pattern: "Project Falcon, acme corp" })]);
  const found = detectPatterns(ocrLines(["Notes on project falcon and ACME Corp today"]), { customRules: rules });
  const custom = found.filter((d) => d.category === "Custom rule");
  assert.deepEqual(custom.map((d) => d.text).sort(), ["ACME Corp", "project falcon"]);
  assert.ok(custom.every((d) => d.ruleName === "Project"));

  const whole = toPatternRules([rule({ pattern: "ali" })]);
  assert.equal(detectPatterns(ocrLines(["Pakistani galiant Ali"]), { customRules: whole }).filter((d) => d.category === "Custom rule").length, 1);
  const partial = toPatternRules([rule({ pattern: "ali", wholeWord: false })]);
  assert.ok(detectPatterns(ocrLines(["Pakistani galiant Ali"]), { customRules: partial }).filter((d) => d.category === "Custom rule").length >= 2);
});

test("regex rules work, case sensitivity is honoured, and disabled rules are skipped", () => {
  const emp = rule({ kind: "regex", pattern: "EMP-\\d{5}", name: "Employee ID" });
  const found = detectPatterns(ocrLines(["Staff EMP-12345 and emp-99999"]), { customRules: toPatternRules([emp]) }).filter((d) => d.category === "Custom rule");
  assert.deepEqual(found.map((d) => d.text), ["EMP-12345", "emp-99999"]);
  const strict = toPatternRules([{ ...emp, caseSensitive: true }]);
  assert.deepEqual(detectPatterns(ocrLines(["Staff EMP-12345 and emp-99999"]), { customRules: strict }).filter((d) => d.category === "Custom rule").map((d) => d.text), ["EMP-12345"]);
  assert.equal(toPatternRules([{ ...emp, enabled: false }]).length, 0);
});

test("a custom rule wins the label over a built-in match on the same text", () => {
  const found = detectPatterns(ocrLines(["Contact ali@example.com now"]), { customRules: toPatternRules([rule({ kind: "regex", pattern: "[a-z]+@example\\.com" })]) });
  assert.equal(found.filter((d) => d.text.includes("@")).length, 1);
  assert.equal(found.find((d) => d.text.includes("@"))?.category, "Custom rule");
});

test("unsafe or broken patterns are rejected with a message", () => {
  assert.equal(compileCustomRule(rule({ kind: "regex", pattern: "(" })).ok, false);
  assert.equal(compileCustomRule(rule({ kind: "regex", pattern: "(a+)+$" })).ok, false);
  assert.equal(compileCustomRule(rule({ kind: "regex", pattern: "(.*)*x" })).ok, false);
  assert.equal(compileCustomRule(rule({ kind: "regex", pattern: ".*" })).ok, false); // matches empty
  assert.equal(compileCustomRule(rule({ kind: "regex", pattern: "a?" })).ok, false);
  assert.equal(compileCustomRule(rule({ kind: "regex", pattern: "   " })).ok, false);
  assert.equal(compileCustomRule(rule({ kind: "keywords", pattern: " , \n " })).ok, false);
  assert.equal(compileCustomRule(rule({ kind: "regex", pattern: "x".repeat(500) })).ok, false);
  assert.equal(compileCustomRule(rule({ kind: "regex", pattern: "\\d{4}-\\d{4}" })).ok, true);
  // Keywords containing regex characters are treated literally.
  const lit = toPatternRules([rule({ pattern: "a.b (c)", wholeWord: false })]);
  assert.equal(detectPatterns(ocrLines(["x a.b (c) y aXb (c)"]), { customRules: lit }).filter((d) => d.category === "Custom rule").length, 1);
});

test("keyword parsing, tester and text mode", () => {
  assert.deepEqual(parseKeywords("one, two\nTwo ,  three  four "), ["one", "two", "three four"]);
  const res = testCustomRule(rule({ pattern: "secret" }), "A secret and another SECRET");
  assert.ok(res.ok && res.matches.length === 2);
  const spans = detectInText("The code name is Falcon here", { customRules: toPatternRules([rule({ pattern: "falcon" })]) });
  assert.equal(spans.length, 1);
  assert.equal(spans[0].category, "Custom rule");
});

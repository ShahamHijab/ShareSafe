import assert from "node:assert/strict";
import test, { before } from "node:test";
import { JSDOM } from "jsdom";

// A minimal DOM so React components can render in Node.
const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", { url: "http://localhost/" });
Object.assign(globalThis, { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true });
Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });

let createRoot: typeof import("react-dom/client").createRoot;
let act: typeof import("react").act;
let CustomRulesPanel: typeof import("../components/CustomRulesPanel").CustomRulesPanel;
let VerifyPanel: typeof import("../components/VerifyPanel").VerifyPanel;
let viewFromReport: typeof import("../components/VerifyPanel").viewFromReport;
let store: typeof import("../lib/customRulesStore");

before(async () => {
  ({ createRoot } = await import("react-dom/client"));
  ({ act } = await import("react"));
  ({ CustomRulesPanel } = await import("../components/CustomRulesPanel"));
  ({ VerifyPanel, viewFromReport } = await import("../components/VerifyPanel"));
  store = await import("../lib/customRulesStore");
});

function mount(element: React.ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => root.render(element));
  return { host, unmount: () => act(() => root.unmount()) };
}
function type(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof dom.window.HTMLTextAreaElement ? dom.window.HTMLTextAreaElement.prototype : el instanceof dom.window.HTMLSelectElement ? dom.window.HTMLSelectElement.prototype : dom.window.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
  act(() => { el.dispatchEvent(new dom.window.Event(el instanceof dom.window.HTMLSelectElement ? "change" : "input", { bubbles: true })); });
}
const click = (el: Element) => act(() => { el.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true })); });
const byText = (host: HTMLElement, tag: string, text: string) => [...host.querySelectorAll(tag)].find((e) => e.textContent?.includes(text)) as HTMLElement;

test("custom rules panel: add a keyword rule, see it listed and active, delete it", () => {
  store.setCustomRules([]);
  const { host, unmount } = mount(<CustomRulesPanel />);
  assert.match(host.textContent ?? "", /0 active/);
  const add = byText(host, "button", "Add rule") as HTMLButtonElement;
  assert.equal(add.disabled, true, "cannot add an empty rule");
  type(host.querySelector("input[placeholder*='Project codes']") as HTMLInputElement, "Codenames");
  type(host.querySelector("textarea") as HTMLTextAreaElement, "Project Falcon, Acme");
  assert.equal(add.disabled, false);
  click(add);
  assert.equal(store.getCustomRules().length, 1);
  assert.equal(store.getCustomRules()[0].name, "Codenames");
  assert.match(host.textContent ?? "", /1 active/);
  assert.ok(host.querySelector("code")?.textContent?.includes("Project Falcon"));
  click(byText(host, "button", "Delete"));
  assert.equal(store.getCustomRules().length, 0);
  unmount();
});

test("custom rules panel: invalid and unsafe patterns show an error and cannot be added", () => {
  store.setCustomRules([]);
  const { host, unmount } = mount(<CustomRulesPanel />);
  type(host.querySelector("select") as HTMLSelectElement, "regex");
  const area = host.querySelector("textarea") as HTMLTextAreaElement;
  const add = byText(host, "button", "Add rule") as HTMLButtonElement;
  type(area, "(");
  assert.equal(add.disabled, true);
  assert.ok(host.querySelector("[role=alert]"));
  type(area, "(a+)+$");
  assert.match(host.querySelector("[role=alert]")?.textContent ?? "", /freeze/i);
  type(area, "EMP-\\d{5}");
  assert.equal(host.querySelector("[role=alert]"), null);
  assert.equal(add.disabled, false);
  // The try-it box reports matches.
  type(host.querySelector("input[placeholder*='sample']") as HTMLInputElement, "ids EMP-12345 and EMP-99999");
  assert.match(host.querySelector("[role=status]")?.textContent ?? "", /Matches 2/);
  unmount();
});

test("rules are in memory only unless 'remember' is ticked, and opting out clears storage", () => {
  localStorage.clear();
  store.setCustomRules([{ id: "a", name: "A", kind: "keywords", pattern: "secret", caseSensitive: false, wholeWord: true, enabled: true }]);
  assert.equal(localStorage.getItem("ss-custom-rules"), null, "nothing is stored by default");
  store.setRememberRules(true);
  assert.ok(JSON.parse(localStorage.getItem("ss-custom-rules")!).rules[0].pattern === "secret");
  store.setRememberRules(false);
  assert.equal(localStorage.getItem("ss-custom-rules"), null);
  store.setCustomRules([]);
});

test("verify panel: passed state, leaks list and kept list render with accessible text", () => {
  const clean = viewFromReport({ blackout: { boxes: 3, ok: 3, failures: [] }, findings: [{ category: "URL", text: "example.com", rect: { x: 0, y: 0, width: 1, height: 1 }, kind: "kept" }], rescanned: true, extraChecks: [{ label: "No selectable text is left in the PDF", ok: true }] });
  let m = mount(<VerifyPanel running={false} view={clean} />);
  assert.match(m.host.textContent ?? "", /Passed/);
  assert.match(m.host.textContent ?? "", /All 3 hidden boxes are solid black/);
  assert.match(m.host.textContent ?? "", /1 item left visible on purpose/);
  m.unmount();

  const bad = viewFromReport({ blackout: { boxes: 2, ok: 1, failures: [{ rect: { x: 0, y: 0, width: 1, height: 1 }, badPixels: 4, totalPixels: 10 }] }, findings: [{ category: "Email", text: "a@b.co", rect: { x: 0, y: 0, width: 1, height: 1 }, kind: "leak", reason: "A hidden box covers only part of this." }], rescanned: true, extraChecks: [] });
  m = mount(<VerifyPanel running={false} view={bad} onRerun={() => undefined} />);
  assert.match(m.host.textContent ?? "", /Needs a look/);
  assert.match(m.host.textContent ?? "", /1 of 2 hidden boxes are not fully black/);
  assert.match(m.host.textContent ?? "", /a@b\.co/);
  assert.ok(byText(m.host, "button", "Verify again"));
  m.unmount();

  m = mount(<VerifyPanel running={false} />);
  assert.equal(m.host.textContent, "", "renders nothing when idle");
  m.unmount();
});

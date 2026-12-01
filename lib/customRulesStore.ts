"use client";

import { useSyncExternalStore } from "react";
import { MAX_RULES, type CustomRule } from "./customRules";

// One shared store so rules follow the user between the Image, PDF & Office, Batch and Metadata pages
// (client-side navigation keeps this module alive). Rules live in memory only, unless the person ticks
// "Remember on this device", in which case they are also written to localStorage. Nothing is ever sent anywhere.

const STORAGE_KEY = "ss-custom-rules";

export type RulesState = { rules: CustomRule[]; remember: boolean };

let state: RulesState = { rules: [], remember: false };
let hydrated = false;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

function persist() {
  try {
    if (state.remember) localStorage.setItem(STORAGE_KEY, JSON.stringify({ rules: state.rules }));
    else localStorage.removeItem(STORAGE_KEY);
  } catch { /* storage unavailable */ }
}

function sanitize(input: unknown): CustomRule[] {
  if (!Array.isArray(input)) return [];
  const out: CustomRule[] = [];
  for (const item of input.slice(0, MAX_RULES)) {
    if (!item || typeof item !== "object") continue;
    const r = item as Partial<CustomRule>;
    if (typeof r.pattern !== "string" || (r.kind !== "regex" && r.kind !== "keywords")) continue;
    out.push({
      id: typeof r.id === "string" ? r.id : `rule-${out.length}`,
      name: typeof r.name === "string" ? r.name.slice(0, 60) : "Custom rule",
      kind: r.kind,
      pattern: r.pattern,
      caseSensitive: !!r.caseSensitive,
      wholeWord: r.wholeWord !== false,
      enabled: r.enabled !== false,
    });
  }
  return out;
}

function hydrate() {
  if (hydrated || typeof window === "undefined") return;
  hydrated = true;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { rules?: unknown };
      state = { rules: sanitize(parsed.rules), remember: true };
    }
  } catch { /* ignore corrupt storage */ }
}

const subscribe = (listener: () => void) => {
  hydrate();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};
const getSnapshot = () => { hydrate(); return state; };
const serverSnapshot: RulesState = { rules: [], remember: false };

export function useCustomRules(): RulesState {
  return useSyncExternalStore(subscribe, getSnapshot, () => serverSnapshot);
}

export function getCustomRules(): CustomRule[] {
  hydrate();
  return state.rules;
}

export function setCustomRules(rules: CustomRule[]) {
  state = { ...state, rules: rules.slice(0, MAX_RULES) };
  persist();
  emit();
}

export function setRememberRules(remember: boolean) {
  state = { ...state, remember };
  persist();
  emit();
}

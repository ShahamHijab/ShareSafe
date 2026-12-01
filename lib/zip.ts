import { strToU8, zipSync, type Zippable } from "fflate";

export type ZipEntry = { name: string; data: Uint8Array };

/** Make file names unique inside a zip ("a.png", "a-2.png", ...), and safe (no folders, no odd characters). */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw) => {
    const safe = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").replace(/^\.+/, "").slice(0, 120) || "file";
    const dot = safe.lastIndexOf(".");
    const base = dot > 0 ? safe.slice(0, dot) : safe;
    const ext = dot > 0 ? safe.slice(dot) : "";
    let name = safe, n = 1;
    while (used.has(name.toLowerCase())) name = `${base}-${++n}${ext}`;
    used.add(name.toLowerCase());
    return name;
  });
}

/** Build a zip. Already-compressed formats are stored; timestamps are fixed so the export time is not recorded. */
export function buildZip(entries: ZipEntry[]): Uint8Array {
  const names = uniqueNames(entries.map((e) => e.name));
  const fixed = new Date(1980, 0, 1, 0, 0, 0);
  const out: Zippable = {};
  entries.forEach((entry, i) => {
    out[names[i]] = [entry.data, { level: /\.(png|jpe?g|pdf|docx|xlsx|pptx|zip)$/i.test(names[i]) ? 0 : 6, mtime: fixed }];
  });
  return zipSync(out);
}

export const textEntry = (name: string, text: string): ZipEntry => ({ name, data: strToU8(text) });

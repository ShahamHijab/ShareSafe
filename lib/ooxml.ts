import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from "fflate";

// Shared helpers for Office Open XML packages (.docx, .xlsx, .pptx are zip files of XML parts).

export type OfficeKind = "docx" | "xlsx" | "pptx";
export type Files = Record<string, Uint8Array>;

export const MAX_OFFICE_BYTES = 25 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 250 * 1024 * 1024;
const MAX_ENTRIES = 5000;

export function officeKindOf(name: string): OfficeKind | null {
  const ext = name.toLowerCase().split(".").pop();
  return ext === "docx" || ext === "xlsx" || ext === "pptx" ? ext : null;
}

export const OFFICE_LABEL: Record<OfficeKind, string> = { docx: "Word document", xlsx: "Excel workbook", pptx: "PowerPoint presentation" };

/** Unzip with limits so a crafted file (zip bomb) cannot exhaust the tab's memory. */
export function openPackage(bytes: Uint8Array, kind: OfficeKind): Files {
  let total = 0;
  let count = 0;
  let files: Files;
  try {
    files = unzipSync(bytes, {
      filter: (file) => {
        count++;
        total += file.originalSize;
        if (count > MAX_ENTRIES || total > MAX_UNPACKED_BYTES) throw new Error("This file expands to an unreasonable size and was not opened.");
        return true;
      },
    });
  } catch (error) {
    if (error instanceof Error && /unreasonable/.test(error.message)) throw error;
    throw new Error("This is not a valid Office file. It may be damaged, password-protected, or in the old .doc/.xls format.");
  }
  if (!files["[Content_Types].xml"]) throw new Error("This is not a valid Office file ([Content_Types].xml is missing).");
  const marker = kind === "docx" ? "word/document.xml" : kind === "xlsx" ? "xl/workbook.xml" : "ppt/presentation.xml";
  if (!files[marker]) throw new Error(`This does not look like a .${kind} file (${marker} is missing). Password-protected files cannot be read.`);
  return files;
}

export function readText(files: Files, path: string): string | undefined {
  const data = files[path];
  return data ? strFromU8(data) : undefined;
}

export function writeText(files: Files, path: string, text: string) {
  files[path] = strToU8(text);
}

const NO_COMPRESS = /\.(png|jpe?g|gif|webp|mp3|mp4|mov|zip|docx|xlsx|pptx|pdf|woff2?)$/i;

/** Zip the parts. [Content_Types].xml goes first, and every entry gets a fixed 1980 timestamp so the
 *  export time is not recorded inside the zip either. */
export function savePackage(files: Files): Uint8Array {
  const fixed = new Date(1980, 0, 1, 0, 0, 0);
  const out: Zippable = {};
  const order = Object.keys(files).sort((a, b) => rank(a) - rank(b));
  for (const path of order) out[path] = [files[path], { level: NO_COMPRESS.test(path) ? 0 : 6, mtime: fixed }];
  return zipSync(out);
}
const rank = (path: string) => (path === "[Content_Types].xml" ? 0 : path === "_rels/.rels" ? 1 : 2);

// ---- XML text helpers -------------------------------------------------------------------------------------

export function decodeXml(text: string): string {
  return text
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h: string) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d: string) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
}

export function encodeXmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function encodeXmlAttr(text: string): string {
  return encodeXmlText(text).replace(/"/g, "&quot;");
}

/** Split XML into tag tokens and text tokens. Joining the tokens gives back the original string exactly. */
export function tokenize(xml: string): string[] {
  return xml.match(/<[^>]*>|[^<]+/g) ?? [];
}

export function attr(tag: string, name: string): string | undefined {
  const m = new RegExp(`\\s${name.replace(/[:.]/g, "\\$&")}\\s*=\\s*("([^"]*)"|'([^']*)')`).exec(tag);
  return m ? decodeXml(m[2] ?? m[3] ?? "") : undefined;
}

// ---- parts, relationships, content types ------------------------------------------------------------------

/** Resolve a relationship target against the part that owns the .rels file. Returns a path without a leading slash. */
export function resolveTarget(relsPath: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  // "word/_rels/document.xml.rels" belongs to "word/document.xml": relative targets resolve against "word/".
  const sourceDir = relsPath.replace(/(^|\/)_rels\/[^/]*$/, "$1");
  const parts = (sourceDir + target).split("/");
  const out: string[] = [];
  for (const part of parts) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return out.join("/");
}

function ownerOfRels(relsPath: string): string | null {
  const m = /^(.*?)_rels\/(.*)\.rels$/.exec(relsPath);
  if (!m) return null;
  return m[2] ? m[1] + m[2] : null; // "_rels/.rels" has no owner part
}

/** Delete parts and clean up everything that pointed at them: relationship entries, their own .rels file, and content-type overrides. */
export function removeParts(files: Files, paths: Iterable<string>) {
  const gone = new Set<string>();
  for (const path of paths) if (files[path]) gone.add(path);
  if (!gone.size) return;
  for (const path of gone) {
    delete files[path];
    delete files[path.replace(/([^/]*)$/, "_rels/$1.rels")];
  }
  for (const path of Object.keys(files)) {
    if (!path.endsWith(".rels")) continue;
    const owner = ownerOfRels(path);
    if (owner && gone.has(owner)) { delete files[path]; continue; }
    const xml = readText(files, path);
    if (xml === undefined) continue;
    const cleaned = xml.replace(/<Relationship\b[^>]*\/>|<Relationship\b[^>]*>\s*<\/Relationship>/g, (rel) => {
      if (/TargetMode\s*=\s*["']External["']/.test(rel)) return rel;
      const target = attr(rel, "Target");
      return target !== undefined && gone.has(resolveTarget(path, target)) ? "" : rel;
    });
    if (cleaned !== xml) writeText(files, path, cleaned);
  }
  const ct = readText(files, "[Content_Types].xml");
  if (ct !== undefined) {
    const cleaned = ct.replace(/<Override\b[^>]*\/>/g, (o) => {
      const part = attr(o, "PartName");
      return part && gone.has(part.replace(/^\//, "")) ? "" : o;
    });
    if (cleaned !== ct) writeText(files, "[Content_Types].xml", cleaned);
  }
}

/** Relationship ids (r:id values) that no longer exist in the owner's .rels file. */
export function relationshipIds(files: Files, ownerPath: string): Set<string> {
  const relsPath = ownerPath.replace(/([^/]*)$/, "_rels/$1.rels");
  const xml = readText(files, relsPath) ?? "";
  const ids = new Set<string>();
  for (const rel of xml.match(/<Relationship\b[^>]*>/g) ?? []) {
    const id = attr(rel, "Id");
    if (id) ids.add(id);
  }
  return ids;
}

/** Names of worksheets/slides etc. are not secrets, but part lists help the viewer: list parts matching a pattern. */
export function partsMatching(files: Files, pattern: RegExp): string[] {
  return Object.keys(files).filter((path) => pattern.test(path)).sort();
}

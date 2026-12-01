import { unzlibSync } from "fflate";
import { decodePDFRawStream, PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFRawStream, PDFRef, PDFString } from "pdf-lib";
import { attr, decodeXml, officeKindOf, openPackage, partsMatching, readText, type Files, type OfficeKind } from "./ooxml";

// "What is hidden in this file?" Reads the metadata a file carries so people can see it before removing it.
// Everything here only reads bytes already in the browser.

export type Risk = "high" | "medium" | "low";
export type MetaItem = { group: string; label: string; value: string; risk: Risk };
export type MetaReport = {
  format: "JPEG" | "PNG" | "PDF" | "Word" | "Excel" | "PowerPoint" | "Unknown";
  items: MetaItem[];
  notes: string[];
};

const txt = (b: Uint8Array) => new TextDecoder("utf-8", { fatal: false }).decode(b);
const latin = (b: Uint8Array) => Array.from(b, (c) => String.fromCharCode(c)).join("");
const clean = (s: string) => s.replace(/\0+$/g, "").replace(/\s+/g, " ").trim();

// ---- EXIF / TIFF ------------------------------------------------------------------------------------------

const TYPE_SIZE: Record<number, number> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8 };

type Entry = { tag: number; type: number; count: number; valueOffset: number; size: number };

function parseTiff(bytes: Uint8Array, base: number, push: (item: MetaItem) => void) {
  if (base + 8 > bytes.length) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const le = bytes[base] === 0x49;
  if (!(le || bytes[base] === 0x4d) || view.getUint16(base + 2, le) !== 42) return;
  const u16 = (o: number) => view.getUint16(o, le);
  const u32 = (o: number) => view.getUint32(o, le);

  const readEntries = (ifd: number): Entry[] => {
    const at = base + ifd;
    if (ifd <= 0 || at + 2 > bytes.length) return [];
    const n = Math.min(u16(at), 400);
    const out: Entry[] = [];
    for (let i = 0; i < n; i++) {
      const e = at + 2 + i * 12;
      if (e + 12 > bytes.length) break;
      const type = u16(e + 2), count = u32(e + 4);
      const size = (TYPE_SIZE[type] ?? 1) * count;
      out.push({ tag: u16(e), type, count, size, valueOffset: size <= 4 ? e + 8 : base + u32(e + 8) });
    }
    return out;
  };
  const raw = (e: Entry) => (e.valueOffset >= 0 && e.valueOffset + e.size <= bytes.length ? bytes.subarray(e.valueOffset, e.valueOffset + e.size) : new Uint8Array());
  const ascii = (e: Entry) => clean(txt(raw(e)));
  const nums = (e: Entry): number[] => {
    const out: number[] = [];
    const o = e.valueOffset;
    for (let i = 0; i < Math.min(e.count, 8); i++) {
      if (e.type === 5 || e.type === 10) {
        const p = o + i * 8;
        if (p + 8 > bytes.length) break;
        const d = e.type === 5 ? u32(p + 4) : view.getInt32(p + 4, le);
        out.push(d ? (e.type === 5 ? u32(p) : view.getInt32(p, le)) / d : 0);
      } else if (e.type === 3) out.push(u16(o + i * 2));
      else if (e.type === 4) out.push(u32(o + i * 4));
      else if (e.type === 1 || e.type === 7) out.push(bytes[o + i]);
    }
    return out;
  };
  const ucs2 = (e: Entry) => clean(new TextDecoder("utf-16le").decode(raw(e)));

  const ifd0 = readEntries(u32(base + 4));
  const labels: Record<number, [string, string, Risk]> = {
    0x010f: ["Camera", "Make", "medium"], 0x0110: ["Camera", "Model", "medium"], 0x0131: ["Software", "Software", "low"],
    0x0132: ["Dates", "Modified", "low"], 0x013b: ["Author", "Artist", "high"], 0x8298: ["Author", "Copyright", "medium"],
    0x010e: ["Description", "Image description", "medium"],
  };
  for (const e of ifd0) {
    const l = labels[e.tag];
    if (l && e.type === 2 && ascii(e)) push({ group: l[0], label: l[1], value: ascii(e), risk: l[2] });
    if ([0x9c9b, 0x9c9c, 0x9c9d, 0x9c9e, 0x9c9f].includes(e.tag) && ucs2(e)) {
      push({ group: "Author", label: { 0x9c9b: "Windows title", 0x9c9c: "Windows comment", 0x9c9d: "Windows author", 0x9c9e: "Windows keywords", 0x9c9f: "Windows subject" }[e.tag] as string, value: ucs2(e), risk: "high" });
    }
  }

  const exifPtr = ifd0.find((e) => e.tag === 0x8769);
  if (exifPtr) {
    const exif = readEntries(u32(exifPtr.valueOffset));
    const ex: Record<number, [string, string, Risk]> = {
      0x9003: ["Dates", "Taken", "medium"], 0x9004: ["Dates", "Digitised", "low"], 0xa431: ["Camera", "Body serial number", "high"],
      0xa430: ["Author", "Camera owner", "high"], 0xa434: ["Camera", "Lens", "low"], 0xa435: ["Camera", "Lens serial number", "high"],
      0xa420: ["Identifiers", "Unique image ID", "medium"], 0x9286: ["Description", "User comment", "medium"], 0xa433: ["Camera", "Lens make", "low"],
    };
    for (const e of exif) {
      const l = ex[e.tag];
      if (!l) continue;
      const value = e.tag === 0x9286 ? clean(latin(raw(e)).replace(/^(ASCII|UNICODE|JIS)\0*/, "")) : ascii(e);
      if (value) push({ group: l[0], label: l[1], value, risk: l[2] });
    }
    if (exif.some((e) => e.tag === 0x927c)) push({ group: "Camera", label: "Maker note", value: "Present (vendor-specific data that can include serial numbers and settings)", risk: "medium" });
  }

  const gpsPtr = ifd0.find((e) => e.tag === 0x8825);
  if (gpsPtr) {
    const gps = readEntries(u32(gpsPtr.valueOffset));
    const get = (t: number) => gps.find((e) => e.tag === t);
    const deg = (e?: Entry) => { const n = e ? nums(e) : []; return n.length >= 3 ? n[0] + n[1] / 60 + n[2] / 3600 : null; };
    const lat = deg(get(2)), lon = deg(get(4));
    if (lat !== null && lon !== null) {
      const latV = (get(1) && ascii(get(1)!) === "S" ? -lat : lat).toFixed(6);
      const lonV = (get(3) && ascii(get(3)!) === "W" ? -lon : lon).toFixed(6);
      push({ group: "Location", label: "GPS position", value: `${latV}, ${lonV}`, risk: "high" });
    }
    const alt = get(6) ? nums(get(6)!)[0] : undefined;
    if (alt !== undefined) push({ group: "Location", label: "Altitude", value: `${alt.toFixed(1)} m`, risk: "medium" });
    const stamp = get(29) ? ascii(get(29)!) : "";
    if (stamp) push({ group: "Location", label: "GPS date", value: stamp, risk: "medium" });
    if (get(0x11)) push({ group: "Location", label: "Direction the camera faced", value: `${(nums(get(0x11)!)[0] ?? 0).toFixed(0)}°`, risk: "medium" });
  }

  // IFD1 holds an embedded thumbnail: a second, smaller copy of the picture that survives cropping and blurring.
  const next = u32(base + 4);
  const ifd0Count = readEntries(next).length;
  const ifd1Offset = ifd0Count ? (() => { const at = base + next + 2 + ifd0Count * 12; return at + 4 <= bytes.length ? u32(at) : 0; })() : 0;
  if (ifd1Offset && readEntries(ifd1Offset).some((e) => e.tag === 0x0201)) {
    push({ group: "Thumbnail", label: "Embedded preview image", value: "A smaller copy of the original photo is stored inside the file", risk: "high" });
  }
}

// ---- XMP --------------------------------------------------------------------------------------------------

const XMP_FIELDS: [RegExp, string, string, Risk][] = [
  [/<dc:creator>[\s\S]*?<\/dc:creator>/, "Author", "Creator", "high"],
  [/<xmp:CreatorTool>([^<]*)<\/xmp:CreatorTool>|xmp:CreatorTool="([^"]*)"/, "Software", "Creator tool", "low"],
  [/<xmp:CreateDate>([^<]*)<\/xmp:CreateDate>|xmp:CreateDate="([^"]*)"/, "Dates", "Created", "low"],
  [/<xmp:ModifyDate>([^<]*)<\/xmp:ModifyDate>|xmp:ModifyDate="([^"]*)"/, "Dates", "Modified", "low"],
  [/<dc:title>[\s\S]*?<\/dc:title>/, "Description", "Title", "medium"],
  [/<dc:description>[\s\S]*?<\/dc:description>/, "Description", "Description", "medium"],
  [/<dc:rights>[\s\S]*?<\/dc:rights>/, "Author", "Rights", "medium"],
  [/<dc:subject>[\s\S]*?<\/dc:subject>/, "Description", "Keywords", "medium"],
  [/<photoshop:(?:City)>([^<]*)<|photoshop:City="([^"]*)"/, "Location", "City", "high"],
  [/<photoshop:(?:State)>([^<]*)<|photoshop:State="([^"]*)"/, "Location", "State", "high"],
  [/<photoshop:(?:Country)>([^<]*)<|photoshop:Country="([^"]*)"/, "Location", "Country", "medium"],
  [/<exif:GPSLatitude>([^<]*)<|exif:GPSLatitude="([^"]*)"/, "Location", "XMP latitude", "high"],
  [/<exif:GPSLongitude>([^<]*)<|exif:GPSLongitude="([^"]*)"/, "Location", "XMP longitude", "high"],
  [/<xmpMM:DocumentID>([^<]*)<|xmpMM:DocumentID="([^"]*)"/, "Identifiers", "Document ID", "medium"],
  [/<xmpMM:InstanceID>([^<]*)<|xmpMM:InstanceID="([^"]*)"/, "Identifiers", "Instance ID", "low"],
  [/<xmpMM:History>[\s\S]*?<\/xmpMM:History>/, "History", "Edit history", "medium"],
  [/<mwg-rs:Name>([^<]*)<|mwg-rs:Name="([^"]*)"/, "People", "Tagged person", "high"],
];

export function readXmp(xmp: string, push: (item: MetaItem) => void) {
  let any = false;
  for (const [re, group, label, risk] of XMP_FIELDS) {
    const m = re.exec(xmp);
    if (!m) continue;
    const listItems = [...m[0].matchAll(/<rdf:li[^>]*>([^<]*)<\/rdf:li>/g)].map((x) => decodeXml(x[1]).trim()).filter(Boolean);
    const value = (m[0].startsWith("<dc:") || m[0].startsWith("<xmpMM:History") ? (listItems.length ? listItems.join("; ") : m[0].startsWith("<xmpMM:History") ? "Present" : "") : clean(decodeXml(m[1] ?? m[2] ?? "")));
    if (value) { push({ group, label, value, risk }); any = true; }
  }
  if (!any) push({ group: "XMP", label: "XMP metadata block", value: `Present (${xmp.length.toLocaleString()} characters)`, risk: "low" });
}

// ---- JPEG -------------------------------------------------------------------------------------------------

function readJpeg(bytes: Uint8Array, report: MetaReport) {
  const push = (item: MetaItem) => report.items.push(item);
  let i = 2;
  let sawExif = false;
  while (i + 4 < bytes.length) {
    if (bytes[i] !== 0xff) { i++; continue; }
    const marker = bytes[i + 1];
    if (marker === 0xda || marker === 0xd9) break; // image data begins
    if (marker === 0xff || (marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) { i += marker === 0xff ? 1 : 2; continue; }
    const length = (bytes[i + 2] << 8) | bytes[i + 3];
    const body = bytes.subarray(i + 4, i + 2 + length);
    if (marker === 0xe1 && latin(body.subarray(0, 6)) === "Exif\0\0") { sawExif = true; parseTiff(body, 6, push); }
    else if (marker === 0xe1 && latin(body.subarray(0, 28)).startsWith("http://ns.adobe.com/xap/1.0/")) readXmp(txt(body.subarray(29)), push);
    else if (marker === 0xed && latin(body.subarray(0, 13)) === "Photoshop 3.0") push({ group: "IPTC", label: "Photoshop / IPTC block", value: "Present (can hold caption, byline, credit and location)", risk: "medium" });
    else if (marker === 0xfe && clean(txt(body))) push({ group: "Description", label: "JPEG comment", value: clean(txt(body)).slice(0, 300), risk: "medium" });
    else if (marker === 0xe2 && latin(body.subarray(0, 11)) === "ICC_PROFILE") push({ group: "Colour", label: "Embedded colour profile", value: "Present", risk: "low" });
    i += 2 + length;
  }
  if (!sawExif) report.notes.push("No EXIF block found.");
}

// ---- PNG --------------------------------------------------------------------------------------------------

function readPng(bytes: Uint8Array, report: MetaReport) {
  const push = (item: MetaItem) => report.items.push(item);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let i = 8;
  const textRisk = (key: string): Risk => (/^(author|artist|copyright|creator|email|owner|person)/i.test(key) ? "high" : /^(software|creation time|time)/i.test(key) ? "low" : "medium");
  while (i + 12 <= bytes.length) {
    const length = view.getUint32(i);
    const type = latin(bytes.subarray(i + 4, i + 8));
    const data = bytes.subarray(i + 8, i + 8 + length);
    if (type === "tEXt") {
      const z = data.indexOf(0);
      if (z > 0) push({ group: "Text", label: latin(data.subarray(0, z)), value: clean(latin(data.subarray(z + 1))).slice(0, 400), risk: textRisk(latin(data.subarray(0, z))) });
    } else if (type === "zTXt") {
      const z = data.indexOf(0);
      try { if (z > 0) push({ group: "Text", label: latin(data.subarray(0, z)), value: clean(txt(unzlibSync(data.subarray(z + 2)))).slice(0, 400), risk: textRisk(latin(data.subarray(0, z))) }); } catch { /* skip */ }
    } else if (type === "iTXt") {
      const z = data.indexOf(0);
      if (z > 0) {
        const key = latin(data.subarray(0, z));
        const compressed = data[z + 1] === 1;
        let p = z + 3;
        for (let n = 0; n < 2 && p < data.length; n++) { p = data.indexOf(0, p) + 1; if (p <= 0) { p = data.length; break; } }
        try {
          const body = compressed ? unzlibSync(data.subarray(p)) : data.subarray(p);
          if (key === "XML:com.adobe.xmp") readXmp(txt(body), push);
          else push({ group: "Text", label: key, value: clean(txt(body)).slice(0, 400), risk: textRisk(key) });
        } catch { /* skip */ }
      }
    } else if (type === "eXIf") parseTiff(data, 0, push);
    else if (type === "tIME" && data.length === 7) push({ group: "Dates", label: "Last modified", value: `${(data[0] << 8) | data[1]}-${String(data[2]).padStart(2, "0")}-${String(data[3]).padStart(2, "0")} ${String(data[4]).padStart(2, "0")}:${String(data[5]).padStart(2, "0")}`, risk: "low" });
    else if (type === "iCCP") push({ group: "Colour", label: "Embedded colour profile", value: latin(data.subarray(0, Math.max(0, data.indexOf(0)))) || "Present", risk: "low" });
    if (type === "IEND") break;
    i += 12 + length;
  }
}

// ---- PDF --------------------------------------------------------------------------------------------------

async function readPdf(bytes: Uint8Array, report: MetaReport) {
  const push = (item: MetaItem) => report.items.push(item);
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, throwOnInvalidObject: false });
  const fields: [string, string | undefined, Risk][] = [
    ["Author", doc.getAuthor(), "high"], ["Title", doc.getTitle(), "medium"], ["Subject", doc.getSubject(), "medium"],
    ["Keywords", doc.getKeywords(), "medium"], ["Created with", doc.getCreator(), "low"], ["PDF producer", doc.getProducer(), "low"],
  ];
  for (const [label, value, risk] of fields) if (value?.trim()) push({ group: "Document properties", label, value: value.trim(), risk });
  const created = doc.getCreationDate(), modified = doc.getModificationDate();
  if (created) push({ group: "Dates", label: "Created", value: created.toISOString().replace("T", " ").slice(0, 19), risk: "low" });
  if (modified) push({ group: "Dates", label: "Modified", value: modified.toISOString().replace("T", " ").slice(0, 19), risk: "low" });
  if (doc.context.trailerInfo.ID) push({ group: "Identifiers", label: "Document ID", value: "Present (links copies of this file together)", risk: "low" });

  const catalog = doc.catalog;
  const metaRef = catalog.get(PDFName.of("Metadata"));
  const stream = metaRef instanceof PDFRef ? doc.context.lookup(metaRef) : metaRef;
  if (stream instanceof PDFRawStream) {
    try { readXmp(txt(decodePDFRawStream(stream).decode()), push); } catch { push({ group: "XMP", label: "XMP metadata block", value: "Present", risk: "low" }); }
  }
  if (catalog.has(PDFName.of("AcroForm"))) push({ group: "Contents", label: "Form fields", value: "Present (may hold typed answers)", risk: "medium" });
  const names = catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  if (names?.has(PDFName.of("EmbeddedFiles"))) push({ group: "Contents", label: "Attached files", value: "Present", risk: "high" });
  if (names?.has(PDFName.of("JavaScript")) || catalog.has(PDFName.of("OpenAction"))) push({ group: "Contents", label: "Scripts / open action", value: "Present", risk: "medium" });

  let annots = 0;
  const authors = new Set<string>();
  for (const page of doc.getPages().slice(0, 200)) {
    const list = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (!list) continue;
    for (let n = 0; n < list.size(); n++) {
      const annot = list.lookupMaybe(n, PDFDict);
      if (!annot) continue;
      annots++;
      const t = annot.lookupMaybe(PDFName.of("T"), PDFString, PDFHexString);
      const author = t?.decodeText().trim();
      if (author) authors.add(author);
    }
  }
  if (annots) push({ group: "Contents", label: "Annotations", value: `${annots} (comments, highlights, links or stamps)`, risk: "medium" });
  for (const a of authors) push({ group: "Author", label: "Annotation author", value: a, risk: "high" });
  report.notes.push(`${doc.getPageCount()} page${doc.getPageCount() === 1 ? "" : "s"}.`);
  report.notes.push("ShareSafe's PDF export rebuilds the document from page images, which also removes text, links, forms and attachments.");
}

// ---- Office -----------------------------------------------------------------------------------------------

const tagValue = (xml: string, tag: string) => {
  const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`).exec(xml);
  return m ? clean(decodeXml(m[1].replace(/<[^>]+>/g, " "))) : "";
};

export function readOffice(files: Files, kind: OfficeKind, report: MetaReport) {
  const push = (item: MetaItem) => report.items.push(item);
  const core = readText(files, "docProps/core.xml") ?? "";
  const app = readText(files, "docProps/app.xml") ?? "";
  const coreFields: [string, string, string, Risk][] = [
    ["dc:creator", "Author", "Author", "high"], ["cp:lastModifiedBy", "Author", "Last modified by", "high"], ["dc:title", "Document properties", "Title", "medium"],
    ["dc:subject", "Document properties", "Subject", "medium"], ["cp:keywords", "Document properties", "Keywords", "medium"], ["dc:description", "Document properties", "Comments", "medium"],
    ["cp:category", "Document properties", "Category", "low"], ["dcterms:created", "Dates", "Created", "low"], ["dcterms:modified", "Dates", "Modified", "low"],
  ];
  for (const [tag, group, label, risk] of coreFields) { const v = tagValue(core, tag); if (v) push({ group, label, value: v, risk }); }
  const appFields: [string, string, string, Risk][] = [
    ["Company", "Author", "Company", "high"], ["Manager", "Author", "Manager", "high"], ["Application", "Software", "Application", "low"],
    ["AppVersion", "Software", "Application version", "low"], ["Template", "Software", "Template file", "medium"], ["TotalTime", "Document properties", "Editing time (minutes)", "low"],
    ["HyperlinkBase", "Document properties", "Hyperlink base", "medium"],
  ];
  for (const [tag, group, label, risk] of appFields) { const v = tagValue(app, tag); if (v) push({ group, label, value: v, risk }); }
  const titles = tagValue(readText(files, "docProps/app.xml") ?? "", "TitlesOfParts");
  if (titles) push({ group: "Contents", label: kind === "xlsx" ? "Sheet / range names" : "Part titles", value: titles.slice(0, 300), risk: "low" });
  for (const m of (readText(files, "docProps/custom.xml") ?? "").matchAll(/<property\b[^>]*\bname="([^"]*)"[^>]*>([\s\S]*?)<\/property>/g)) {
    push({ group: "Custom properties", label: decodeXml(m[1]), value: clean(decodeXml(m[2].replace(/<[^>]+>/g, " "))) || "(empty)", risk: "medium" });
  }
  if (partsMatching(files, /^docProps\/thumbnail\./i).length) push({ group: "Contents", label: "Preview thumbnail", value: "A small picture of the first page is stored in the file", risk: "high" });
  if (partsMatching(files, /^customXml\//).length) push({ group: "Contents", label: "Custom XML data", value: "Present (often SharePoint or template metadata)", risk: "medium" });
  if (partsMatching(files, /\/printerSettings\//).length) push({ group: "Contents", label: "Printer settings", value: "Present (printer name and user)", risk: "low" });

  if (kind === "docx") {
    const doc = readText(files, "word/document.xml") ?? "";
    const comments = readText(files, "word/comments.xml") ?? "";
    const commentCount = (comments.match(/<w:comment\b/g) ?? []).length;
    if (commentCount) {
      push({ group: "Comments", label: "Comments", value: String(commentCount), risk: "medium" });
      for (const a of new Set([...comments.matchAll(/w:author="([^"]*)"/g)].map((m) => decodeXml(m[1])))) push({ group: "Author", label: "Commenter", value: a, risk: "high" });
    }
    const dels = (doc.match(/<w:del\b/g) ?? []).length, ins = (doc.match(/<w:ins\b/g) ?? []).length;
    if (dels + ins) {
      push({ group: "Revisions", label: "Tracked changes", value: `${ins} insertion${ins === 1 ? "" : "s"}, ${dels} deletion${dels === 1 ? "" : "s"}. Deleted text is still stored in the file`, risk: "high" });
      for (const a of new Set([...doc.matchAll(/<w:(?:ins|del)\b[^>]*w:author="([^"]*)"/g)].map((m) => decodeXml(m[1])))) push({ group: "Author", label: "Reviewer", value: a, risk: "high" });
    }
    if (/w:rsid[A-Za-z]*=/.test(doc)) push({ group: "Identifiers", label: "Edit-session IDs (rsid)", value: "Present (can show which parts were typed in the same session)", risk: "low" });
    const tpl = /<w:attachedTemplate\b[^>]*r:id="([^"]*)"/.exec(readText(files, "word/settings.xml") ?? "");
    if (tpl) push({ group: "Software", label: "Attached template", value: "Linked (the template's file path is stored)", risk: "medium" });
  }
  if (kind === "xlsx") {
    const wb = readText(files, "xl/workbook.xml") ?? "";
    for (const s of wb.match(/<sheet\b[^>]*>/g) ?? []) {
      const state = attr(s, "state");
      if (state === "hidden" || state === "veryHidden") push({ group: "Hidden content", label: `Hidden sheet (${state})`, value: attr(s, "name") ?? "", risk: "high" });
    }
    const path = /<x15ac:absPath\b[^>]*\burl="([^"]*)"/.exec(wb);
    if (path) push({ group: "Location", label: "Saved-from folder", value: decodeXml(path[1]), risk: "high" });
    const fs = /<fileSharing\b[^>]*\buserName="([^"]*)"/.exec(wb);
    if (fs) push({ group: "Author", label: "File-sharing user name", value: decodeXml(fs[1]), risk: "high" });
    const extLinks = partsMatching(files, /^xl\/externalLinks\/externalLink\d+\.xml$/).length;
    if (extLinks) push({ group: "Contents", label: "Links to other files", value: String(extLinks), risk: "medium" });
    const comments = partsMatching(files, /^xl\/comments(?:[^/]*\.xml|\/[^/]+\.xml)$/);
    if (comments.length) {
      const authors = new Set<string>();
      let count = 0;
      for (const p of comments) { const x = readText(files, p) ?? ""; count += (x.match(/<comment\b/g) ?? []).length; for (const a of x.matchAll(/<author>([^<]*)<\/author>/g)) authors.add(decodeXml(a[1])); }
      push({ group: "Comments", label: "Cell comments", value: String(count), risk: "medium" });
      for (const a of authors) push({ group: "Author", label: "Commenter", value: a, risk: "high" });
    }
  }
  if (kind === "pptx") {
    const authors = readText(files, "ppt/commentAuthors.xml") ?? "";
    for (const m of authors.matchAll(/<p:cmAuthor\b[^>]*>/g)) { const n = attr(m[0], "name"); if (n) push({ group: "Author", label: "Commenter", value: n, risk: "high" }); }
    const notes = partsMatching(files, /^ppt\/notesSlides\/notesSlide\d+\.xml$/).length;
    if (notes) push({ group: "Contents", label: "Speaker notes", value: `${notes} slide${notes === 1 ? "" : "s"} have notes`, risk: "medium" });
  }
  const media = partsMatching(files, /\/media\//).length;
  if (media) push({ group: "Contents", label: "Embedded images and media", value: String(media), risk: "low" });
}

// ---- entry point ------------------------------------------------------------------------------------------

export async function readMetadata(name: string, bytes: Uint8Array): Promise<MetaReport> {
  const report: MetaReport = { format: "Unknown", items: [], notes: [] };
  const lower = name.toLowerCase();
  try {
    if (bytes[0] === 0xff && bytes[1] === 0xd8) { report.format = "JPEG"; readJpeg(bytes, report); }
    else if (latin(bytes.subarray(1, 4)) === "PNG") { report.format = "PNG"; readPng(bytes, report); }
    else if (latin(bytes.subarray(0, 5)) === "%PDF-") { report.format = "PDF"; await readPdf(bytes, report); }
    else if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
      const kind = officeKindOf(lower);
      if (kind) {
        report.format = kind === "docx" ? "Word" : kind === "xlsx" ? "Excel" : "PowerPoint";
        readOffice(openPackage(bytes, kind), kind, report);
      }
    }
  } catch (error) {
    report.notes.push(`Part of this file could not be read (${error instanceof Error ? error.message : "unknown error"}).`);
  }
  const order: Record<Risk, number> = { high: 0, medium: 1, low: 2 };
  report.items.sort((a, b) => order[a.risk] - order[b.risk] || a.group.localeCompare(b.group));
  return report;
}

export function riskCounts(report: MetaReport): Record<Risk, number> {
  const c: Record<Risk, number> = { high: 0, medium: 0, low: 0 };
  for (const i of report.items) c[i.risk]++;
  return c;
}


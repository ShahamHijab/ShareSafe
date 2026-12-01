import { attr, partsMatching, readText, relationshipIds, removeParts, writeText, type Files, type OfficeKind } from "./ooxml";

// Metadata scrubbing for Word, Excel and PowerPoint files. Only the XML that carries metadata is rewritten;
// document content is left exactly as it was.

export type ScrubOptions = {
  /** Remove comments and notes (default). If false, comments stay but their author names are anonymised. */
  removeComments: boolean;
  /** Word only: accept all tracked changes, which deletes struck-through text and revision authors/dates (default). */
  acceptRevisions: boolean;
};
export const DEFAULT_SCRUB: ScrubOptions = { removeComments: true, acceptRevisions: true };

export type ScrubSummary = string[];

const CORE_EMPTY =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"/>';
const APP_EMPTY =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"/>';

function edit(files: Files, path: string, fn: (xml: string) => string): boolean {
  const xml = readText(files, path);
  if (xml === undefined) return false;
  const next = fn(xml);
  if (next === xml) return false;
  writeText(files, path, next);
  return true;
}

/** Removes `<tag ...>...</tag>` pairs (not nested with themselves) and self-closing `<tag .../>`. */
function stripElement(xml: string, tag: string): string {
  const name = tag.replace(/[:.]/g, "\\$&");
  return xml
    .replace(new RegExp(`<${name}(?:\\s(?:[^>/]|/(?!>))*)?>[\\s\\S]*?</${name}>`, "g"), "")
    .replace(new RegExp(`<${name}(?:\\s[^>]*)?/>`, "g"), "");
}

/** Removes only the tags of an element, keeping its content (accepting an insertion). */
function unwrapElement(xml: string, tag: string): string {
  const name = tag.replace(/[:.]/g, "\\$&");
  return xml
    .replace(new RegExp(`<${name}(?:\\s[^>]*)?/>`, "g"), "")
    .replace(new RegExp(`<${name}(?:\\s[^>]*)?>`, "g"), "")
    .replace(new RegExp(`</${name}>`, "g"), "");
}

export function scrubPackage(files: Files, kind: OfficeKind, options: ScrubOptions = DEFAULT_SCRUB): ScrubSummary {
  const done: string[] = [];
  const note = (message: string) => { if (!done.includes(message)) done.push(message); };

  // Document properties: author, last editor, company, title, dates, software, template, slide/sheet titles.
  if (files["docProps/core.xml"]) { writeText(files, "docProps/core.xml", CORE_EMPTY); note("Author, last editor, title, subject, keywords and dates"); }
  if (files["docProps/app.xml"]) { writeText(files, "docProps/app.xml", APP_EMPTY); note("Application, company, template, editing time and part titles"); }

  const remove: string[] = [];
  for (const p of partsMatching(files, /^docProps\/(custom\.xml|thumbnail\.[a-z]+)$/i)) {
    remove.push(p);
    note(p.includes("custom") ? "Custom document properties" : "Preview thumbnail");
  }
  const customXml = partsMatching(files, /^customXml\//);
  if (customXml.length) { remove.push(...customXml); note("Custom XML data (often SharePoint or template metadata)"); }
  const printers = partsMatching(files, /\/printerSettings\/[^/]+$/);
  if (printers.length) { remove.push(...printers); note("Printer settings (printer name and user)"); }

  // ---- kind-specific ----
  if (kind === "docx") scrubDocx(files, options, remove, note);
  if (kind === "xlsx") scrubXlsx(files, options, remove, note);
  if (kind === "pptx") scrubPptx(files, options, remove, note);

  removeParts(files, remove);

  // Fix xlsx references to removed relationships (pageSetup printer settings, legacyDrawing).
  if (kind === "xlsx") {
    for (const sheet of partsMatching(files, /^xl\/worksheets\/sheet[^/]*\.xml$/)) {
      const valid = relationshipIds(files, sheet);
      edit(files, sheet, (xml) => xml
        .replace(/<pageSetup\b[^>]*>/g, (tag) => {
          const id = attr(tag, "r:id");
          return id && !valid.has(id) ? tag.replace(/\s+r:id\s*=\s*("[^"]*"|'[^']*')/, "") : tag;
        })
        .replace(/<legacyDrawing\b[^>]*\/>/g, (tag) => {
          const id = attr(tag, "r:id");
          return id && !valid.has(id) ? "" : tag;
        })
        .replace(/<legacyDrawingHF\b[^>]*\/>/g, (tag) => {
          const id = attr(tag, "r:id");
          return id && !valid.has(id) ? "" : tag;
        }));
    }
  }
  return done;
}

// ---------------------------------------------------------------------------------------------------------

function scrubDocx(files: Files, options: ScrubOptions, remove: string[], note: (m: string) => void) {
  const commentParts = partsMatching(files, /^word\/(comments|commentsExtended|commentsIds|commentsExtensible|people)\.xml$/);
  if (options.removeComments) {
    if (commentParts.length) { remove.push(...commentParts); note("Comments and commenter names"); }
    for (const p of partsMatching(files, /^word\/[^/]+\.xml$/)) {
      edit(files, p, (xml) => xml
        .replace(/<w:commentRangeStart\b[^>]*\/>/g, "")
        .replace(/<w:commentRangeEnd\b[^>]*\/>/g, "")
        // The run that holds the comment marker goes entirely.
        .replace(/<w:r(?:\s[^>]*)?>(?:(?!<\/w:r>)[\s\S])*?<w:commentReference\b[^>]*\/>(?:(?!<\/w:r>)[\s\S])*?<\/w:r>/g, "")
        .replace(/<w:commentReference\b[^>]*\/>/g, ""));
    }
  } else if (files["word/comments.xml"]) {
    edit(files, "word/comments.xml", (xml) => xml
      .replace(/\sw:author\s*=\s*("[^"]*"|'[^']*')/g, ' w:author="Author"')
      .replace(/\sw:initials\s*=\s*("[^"]*"|'[^']*')/g, ' w:initials="A"')
      .replace(/\sw:date\s*=\s*("[^"]*"|'[^']*')/g, ""));
    if (files["word/people.xml"]) { remove.push("word/people.xml"); }
    note("Commenter names (comments kept, authors anonymised)");
  }

  if (options.acceptRevisions) {
    let any = false;
    for (const p of partsMatching(files, /^word\/(document|header\d*|footer\d*|footnotes|endnotes)\.xml$/)) {
      any = edit(files, p, (xml) => {
        let out = xml;
        // Deleted text goes; inserted text stays as normal text.
        for (const tag of ["w:del", "w:moveFrom"]) out = stripElement(out, tag);
        for (const tag of ["w:ins", "w:moveTo"]) out = unwrapElement(out, tag);
        for (const tag of ["w:moveFromRangeStart", "w:moveFromRangeEnd", "w:moveToRangeStart", "w:moveToRangeEnd", "w:cellIns", "w:cellDel", "w:cellMerge"]) out = stripElement(out, tag);
        // Formatting-change history keeps the new formatting and drops the old one with its author/date.
        for (const tag of ["w:rPrChange", "w:pPrChange", "w:sectPrChange", "w:tblPrChange", "w:tblGridChange", "w:trPrChange", "w:tcPrChange", "w:tblPrExChange", "w:numberingChange"]) out = stripElement(out, tag);
        return out;
      }) || any;
    }
    if (any) note("Tracked changes, deleted text and revision authors/dates");
  }

  // Edit-session ids and links to the template file on disk.
  let rsid = false;
  for (const p of partsMatching(files, /^word\/[^/]+\.xml$/)) {
    rsid = edit(files, p, (xml) => xml.replace(/\sw:rsid[A-Za-z]*\s*=\s*("[^"]*"|'[^']*')/g, "")) || rsid;
  }
  if (rsid) note("Edit-session identifiers (rsid)");
  edit(files, "word/settings.xml", (xml) => {
    let out = stripElement(xml, "w:rsids");
    const before = out;
    out = stripElement(out, "w:attachedTemplate");
    out = stripElement(out, "w:docVars");
    if (out !== before) note("Template path and document variables");
    return out;
  });
}

function scrubXlsx(files: Files, options: ScrubOptions, remove: string[], note: (m: string) => void) {
  const comments = partsMatching(files, /^xl\/(comments(?:[^/]*\.xml|\/[^/]+\.xml)|threadedComments\/[^/]+\.xml|persons\/[^/]+\.xml|drawings\/[^/]*\.vml)$/i);
  if (options.removeComments) {
    if (comments.length) { remove.push(...comments); note("Cell comments, threaded comments and commenter names"); }
  } else {
    for (const p of partsMatching(files, /^xl\/comments(?:[^/]*\.xml|\/[^/]+\.xml)$/)) {
      edit(files, p, (xml) => xml.replace(/<author>[\s\S]*?<\/author>/g, "<author>Author</author>"));
    }
    for (const p of partsMatching(files, /^xl\/persons\/[^/]+\.xml$/)) {
      edit(files, p, (xml) => xml.replace(/\sdisplayName\s*=\s*("[^"]*")/g, ' displayName="Author"').replace(/\suserId\s*=\s*("[^"]*")/g, ' userId="author"').replace(/\sproviderId\s*=\s*("[^"]*")/g, ' providerId="None"'));
    }
    note("Commenter names (comments kept, authors anonymised)");
  }

  edit(files, "xl/workbook.xml", (xml) => {
    let out = xml;
    // The folder the workbook was saved in, which usually contains the person's user name.
    out = out.replace(/<mc:AlternateContent\b[^>]*>\s*<mc:Choice\b[^>]*>\s*<x15ac:absPath\b[^>]*\/>\s*<\/mc:Choice>\s*<\/mc:AlternateContent>/g, "");
    out = out.replace(/<x15ac:absPath\b[^>]*\/>/g, "");
    out = out.replace(/<fileVersion\b[^>]*\/>/g, "").replace(/<fileSharing\b[^>]*\/>/g, "");
    if (out !== xml) note("Saved-from folder path, app version and file-sharing user name");
    return out;
  });
}

function scrubPptx(files: Files, options: ScrubOptions, remove: string[], note: (m: string) => void) {
  const comments = [
    ...partsMatching(files, /^ppt\/comments\/[^/]+\.xml$/),
    ...partsMatching(files, /^ppt\/(commentAuthors|authors)\.xml$/),
  ];
  if (options.removeComments) {
    if (comments.length) { remove.push(...comments); note("Comments and commenter names"); }
  } else {
    edit(files, "ppt/commentAuthors.xml", (xml) => xml.replace(/\sname\s*=\s*("[^"]*")/g, ' name="Author"').replace(/\sinitials\s*=\s*("[^"]*")/g, ' initials="A"'));
    note("Commenter names (comments kept, authors anonymised)");
  }
}

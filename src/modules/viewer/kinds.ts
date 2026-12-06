// What kind of viewer a file gets, by extension. Anything not listed is read
// as text (code, markdown, logs, config), and binary text falls back there.
import { extname } from "@/lib/path";

export type FileKind = "image" | "pdf" | "pptx" | "docx" | "office" | "table" | "video" | "audio" | "text";

const KINDS: Record<string, FileKind> = {};
const add = (kind: FileKind, exts: string) => exts.split(" ").forEach((e) => (KINDS[e] = kind));

add("image", "png jpg jpeg gif webp svg bmp ico avif");
add("pdf", "pdf");
add("pptx", "pptx");
add("docx", "docx");
// Formats only LibreOffice can read; they are converted to PDF and shown as one.
add("office", "ppt pps ppsx pot potx odp key doc rtf odt xls xlsx ods");
add("table", "csv tsv");
add("video", "mp4 webm mov m4v ogv");
add("audio", "mp3 wav ogg m4a flac aac");

export const fileKind = (path: string): FileKind => KINDS[extname(path)] ?? "text";

/** Split CSV/TSV text into rows, honouring quoted fields. */
export function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === delimiter) {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else field += c;
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

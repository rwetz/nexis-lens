import { describe, expect, it } from "vitest";
import { fileKind, parseDelimited } from "./kinds";

describe("fileKind", () => {
  it("routes documents by extension, case-insensitively", () => {
    expect(fileKind("/a/Deck.PPTX")).toBe("pptx");
    expect(fileKind("/a/old.ppt")).toBe("office");
    expect(fileKind("C:\a\paper.pdf")).toBe("pdf");
    expect(fileKind("/a/notes.docx")).toBe("docx");
    expect(fileKind("/a/data.tsv")).toBe("table");
    expect(fileKind("/a/clip.mp4")).toBe("video");
  });
  it("reads everything else as text", () => {
    expect(fileKind("/a/main.rs")).toBe("text");
    expect(fileKind("/a/README.md")).toBe("text");
    expect(fileKind("/a/Makefile")).toBe("text");
  });
});

describe("parseDelimited", () => {
  it("handles quotes, escaped quotes and CRLF", () => {
    expect(parseDelimited('a,"b, c","say ""hi"""\r\n1,2,3\n', ",")).toEqual([
      ["a", "b, c", 'say "hi"'],
      ["1", "2", "3"],
    ]);
  });
  it("keeps a last row without a newline", () => {
    expect(parseDelimited("x\ty\n1\t2", "\t")).toEqual([
      ["x", "y"],
      ["1", "2"],
    ]);
  });
});

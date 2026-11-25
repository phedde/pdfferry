import { describe, expect, it } from "vitest";
import { formatFromFilename, parseJobQuery, FORMAT_META, SERVER_FORMATS } from "../src";

describe("formatFromFilename", () => {
  it("maps extensions", () => {
    expect(formatFromFilename("Book.EPUB")).toBe("epub");
    expect(formatFromFilename("a.prc")).toBe("mobi");
    expect(formatFromFilename("a.fb2.zip")).toBe("fb2");
    expect(formatFromFilename("a.djv")).toBe("djvu");
    expect(formatFromFilename("a.zip")).toBeNull();
    expect(formatFromFilename("a.pdf")).toBeNull();
  });
  it("every format has an extension", () => {
    for (const f of SERVER_FORMATS) expect(FORMAT_META[f].extensions.length).toBeGreaterThan(0);
  });
});

describe("parseJobQuery", () => {
  it("applies engine defaults", () => {
    expect(parseJobQuery({ format: "epub" })).toEqual({ format: "epub", options: { paper: "a4", font: "m" }, locale: "en" });
    expect(parseJobQuery({ format: "cbz" })?.options.paper).toBe("fit");
  });
  it("rejects unknown values and keys", () => {
    expect(parseJobQuery({ format: "pdf" })).toBeNull();
    expect(parseJobQuery({ format: "epub", paper: "a3" })).toBeNull();
    expect(parseJobQuery({ format: "epub", font: "xl" })).toBeNull();
    expect(parseJobQuery({ format: "epub", evil: "1" })).toBeNull();
  });
  it("rejects presets the engine does not support", () => {
    expect(parseJobQuery({ format: "epub", paper: "fit" })).toBeNull();
    expect(parseJobQuery({ format: "cbz", paper: "ereader6" })).toBeNull();
  });
});

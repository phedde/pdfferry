import { describe, expect, it } from "vitest";
import { asciiFallbackName, magicMatches, toDownloadName } from "../src";

const bytes = (s: string, pad = 0) => {
  const b = new Uint8Array(Math.max(s.length, pad));
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
};

describe("magicMatches", () => {
  it("accepts correct signatures", () => {
    expect(magicMatches("epub", bytes("PK\x03\x04mimetype"))).toBe(true);
    expect(magicMatches("djvu", bytes("AT&TFORM...."))).toBe(true);
    expect(magicMatches("cbr", bytes("Rar!\x1a\x07\x00"))).toBe(true);
    expect(magicMatches("fb2", new TextEncoder().encode('﻿<?xml version="1.0"?><FictionBook>'))).toBe(true);
    const mobi = bytes("", 80);
    mobi.set(bytes("BOOKMOBI"), 60);
    expect(magicMatches("mobi", mobi)).toBe(true);
  });
  it("rejects mismatches", () => {
    expect(magicMatches("epub", bytes("\x89PNG\r\n\x1a\n"))).toBe(false);
    expect(magicMatches("mobi", bytes("PK\x03\x04"))).toBe(false);
    expect(magicMatches("fb2", bytes("<html></html>"))).toBe(false);
  });
});

describe("toDownloadName", () => {
  it("strips extension, path and unsafe characters", () => {
    expect(toDownloadName(encodeURIComponent("My Book.epub"))).toBe("My Book.pdf");
    expect(toDownloadName(encodeURIComponent("../../etc/pass:wd.fb2.zip"))).toBe("passwd.pdf");
    expect(toDownloadName(encodeURIComponent("كتاب.epub"))).toBe("كتاب.pdf");
    expect(toDownloadName("%E0%A4%A")).toBe("%E0%A4%A.pdf");
    expect(toDownloadName("")).toBe("document.pdf");
    expect(toDownloadName(encodeURIComponent('a"\n\u0000b.mobi'))).toBe("ab.pdf");
  });
  it("builds an ASCII fallback", () => {
    expect(asciiFallbackName("My Book.pdf")).toBe("My Book.pdf");
    expect(asciiFallbackName("كتاب.pdf")).toBe("file.pdf");
  });
});

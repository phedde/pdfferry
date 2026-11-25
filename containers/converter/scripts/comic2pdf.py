#!/usr/bin/env python3
"""Comic archive (CBZ/CBR) to PDF.

Usage: comic2pdf.py <archive> <out.pdf> <paper: fit|a4|letter|a5> <cbz|cbr>

Exit codes: 0 ok, 3 ARCHIVE_TOO_LARGE, 4 CORRUPT_FILE, anything else = internal error.
Never prints file names or contents.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import zipfile

import img2pdf
from PIL import Image

MAX_ENTRIES = 2000
MAX_ENTRY_BYTES = 100 * 1024 * 1024
MAX_TOTAL_BYTES = int(1.5 * 1024 * 1024 * 1024)
IMAGE_EXT = (".jpg", ".jpeg", ".png", ".webp", ".gif")
CHUNK = 1024 * 1024

PAGE_SIZES = {
    "a4": (img2pdf.mm_to_pt(210), img2pdf.mm_to_pt(297)),
    "letter": (img2pdf.in_to_pt(8.5), img2pdf.in_to_pt(11)),
    "a5": (img2pdf.mm_to_pt(148), img2pdf.mm_to_pt(210)),
}


class TooLarge(Exception):
    pass


class Corrupt(Exception):
    pass


def natural_key(path):
    return [int(t) if t.isdigit() else t.lower() for t in re.split(r"(\d+)", path)]


def ignored(name):
    parts = name.replace("\\", "/").split("/")
    return parts[0] == "__MACOSX" or any(p.startswith(".") for p in parts if p)


def unsafe(name):
    n = name.replace("\\", "/")
    return n.startswith("/") or re.match(r"^[A-Za-z]:", n) is not None or ".." in n.split("/")


def check_listing(entries):
    """entries: list of (name, size, is_dir). Enforces the zip-bomb guard on declared sizes."""
    if len(entries) > MAX_ENTRIES:
        raise TooLarge()
    total = 0
    for name, size, is_dir in entries:
        if unsafe(name):
            raise Corrupt()
        if is_dir:
            continue
        if size > MAX_ENTRY_BYTES:
            raise TooLarge()
        total += size
        if total > MAX_TOTAL_BYTES:
            raise TooLarge()


def extract_cbz(archive, workdir):
    """Copy image entries to workdir with safe names, counting real bytes (headers can lie)."""
    try:
        zf = zipfile.ZipFile(archive)
    except (zipfile.BadZipFile, OSError):
        raise Corrupt()
    with zf:
        infos = zf.infolist()
        check_listing([(i.filename, i.file_size, i.is_dir()) for i in infos])
        images = [i for i in infos if not i.is_dir() and not ignored(i.filename) and i.filename.lower().endswith(IMAGE_EXT)]
        images.sort(key=lambda i: natural_key(i.filename))
        out, total = [], 0
        for idx, info in enumerate(images):
            ext = os.path.splitext(info.filename)[1].lower()
            dest = os.path.join(workdir, f"{idx:05d}{ext}")
            written = 0
            try:
                with zf.open(info) as src, open(dest, "wb") as dst:
                    while True:
                        buf = src.read(CHUNK)
                        if not buf:
                            break
                        written += len(buf)
                        total += len(buf)
                        if written > MAX_ENTRY_BYTES or total > MAX_TOTAL_BYTES:
                            raise TooLarge()
                        dst.write(buf)
            except (zipfile.BadZipFile, RuntimeError, OSError, EOFError):
                # RuntimeError covers encrypted entries
                raise Corrupt()
            out.append(dest)
        return out


def extract_cbr(archive, workdir):
    try:
        listing = subprocess.run(["lsar", "-j", archive], capture_output=True, stdin=subprocess.DEVNULL, timeout=60)
    except subprocess.TimeoutExpired:
        raise Corrupt()
    if listing.returncode != 0:
        raise Corrupt()
    try:
        contents = json.loads(listing.stdout).get("lsarContents", [])
    except ValueError:
        raise Corrupt()
    check_listing([
        (c.get("XADFileName", ""), int(c.get("XADFileSize", 0) or 0), bool(c.get("XADIsDirectory")))
        for c in contents
    ])
    if any(c.get("XADIsEncrypted") for c in contents):
        raise Corrupt()
    extract_dir = os.path.join(workdir, "x")
    os.mkdir(extract_dir)
    r = subprocess.run(
        ["unar", "-q", "-o", extract_dir, "-no-directory", "-no-recursion", archive],
        capture_output=True, stdin=subprocess.DEVNULL, timeout=600,
    )
    if r.returncode != 0:
        raise Corrupt()
    # Re-check real sizes after extraction and keep only regular image files inside extract_dir.
    root = os.path.realpath(extract_dir)
    found, total = [], 0
    for dirpath, dirnames, filenames in os.walk(extract_dir, followlinks=False):
        for f in filenames:
            p = os.path.join(dirpath, f)
            if os.path.islink(p) or not os.path.realpath(p).startswith(root + os.sep):
                continue
            size = os.path.getsize(p)
            total += size
            if size > MAX_ENTRY_BYTES or total > MAX_TOTAL_BYTES:
                raise TooLarge()
            rel = os.path.relpath(p, extract_dir)
            if not ignored(rel) and rel.lower().endswith(IMAGE_EXT):
                found.append((rel, p))
    found.sort(key=lambda t: natural_key(t[0]))
    return [p for _, p in found]


def normalize(paths, workdir):
    """Keep JPEG/PNG as-is when img2pdf can embed them losslessly; convert the rest to PNG."""
    out = []
    for idx, p in enumerate(paths):
        try:
            with Image.open(p) as im:
                fmt = im.format
                mode = im.mode
                has_alpha = mode in ("RGBA", "LA", "PA") or (mode == "P" and "transparency" in im.info)
                if fmt == "JPEG" and mode in ("L", "RGB", "CMYK"):
                    out.append(p)
                    continue
                if fmt == "PNG" and not has_alpha and mode in ("1", "L", "RGB", "P") and not im.info.get("interlace"):
                    out.append(p)
                    continue
                im.seek(0)  # first frame of animated GIF/WEBP
                if has_alpha or mode not in ("L", "RGB"):
                    rgba = im.convert("RGBA")
                    flat = Image.new("RGB", rgba.size, (255, 255, 255))
                    flat.paste(rgba, mask=rgba.split()[3])
                    conv = flat
                else:
                    conv = im.copy()
                dest = os.path.join(workdir, f"n{idx:05d}.png")
                conv.save(dest, "PNG")
                out.append(dest)
        except Exception:
            # Skip unreadable pages instead of failing the whole comic.
            continue
    return out


def main():
    if len(sys.argv) != 5:
        return 2
    archive, out_pdf, paper, kind = sys.argv[1:]
    workdir = os.path.join(os.path.dirname(os.path.abspath(out_pdf)), "pages")
    os.makedirs(workdir, exist_ok=True)
    try:
        pages = extract_cbz(archive, workdir) if kind == "cbz" else extract_cbr(archive, workdir)
        pages = normalize(pages, workdir)
        if not pages:
            raise Corrupt()
        kwargs = {}
        if paper in PAGE_SIZES:
            kwargs["layout_fun"] = img2pdf.get_layout_fun(PAGE_SIZES[paper], fit=img2pdf.FitMode.into)
        with open(out_pdf, "wb") as f:
            img2pdf.convert(pages, outputstream=f, **kwargs)
        return 0
    except TooLarge:
        return 3
    except Corrupt:
        return 4
    except (img2pdf.ImageOpenError, img2pdf.AlphaChannelError, ValueError, OSError):
        return 4
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())

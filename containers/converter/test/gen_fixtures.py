"""Fixture generator used by make-fixtures.sh. Runs inside the converter image."""
import io
import os
import random
import struct
import sys
import zipfile

from PIL import Image, ImageDraw

OUT = sys.argv[1]
STEP = sys.argv[2]


def P(*a):
    return os.path.join(OUT, *a)


LOREM = ("The ferry left the harbour at dawn, carrying readers and their books across the water. "
         "Every page was checked, every chapter counted, and nothing was left behind on the pier. ")
ARABIC = ("انطلقت العبارة من الميناء عند الفجر تحمل القراء وكتبهم عبر الماء. "
          "تمت مراجعة كل صفحة وعد كل فصل ولم يترك شيء على الرصيف. ")


def page_png(n, size=(600, 900), mode="RGB"):
    im = Image.new(mode, size, (255, 255, 255) if mode == "RGB" else (255, 255, 255, 0))
    d = ImageDraw.Draw(im)
    d.rectangle([20, 20, size[0] - 20, size[1] - 20], outline=(0, 0, 0, 255) if mode == "RGBA" else (0, 0, 0), width=6)
    d.text((size[0] // 2 - 20, size[1] // 2), f"Page {n}", fill=(0, 0, 0, 255) if mode == "RGBA" else (0, 0, 0))
    return im


def save(im, fmt, **kw):
    b = io.BytesIO()
    im.save(b, fmt, **kw)
    return b.getvalue()


def html():
    chapters = "".join(f"<h1>Chapter {i}</h1>" + "".join(f"<p>{LOREM * 3}</p>" for _ in range(8)) for i in range(1, 6))
    with open(P("sample.html"), "w", encoding="utf-8") as f:
        f.write(f"<html lang='en'><head><meta charset='utf-8'><title>Sample</title></head><body>{chapters}</body></html>")
    ar = "".join(f"<h1>الفصل {i}</h1>" + "".join(f"<p>{ARABIC * 3}</p>" for _ in range(6)) for i in range(1, 4))
    with open(P("arabic.html"), "w", encoding="utf-8") as f:
        f.write(f"<html lang='ar' dir='rtl'><head><meta charset='utf-8'><title>عربي</title></head><body dir='rtl'>{ar}</body></html>")
    page_png(1).save(P("page.ppm"))  # DjVu source image


def copy_epub_with(src, dest, extra):
    with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dest, "w") as zout:
        for info in zin.infolist():
            zout.writestr(info, zin.read(info.filename))
        for name, data in extra.items():
            zout.writestr(name, data, zipfile.ZIP_DEFLATED)


ENC_XML = ('<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container" xmlns:enc="http://www.w3.org/2001/04/xmlenc#">'
           '<enc:EncryptedData><enc:EncryptionMethod Algorithm="{a}"/>'
           '<enc:CipherData><enc:CipherReference URI="font.ttf"/></enc:CipherData></enc:EncryptedData></encryption>')


def derived():
    # DRM: Adobe ADEPT marker
    copy_epub_with(P("sample.epub"), P("drm-adept.epub"), {"META-INF/rights.xml": "<rights/>"})
    # DRM: encryption.xml with a real cipher
    copy_epub_with(P("sample.epub"), P("drm-enc.epub"),
                   {"META-INF/encryption.xml": ENC_XML.format(a="http://www.w3.org/2001/04/xmlenc#aes128-cbc")})
    # NOT DRM: font obfuscation only
    copy_epub_with(P("sample.epub"), P("font-obf.epub"),
                   {"META-INF/encryption.xml": ENC_XML.format(a="http://www.idpf.org/2008/embedding")})

    # DRM mobi: patch record 0 offset 12 (encryption type) to 2
    data = bytearray(open(P("sample.mobi"), "rb").read())
    rec0 = struct.unpack(">I", data[78:82])[0]
    data[rec0 + 12:rec0 + 14] = struct.pack(">H", 2)
    with open(P("drm.mobi"), "wb") as f:
        f.write(data)

    # sample.cbz: 10 PNGs named 1.png..10.png, stored in shuffled order to test natural sort
    names = list(range(1, 11))
    random.Random(7).shuffle(names)
    with zipfile.ZipFile(P("sample.cbz"), "w") as z:
        for n in names:
            z.writestr(f"{n}.png", save(page_png(n), "PNG"))
        z.writestr("__MACOSX/._1.png", b"junk")
    # mixed.cbz: JPEG, WEBP, GIF and an RGBA PNG (normalization paths)
    with zipfile.ZipFile(P("mixed.cbz"), "w") as z:
        z.writestr("p01.jpg", save(page_png(1), "JPEG", quality=90))
        z.writestr("p02.webp", save(page_png(2), "WEBP"))
        z.writestr("p03.gif", save(page_png(3).convert("P"), "GIF"))
        z.writestr("p04.png", save(page_png(4, mode="RGBA"), "PNG"))
    # bomb.cbz: 2,500 tiny entries
    tiny = save(page_png(0, size=(8, 8)), "PNG")
    with zipfile.ZipFile(P("bomb.cbz"), "w") as z:
        for i in range(2500):
            z.writestr(f"{i}.png", tiny)
    # traversal.cbz: entry escaping the archive root
    with zipfile.ZipFile(P("traversal.cbz"), "w") as z:
        z.writestr("1.png", save(page_png(1), "PNG"))
        z.writestr("../evil.png", save(page_png(2), "PNG"))
    # source pages for an optional CBR
    os.makedirs(P("cbr-src"), exist_ok=True)
    for n in range(1, 4):
        page_png(n).save(P("cbr-src", f"{n}.png"))

    with zipfile.ZipFile(P("sample.fb2.zip"), "w", zipfile.ZIP_DEFLATED) as z:
        z.write(P("sample.fb2"), "sample.fb2")
    # Wrong magic: a PNG pretending to be an EPUB
    page_png(1).save(P("not-epub.png"))


def large():
    """Sizing fixtures: large.epub (~1,500 pages + 200 JPEGs at 1600 px), large.cbz (600 PNGs at 2000x3000)."""
    rnd = random.Random(42)

    def photo(seed, w=1600, h=1200):
        r = random.Random(seed)
        im = Image.effect_noise((w // 4, h // 4), 60).convert("RGB").resize((w, h))
        d = ImageDraw.Draw(im)
        for _ in range(40):
            x, y = r.randrange(w), r.randrange(h)
            d.ellipse([x, y, x + r.randrange(50, 400), y + r.randrange(50, 400)],
                      fill=(r.randrange(256), r.randrange(256), r.randrange(256)))
        return save(im, "JPEG", quality=88)

    chapters, images = 150, 200
    manifest, spine, files = [], [], {}
    for i in range(chapters):
        body = [f"<p>{(ARABIC if (i + j) % 2 else LOREM) * 9}</p>" for j in range(26)]
        for k in [k for k in range(images) if k % chapters == i]:
            body.insert(rnd.randrange(len(body)), f'<p><img src="img/{k}.jpg" alt=""/></p>')
        files[f"OEBPS/c{i}.xhtml"] = (
            '<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml"><head><title>c</title></head>'
            f"<body><h1>Chapter {i + 1}</h1>{''.join(body)}</body></html>")
        manifest.append(f'<item id="c{i}" href="c{i}.xhtml" media-type="application/xhtml+xml"/>')
        spine.append(f'<itemref idref="c{i}"/>')
    for k in range(images):
        files[f"OEBPS/img/{k}.jpg"] = photo(k)
        manifest.append(f'<item id="i{k}" href="img/{k}.jpg" media-type="image/jpeg"/>')
    manifest.append('<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>')
    files["OEBPS/nav.xhtml"] = ('<?xml version="1.0" encoding="utf-8"?><html xmlns="http://www.w3.org/1999/xhtml" '
                                'xmlns:epub="http://www.idpf.org/2007/ops"><head><title>nav</title></head><body>'
                                '<nav epub:type="toc"><ol><li><a href="c0.xhtml">Start</a></li></ol></nav></body></html>')
    files["OEBPS/content.opf"] = (
        '<?xml version="1.0" encoding="utf-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">'
        '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">pdfferry-large</dc:identifier>'
        '<dc:title>Large</dc:title><dc:language>en</dc:language><meta property="dcterms:modified">2026-11-25T00:00:00Z</meta></metadata>'
        f'<manifest>{"".join(manifest)}</manifest><spine>{"".join(spine)}</spine></package>')
    with zipfile.ZipFile(P("large.epub"), "w") as z:
        z.writestr("mimetype", "application/epub+zip", zipfile.ZIP_STORED)
        z.writestr("META-INF/container.xml",
                   '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
                   '<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
                   zipfile.ZIP_DEFLATED)
        for name, data in files.items():
            z.writestr(name, data, zipfile.ZIP_STORED if name.endswith(".jpg") else zipfile.ZIP_DEFLATED)

    # Comic-like grayscale pages: flat panels and line art compress well, like real scans.
    with zipfile.ZipFile(P("large.cbz"), "w", zipfile.ZIP_STORED) as z:
        for n in range(1, 601):
            r = random.Random(n)
            im = Image.new("L", (2000, 3000), 255)
            d = ImageDraw.Draw(im)
            for row in range(3):
                for col in range(2):
                    x0, y0 = 60 + col * 960, 60 + row * 980
                    d.rectangle([x0, y0, x0 + 900, y0 + 920], outline=0, width=8, fill=r.randrange(180, 256))
                    for _ in range(25):
                        x, y = x0 + r.randrange(860), y0 + r.randrange(880)
                        d.line([x, y, x + r.randrange(-200, 200), y + r.randrange(-200, 200)],
                               fill=r.randrange(0, 120), width=r.randrange(2, 9))
            noise = Image.effect_noise((500, 750), 25).resize((2000, 3000))
            im = Image.blend(im, noise, 0.08)
            z.writestr(f"page{n}.png", save(im, "PNG", compress_level=6))


{"html": html, "derived": derived, "large": large}[STEP]()

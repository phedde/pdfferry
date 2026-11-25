#!/usr/bin/env bash
# Builds test fixtures INSIDE the converter image (no network needed).
# Usage (from containers/converter):
#   docker run --rm --platform linux/amd64 -v "$PWD/test:/work" -w /work pdfferry-converter:dev bash make-fixtures.sh [--large]
set -euo pipefail
mkdir -p fixtures
python3 -I gen_fixtures.py fixtures html

# Ebooks from HTML with calibre
for ext in epub mobi azw3 fb2; do
  ebook-convert fixtures/sample.html "fixtures/sample.$ext" --title "Sample Book" --authors "PDF Ferry" --language en >/dev/null
done
ebook-convert fixtures/arabic.html fixtures/arabic.epub --title "كتاب تجريبي" --authors "PDF Ferry" --language ar >/dev/null

# Derived fixtures (DRM variants, comics, archives, wrong magic)
python3 -I gen_fixtures.py fixtures derived

# DjVu from a PNM image
c44 fixtures/page.ppm fixtures/sample.djvu >/dev/null

# CBR needs the non-free `rar` tool; skip when it is not installed.
if command -v rar >/dev/null 2>&1; then
  (cd fixtures/cbr-src && rar a -idq ../sample.cbr ./*.png)
else
  echo "rar not available: sample.cbr skipped (human will provide one)"
fi

if [[ "${1:-}" == "--large" ]]; then
  python3 -I gen_fixtures.py fixtures large
fi
rm -rf fixtures/cbr-src fixtures/sample.html fixtures/arabic.html fixtures/page.ppm
ls -la fixtures

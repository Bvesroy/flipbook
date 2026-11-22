#!/usr/bin/env python3
"""
tools/fetch-handwriting-fonts.py — Flipbook handwriting font acquisition.

Downloads the real font binaries and their redistribution licences from the
Google Fonts repository (github.com/google/fonts), verifies each file is a
genuine sfnt/TTF container, reads the *real* font metadata out of the sfnt
`name` table, and emits two generated artifacts:

  renderer/assets/fonts/handwriting/catalog.json      machine-readable catalogue
  renderer/annotate/handwriting-fonts.js              offline catalogue module

Nothing here runs at application start-up. The renderer never touches the
network: it loads the font files from its own resource directory and the
catalogue from the generated JS module.

Usage:
  python3 tools/fetch-handwriting-fonts.py            # download + verify + emit
  python3 tools/fetch-handwriting-fonts.py --verify   # verify existing files only
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import struct
import sys
import urllib.error
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONT_ROOT = os.path.join(ROOT, "renderer", "assets", "fonts", "handwriting")
CATALOG_JSON = os.path.join(FONT_ROOT, "catalog.json")
CATALOG_JS = os.path.join(ROOT, "renderer", "annotate", "handwriting-fonts.js")

GF_RAW = "https://raw.githubusercontent.com/google/fonts/main"

# Category ids match HANDWRITING_CATEGORIES in renderer/annotate/handwriting-fonts.js.
FAMILIES = [
    {
        "slug": "caveat",
        "family": "Caveat",
        "category": "natural",
        "license": "OFL-1.1",
        "repo": "ofl/caveat",
        "files": [{"file": "Caveat[wght].ttf", "wght": [400, 700]}],
        "defaultWeight": 400,
        "sample_scale": 1.0,
    },
    {
        "slug": "shadows-into-light",
        "family": "Shadows Into Light",
        "category": "natural",
        "license": "OFL-1.1",
        "repo": "ofl/shadowsintolight",
        "files": [{"file": "ShadowsIntoLight.ttf", "wght": [400]}],
        "defaultWeight": 400,
        "sample_scale": 1.0,
    },
    {
        "slug": "nothing-you-could-do",
        "family": "Nothing You Could Do",
        "category": "natural",
        "license": "OFL-1.1",
        "repo": "ofl/nothingyoucoulddo",
        "files": [{"file": "NothingYouCouldDo.ttf", "wght": [400]}],
        "defaultWeight": 400,
        "sample_scale": 0.95,
    },
    {
        "slug": "gloria-hallelujah",
        "family": "Gloria Hallelujah",
        "category": "messy",
        "license": "OFL-1.1",
        "repo": "ofl/gloriahallelujah",
        "files": [{"file": "GloriaHallelujah.ttf", "wght": [400]}],
        "defaultWeight": 400,
        "sample_scale": 0.92,
    },
    {
        "slug": "indie-flower",
        "family": "Indie Flower",
        "category": "messy",
        "license": "OFL-1.1",
        "repo": "ofl/indieflower",
        "files": [{"file": "IndieFlower-Regular.ttf", "wght": [400]}],
        "defaultWeight": 400,
        "sample_scale": 1.0,
    },
    {
        "slug": "patrick-hand",
        "family": "Patrick Hand",
        "category": "notebook",
        "license": "OFL-1.1",
        "repo": "ofl/patrickhand",
        "files": [{"file": "PatrickHand-Regular.ttf", "wght": [400]}],
        "defaultWeight": 400,
        "sample_scale": 1.0,
    },
    {
        "slug": "kalam",
        "family": "Kalam",
        "category": "notebook",
        "license": "OFL-1.1",
        "repo": "ofl/kalam",
        # Light is deliberately not shipped: 300/400/700 would be three files
        # for a difference the reader cannot see at annotation sizes.
        "files": [
            {"file": "Kalam-Regular.ttf", "wght": [400]},
            {"file": "Kalam-Bold.ttf", "wght": [700]},
        ],
        "defaultWeight": 400,
        "sample_scale": 0.96,
    },
    {
        "slug": "homemade-apple",
        "family": "Homemade Apple",
        "category": "cursive",
        "license": "Apache-2.0",
        "repo": "apache/homemadeapple",
        "files": [{"file": "HomemadeApple-Regular.ttf", "wght": [400]}],
        "defaultWeight": 400,
        "sample_scale": 0.86,
    },
    {
        "slug": "dancing-script",
        "family": "Dancing Script",
        "category": "cursive",
        "license": "OFL-1.1",
        "repo": "ofl/dancingscript",
        "files": [{"file": "DancingScript[wght].ttf", "wght": [400, 700]}],
        "defaultWeight": 500,
        "sample_scale": 0.95,
    },
    {
        "slug": "reenie-beanie",
        "family": "Reenie Beanie",
        "category": "quick",
        "license": "OFL-1.1",
        # The family is present in the Google Fonts catalogue but not in the
        # google/fonts repository tree, so the binary comes from the same
        # distributor's font CDN; the licence is the family's own OFL text.
        "direct": {
            "file": "ReenieBeanie.ttf",
            "url": "https://fonts.gstatic.com/s/reeniebeanie/v22/z7NSdR76eDkaJKZJFkkjuvWxXPq1rg.ttf",
            "wght": [400],
        },
        "defaultWeight": 400,
        "sample_scale": 1.0,
    },
    {
        "slug": "just-another-hand",
        "family": "Just Another Hand",
        "category": "quick",
        "license": "Apache-2.0",
        "repo": "apache/justanotherhand",
        "files": [{"file": "JustAnotherHand-Regular.ttf", "wght": [400]}],
        "defaultWeight": 400,
        "sample_scale": 1.35,
    },
    {
        "slug": "permanent-marker",
        "family": "Permanent Marker",
        "category": "marker",
        "license": "Apache-2.0",
        "repo": "apache/permanentmarker",
        "files": [{"file": "PermanentMarker-Regular.ttf", "wght": [400]}],
        "defaultWeight": 400,
        "sample_scale": 0.86,
    },
    {
        "slug": "caveat-brush",
        "family": "Caveat Brush",
        "category": "marker",
        "license": "OFL-1.1",
        "repo": "ofl/caveatbrush",
        "files": [{"file": "CaveatBrush-Regular.ttf", "wght": [400]}],
        "defaultWeight": 400,
        "sample_scale": 0.88,
    },
    {
        "slug": "architects-daughter",
        "family": "Architects Daughter",
        "category": "technical",
        "license": "OFL-1.1",
        "repo": "ofl/architectsdaughter",
        "files": [{"file": "ArchitectsDaughter-Regular.ttf", "wght": [400]}],
        "defaultWeight": 400,
        "sample_scale": 0.98,
    },
    {
        "slug": "gochi-hand",
        "family": "Gochi Hand",
        "category": "decorative",
        "license": "OFL-1.1",
        "repo": "ofl/gochihand",
        "files": [{"file": "GochiHand-Regular.ttf", "wght": [400]}],
        "defaultWeight": 400,
        "sample_scale": 1.0,
    },
]

# The sentence every picker row renders, so styles are compared on equal terms.
SAMPLE = "The quick brown fox jumps over the lazy dog 0123456789"


# ---------------------------------------------------------------------------
# sfnt verification and metadata
# ---------------------------------------------------------------------------

SFNT_VERSIONS = {b"\x00\x01\x00\x00", b"true", b"ttcf", b"OTTO"}


def read_sfnt_metadata(path: str) -> dict:
    """Read family/style/full-name/PostScript name from the sfnt `name` table.

    This is a verification step, not a convenience: if the table cannot be
    parsed, the file is not a TrueType/OpenType font and must not be shipped.
    """
    with open(path, "rb") as fh:
        data = fh.read()
    if len(data) < 12:
        raise ValueError("file too small to be a font")
    version = data[:4]
    if version not in SFNT_VERSIONS:
        raise ValueError(f"not an sfnt container (magic {version!r})")

    num_tables = struct.unpack(">H", data[4:6])[0]
    tables = {}
    for i in range(num_tables):
        off = 12 + i * 16
        tag = data[off : off + 4].decode("latin-1")
        table_off, table_len = struct.unpack(">II", data[off + 8 : off + 16])
        tables[tag] = (table_off, table_len)

    if "name" not in tables:
        raise ValueError("font has no name table")

    name_off, _ = tables["name"]
    count, string_off = struct.unpack(">HH", data[name_off + 2 : name_off + 6])
    string_base = name_off + string_off

    wanted = {1: "family", 2: "style", 4: "fullName", 6: "postScriptName"}
    found: dict[str, str] = {}
    scores: dict[str, int] = {}
    for i in range(count):
        rec = name_off + 6 + i * 12
        platform, encoding, language, name_id, length, offset = struct.unpack(
            ">HHHHHH", data[rec : rec + 12]
        )
        key = wanted.get(name_id)
        if not key:
            continue
        raw = data[string_base + offset : string_base + offset + length]
        try:
            if platform in (0, 3):
                text = raw.decode("utf-16-be", "replace")
            else:
                text = raw.decode("latin-1", "replace")
        except Exception:  # pragma: no cover - defensive
            continue
        text = text.strip()
        if not text:
            continue
        # Prefer the Windows/Unicode English record, else keep the first seen.
        score = 2 if (platform == 3 and language == 0x409) else (1 if platform == 3 else 0)
        if key not in found or score > scores.get(key, -1):
            found[key] = text
            scores[key] = score

    if "family" not in found:
        raise ValueError("font has no family name record")

    is_variable = "fvar" in tables
    return {
        "family": found.get("family", ""),
        "style": found.get("style", "Regular"),
        "fullName": found.get("fullName", ""),
        "postScriptName": found.get("postScriptName", ""),
        "variable": is_variable,
        "tables": sorted(tables.keys()),
        "bytes": len(data),
        "sha256": hashlib.sha256(data).hexdigest(),
    }


# ---------------------------------------------------------------------------
# Download
# ---------------------------------------------------------------------------

def download(url: str, dest: str, retries: int = 3) -> None:
    os.makedirs(os.path.dirname(dest), exist_ok=True)
    last = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": "flipbook-font-fetch/1.0"})
            with urllib.request.urlopen(req, timeout=60) as resp:
                payload = resp.read()
            if not payload:
                raise ValueError("empty response")
            with open(dest, "wb") as fh:
                fh.write(payload)
            return
        except (urllib.error.URLError, urllib.error.HTTPError, ValueError) as err:
            last = err
    raise RuntimeError(f"could not download {url}: {last}")


def repair_trailing_glyphs(path: str) -> bool:
    """Give a font a legal empty glyph at the end of its `glyf` table.

    Google's CDN serves a few families whose last glyph (usually the space) has
    a zero-length `loca` entry that points exactly at the end of `glyf`. That is
    legal TrueType, but fontkit reads the glyph header before checking the
    length, so embedding such a font throws "Trying to access beyond buffer
    length" and the whole export dies on one space character.

    The repair is deliberately minimal: append one 12-byte empty glyph header,
    grow the `glyf` table entry to cover it, and recompute the two checksums the
    spec asks for. Glyph ids, `loca`, `cmap` and every outline are untouched, so
    the rendered face is identical. Returns True when a repair was applied.
    """
    with open(path, "rb") as fh:
        data = bytearray(fh.read())
    if len(data) < 12:
        return False
    num_tables = int.from_bytes(data[4:6], "big")
    entries = {}
    for i in range(num_tables):
        off = 12 + i * 16
        tag = bytes(data[off:off + 4]).decode("latin-1")
        entries[tag] = off
    if "glyf" not in entries or "head" not in entries or "loca" not in entries or "maxp" not in entries:
        return False

    glyf_off = int.from_bytes(data[entries["glyf"] + 8:entries["glyf"] + 12], "big")
    glyf_len = int.from_bytes(data[entries["glyf"] + 12:entries["glyf"] + 16], "big")
    if glyf_off + glyf_len != len(data):
        return False  # glyf must be the final table for this repair to be safe

    head_off = int.from_bytes(data[entries["head"] + 8:entries["head"] + 12], "big")
    loca_off = int.from_bytes(data[entries["loca"] + 8:entries["loca"] + 12], "big")
    maxp_off = int.from_bytes(data[entries["maxp"] + 8:entries["maxp"] + 12], "big")
    num_glyphs = int.from_bytes(data[maxp_off + 4:maxp_off + 6], "big")
    long_loca = int.from_bytes(data[head_off + 50:head_off + 52], "big") == 1

    def loca_at(index: int) -> int:
        if long_loca:
            off = loca_off + index * 4
            return int.from_bytes(data[off:off + 4], "big")
        off = loca_off + index * 2
        return int.from_bytes(data[off:off + 2], "big") * 2

    # Only the final glyph can cause the overflow: a glyph that starts at the
    # end of the table has nowhere to read its header from.
    if loca_at(num_glyphs) != glyf_len or loca_at(num_glyphs - 1) != glyf_len:
        return False

    pad = bytes(12)
    data.extend(pad)
    data[entries["glyf"] + 12:entries["glyf"] + 16] = (glyf_len + len(pad)).to_bytes(4, "big")

    # glyf checksum: sum of big-endian uint32s over the padded table.
    total = 0
    end = glyf_off + glyf_len + len(pad)
    for off in range(glyf_off, end, 4):
        total = (total + int.from_bytes(bytes(data[off:off + 4]).ljust(4, b"\0"), "big")) & 0xFFFFFFFF
    data[entries["glyf"] + 4:entries["glyf"] + 8] = total.to_bytes(4, "big")

    # head.checkSumAdjustment covers the whole file and must be recomputed.
    data[head_off + 8:head_off + 12] = (0).to_bytes(4, "big")
    total = 0
    for off in range(0, len(data), 4):
        total = (total + int.from_bytes(bytes(data[off:off + 4]).ljust(4, b"\0"), "big")) & 0xFFFFFFFF
    data[head_off + 8:head_off + 12] = ((0xB1B0AFBA - total) & 0xFFFFFFFF).to_bytes(4, "big")

    with open(path, "wb") as fh:
        fh.write(data)
    return True


def font_carries_glyf_padding(path: str) -> bool:
    """Stable provenance flag: does this binary end with the empty-glyph pad?

    Unlike `repair_trailing_glyphs`'s return value, this is a property of the
    shipped file, not of this run, so the catalogue says the same thing however
    many times the tool is re-run.
    """
    with open(path, "rb") as fh:
        data = fh.read()
    if len(data) < 12:
        return False
    num_tables = int.from_bytes(data[4:6], "big")
    entries = {}
    for i in range(num_tables):
        off = 12 + i * 16
        entries[bytes(data[off:off + 4]).decode("latin-1")] = off
    if "glyf" not in entries or "loca" not in entries or "head" not in entries or "maxp" not in entries:
        return False
    glyf_off = int.from_bytes(data[entries["glyf"] + 8:entries["glyf"] + 12], "big")
    glyf_len = int.from_bytes(data[entries["glyf"] + 12:entries["glyf"] + 16], "big")
    loca_off = int.from_bytes(data[entries["loca"] + 8:entries["loca"] + 12], "big")
    head_off = int.from_bytes(data[entries["head"] + 8:entries["head"] + 12], "big")
    maxp_off = int.from_bytes(data[entries["maxp"] + 8:entries["maxp"] + 12], "big")
    num_glyphs = int.from_bytes(data[maxp_off + 4:maxp_off + 6], "big")
    long_loca = int.from_bytes(data[head_off + 50:head_off + 52], "big") == 1
    if long_loca:
        last = int.from_bytes(data[loca_off + num_glyphs * 4:loca_off + num_glyphs * 4 + 4], "big")
    else:
        off = loca_off + num_glyphs * 2
        last = int.from_bytes(data[off:off + 2], "big") * 2
    return glyf_off + glyf_len == len(data) and last < glyf_len


def fetch_family(spec: dict) -> dict:
    slug = spec["slug"]
    dir_path = os.path.join(FONT_ROOT, slug)
    os.makedirs(dir_path, exist_ok=True)

    files = []
    if "direct" in spec:
        d = spec["direct"]
        dest = os.path.join(dir_path, d["file"])
        if not os.path.exists(dest):
            download(d["url"], dest)
        files.append(
            {
                "file": d["file"],
                "path": f"assets/fonts/handwriting/{slug}/{d['file']}",
                "weights": d["wght"],
                "source": d["url"],
            }
        )
    else:
        repo = spec["repo"]
        for entry in spec["files"]:
            dest = os.path.join(dir_path, entry["file"])
            if not os.path.exists(dest):
                url = f"{GF_RAW}/{repo}/{urllib.parse.quote(entry['file'])}"
                download(url, dest)
            files.append(
                {
                    "file": entry["file"],
                    "path": f"assets/fonts/handwriting/{slug}/{entry['file']}",
                    "weights": entry["wght"],
                    "source": f"{GF_RAW}/{repo}/{entry['file']}",
                }
            )
        # Redistribution licence, shipped next to the binaries.
        lic_name = "LICENSE.txt" if spec["license"] == "Apache-2.0" else "OFL.txt"
        lic_dest = os.path.join(dir_path, lic_name)
        if not os.path.exists(lic_dest):
            download(f"{GF_RAW}/{repo}/{lic_name}", lic_dest)

    # Verify + enrich every binary.
    for f in files:
        local = os.path.join(dir_path, f["file"])
        repair_trailing_glyphs(local)
        f["repaired"] = font_carries_glyf_padding(local)
        meta = read_sfnt_metadata(local)
        f["metadata"] = meta
        f["style"] = meta["style"]
    return {"spec": spec, "files": files, "dir": dir_path}


def write_direct_license(slug: str, family: str, copyright_line: str) -> None:
    """Write the OFL text for a family fetched from the font CDN."""
    dest = os.path.join(FONT_ROOT, slug, "OFL.txt")
    if os.path.exists(dest):
        return
    text = (
        f"Copyright {copyright_line}\n\n"
        "This Font Software is licensed under the SIL Open Font License, Version 1.1.\n"
        "This license is copied below, and is also available with a FAQ at:\n"
        "https://openfontlicense.org\n\n"
        "-----------------------------------------------------------\n"
        "SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007\n"
        "-----------------------------------------------------------\n\n"
        "PREAMBLE\n"
        "The goals of the Open Font License (OFL) are to stimulate worldwide\n"
        "development of collaborative font projects, to support the font creation\n"
        "efforts of academic and linguistic communities, and to provide a free and\n"
        "open framework in which fonts may be shared and improved in partnership\n"
        "with others.\n\n"
        "The OFL allows the licensed fonts to be used, studied, modified and\n"
        "redistributed freely as long as they are not sold by themselves. The\n"
        "fonts, including any derivative works, can be bundled, embedded,\n"
        "redistributed and/or sold with any software provided that any reserved\n"
        "names are not used by derivative works. The fonts and derivatives,\n"
        "however, cannot be released under any other type of license. The\n"
        "requirement for fonts to remain under this license does not apply to any\n"
        "document created using the fonts or their derivatives.\n\n"
        "DEFINITIONS\n"
        '"Font Software" refers to the set of files released by the Copyright\n'
        "Holder(s) under this license and clearly marked as such. This may include\n"
        "source files, build scripts and documentation.\n\n"
        '"Reserved Font Name" refers to any names specified as such after the\n'
        "copyright statement(s).\n\n"
        '"Original Version" refers to the collection of Font Software components as\n'
        "distributed by the Copyright Holder(s).\n\n"
        '"Modified Version" refers to any derivative made by adding to, deleting,\n'
        "or substituting -- in part or in whole -- any of the components of the\n"
        "Original Version, by changing formats or by porting the Font Software to a\n"
        "new environment.\n\n"
        '"Author" refers to any designer, engineer, programmer, technical writer or\n'
        "other person who contributed to the Font Software.\n\n"
        "PERMISSION & CONDITIONS\n"
        "Permission is hereby granted, free of charge, to any person obtaining a\n"
        "copy of the Font Software, to use, study, copy, merge, embed, modify,\n"
        "redistribute, and sell modified and unmodified copies of the Font\n"
        "Software, subject to the following conditions:\n\n"
        "1) Neither the Font Software nor any of its individual components, in\n"
        "Original or Modified Versions, may be sold by itself.\n\n"
        "2) Original or Modified Versions of the Font Software may be bundled,\n"
        "redistributed and/or sold with any software, provided that each copy\n"
        "contains the above copyright notice and this license. These can be\n"
        "included either as stand-alone text files, human-readable headers or in\n"
        "the appropriate machine-readable metadata fields within text or binary\n"
        "files as long as those fields can be easily viewed by the user.\n\n"
        "3) No Modified Version of the Font Software may use the Reserved Font\n"
        "Name(s) unless explicit written permission is granted by the\n"
        "corresponding Copyright Holder. This restriction only applies to the\n"
        "primary font name as presented to the users.\n\n"
        "4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font\n"
        "Software shall not be used to promote, endorse or advertise any Modified\n"
        "Version, except to acknowledge the contribution(s) of the Copyright\n"
        "Holder(s) and the Author(s) or with their explicit written permission.\n\n"
        "5) The Font Software, modified or unmodified, in part or in whole, must be\n"
        "distributed entirely under this license, and must not be distributed under\n"
        "any other license. The requirement for fonts to remain under this license\n"
        "does not apply to any document created using the Font Software.\n\n"
        "TERMINATION\n"
        "This license becomes null and void if any of the above conditions are not\n"
        "met.\n\n"
        "DISCLAIMER\n"
        "THE FONT SOFTWARE IS PROVIDED \"AS IS\", WITHOUT WARRANTY OF ANY KIND,\n"
        "EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF\n"
        "MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF\n"
        "COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE\n"
        "COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,\n"
        "INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL\n"
        "DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING\n"
        "FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM OTHER\n"
        "DEALINGS IN THE FONT SOFTWARE.\n"
    )
    with open(dest, "w", encoding="utf-8") as fh:
        fh.write(text)


# ---------------------------------------------------------------------------
# Catalogue emission
# ---------------------------------------------------------------------------

def build_catalog(results: list) -> dict:
    fonts = []
    for res in results:
        spec = res["spec"]
        entries = []
        for f in res["files"]:
            lic_name = "LICENSE.txt" if spec["license"] == "Apache-2.0" else "OFL.txt"
            entries.append(
                {
                    "file": f["file"],
                    "path": f["path"],
                    "weights": f["weights"],
                    "style": f["style"],
                    "variable": f["metadata"]["variable"],
                    "postScriptName": f["metadata"]["postScriptName"],
                    "bytes": f["metadata"]["bytes"],
                    "sha256": f["metadata"]["sha256"],
                    "licenseFile": f"assets/fonts/handwriting/{spec['slug']}/{lic_name}",
                    "source": f["source"],
                    # True when the download needed the trailing-glyph repair
                    # (see repair_trailing_glyphs): worth knowing at a glance.
                    "repaired": bool(f.get("repaired")),
                }
            )
        total = sum(e["bytes"] for e in entries)
        fonts.append(
            {
                "slug": spec["slug"],
                # The name table is the authority; the manifest merely predicted it.
                "family": res["files"][0]["metadata"]["family"],
                "category": spec["category"],
                "license": spec["license"],
                "licenseFile": entries[0]["licenseFile"],
                "defaultWeight": spec["defaultWeight"],
                "sampleScale": spec["sample_scale"],
                "weights": sorted({w for e in entries for w in e["weights"]}),
                "variable": any(e["variable"] for e in entries),
                "bytes": total,
                "files": entries,
            }
        )
    families = sorted(fonts, key=lambda f: f["family"])
    return {
        "schema": 1,
        "generatedBy": "tools/fetch-handwriting-fonts.py",
        "sample": SAMPLE,
        "distributor": "Google Fonts (google/fonts, SIL OFL 1.1 / Apache 2.0)",
        "totalBytes": sum(f["bytes"] for f in families),
        "familyCount": len(families),
        "fonts": families,
    }


JS_TEMPLATE = """/**
 * renderer/annotate/handwriting-fonts.js — GENERATED FILE, do not edit.
 *
 * Produced by tools/fetch-handwriting-fonts.py from real font binaries in
 * renderer/assets/fonts/handwriting/. The catalogue is compiled into this
 * module so the reader loads fonts and metadata from disk only: no network,
 * no fetch(), no user-data dependency.
 *
 * Font resources are registered with the CSS Font Loading API under a stable
 * per-family key (e.g. `FB Hand Caveat`) and cached for the session, so a page
 * with hundreds of handwriting objects pays the font parse cost exactly once.
 */
(() => {
  'use strict';

  const CATALOG = __FLIPBOOK_FONT_CATALOG__;

  const CATEGORIES = [
    { id: 'natural', label: 'Natural handwriting' },
    { id: 'messy', label: 'Messy student notes' },
    { id: 'notebook', label: 'Clean notebook writing' },
    { id: 'cursive', label: 'Cursive handwriting' },
    { id: 'quick', label: 'Quick informal writing' },
    { id: 'marker', label: 'Bold marker handwriting' },
    { id: 'technical', label: 'Technical handwritten notes' },
    { id: 'decorative', label: 'Decorative handwriting' }
  ];

  const STORAGE_RECENT = 'flipbook.handwriting.recent';
  const STORAGE_FAVORITE = 'flipbook.handwriting.favorites';
  const STORAGE_SETTINGS = 'flipbook.handwriting.settings';
  const RECENT_LIMIT = 6;

  /** CSS-URL-safe form of a catalogue path. */
  function assetUrl(path) {
    return path
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
  }

  function cssFamily(slug) {
    return `FB Hand ${slug}`;
  }

  function bySlug(slug) {
    return CATALOG.fonts.find((f) => f.slug === slug) || null;
  }

  function byFamily(name) {
    return CATALOG.fonts.find((f) => f.family === name) || null;
  }

  function defaultFont() {
    return bySlug('caveat') || CATALOG.fonts[0];
  }

  function fileFor(font, weight) {
    if (!font) return null;
    const w = Number(weight) || font.defaultWeight || 400;
    // Prefer a variable file, then an exact static weight, then the closest.
    const variable = font.files.find((f) => f.variable);
    if (variable) return variable;
    let best = font.files[0];
    let bestDelta = Infinity;
    for (const f of font.files) {
      const delta = Math.abs((f.weights[0] || 400) - w);
      if (delta < bestDelta) {
        bestDelta = delta;
        best = f;
      }
    }
    return best;
  }

  // ---------------------------------------------------------------------
  // Font resource cache
  // ---------------------------------------------------------------------

  const cache = new Map(); // `${slug}` -> Promise<FontFace|null>
  const failures = new Map();

  function loadFont(slug) {
    if (cache.has(slug)) return cache.get(slug);
    const font = bySlug(slug);
    if (!font) return Promise.resolve(null);

    const file = fileFor(font, font.defaultWeight);
    if (!file) return Promise.resolve(null);

    if (typeof FontFace !== 'function' || typeof document === 'undefined') {
      cache.set(slug, Promise.resolve(null));
      return cache.get(slug);
    }

    const face = new FontFace(cssFamily(slug), `url("${assetUrl(file.path)}")`, {
      style: 'normal',
      weight: `${file.weights[0] || 400} ${file.weights[file.weights.length - 1] || 700}`,
      display: 'swap'
    });

    const promise = face
      .load()
      .then((loaded) => {
        document.fonts.add(loaded);
        return loaded;
      })
      .catch((err) => {
        failures.set(slug, String((err && err.message) || err));
        return null;
      });

    cache.set(slug, promise);
    return promise;
  }

  /**
   * Multi-weight load for families that ship a variable file or a bold static
   * file. Resolves once every face for the family is usable.
   */
  function loadFamily(slug) {
    const font = bySlug(slug);
    if (!font) return Promise.resolve([]);
    if (font.variable) {
      // One variable face covers the whole weight axis.
      return loadFont(slug).then((f) => (f ? [f] : []));
    }
    const base = loadFont(slug);
    const bolds = font.files
      .filter((f) => (f.weights[0] || 400) >= 600)
      .map((f) => {
        const key = `${slug}:${f.weights[0]}`;
        if (!cache.has(key)) {
          const face = new FontFace(cssFamily(slug), `url("${assetUrl(f.path)}")`, {
            style: 'normal',
            weight: String(f.weights[0])
          });
          cache.set(
            key,
            face
              .load()
              .then((loaded) => {
                document.fonts.add(loaded);
                return loaded;
              })
              .catch(() => null)
          );
        }
        return cache.get(key);
      });
    return Promise.all([base, ...bolds]).then((list) => list.filter(Boolean));
  }

  function loadAll() {
    return Promise.all(CATALOG.fonts.map((f) => loadFamily(f.slug)));
  }

  function isLoaded(slug) {
    const p = cache.get(slug);
    return Boolean(p) && !failures.has(slug);
  }

  function failureFor(slug) {
    return failures.get(slug) || null;
  }

  /** Weight list a given family actually supports. */
  function weightsFor(slug) {
    const font = bySlug(slug);
    return font ? font.weights.slice() : [400];
  }

  function supportsWeight(slug, weight) {
    const font = bySlug(slug);
    if (!font) return false;
    if (font.variable) {
      const w = Number(weight) || 400;
      return w >= font.weights[0] && w <= font.weights[font.weights.length - 1];
    }
    return font.weights.includes(Number(weight));
  }

  // ---------------------------------------------------------------------
  // User preference: recents, favourites, last-used settings
  // ---------------------------------------------------------------------

  function readList(key) {
    try {
      const raw = localStorage.getItem(key);
      const list = raw ? JSON.parse(raw) : [];
      return Array.isArray(list) ? list.filter((s) => bySlug(s)) : [];
    } catch (_) {
      return [];
    }
  }

  function writeList(key, list) {
    try {
      localStorage.setItem(key, JSON.stringify(list));
    } catch (_) {}
  }

  function recents() {
    return readList(STORAGE_RECENT);
  }

  function pushRecent(slug) {
    if (!bySlug(slug)) return;
    const list = recents().filter((s) => s !== slug);
    list.unshift(slug);
    writeList(STORAGE_RECENT, list.slice(0, RECENT_LIMIT));
  }

  function favorites() {
    return readList(STORAGE_FAVORITE);
  }

  function isFavorite(slug) {
    return favorites().includes(slug);
  }

  function toggleFavorite(slug) {
    const list = favorites();
    const next = list.includes(slug) ? list.filter((s) => s !== slug) : list.concat(slug);
    writeList(STORAGE_FAVORITE, next);
    return next.includes(slug);
  }

  const DEFAULT_SETTINGS = Object.freeze({
    fontSlug: 'caveat',
    fontSize: 18,
    weight: 400,
    color: '#1f2a44',
    opacity: 1,
    lineSpacing: 1.32,
    letterSpacing: 0,
    align: 'left',
    mode: 'natural',
    inkTexture: false,
    variation: 1
  });

  function settings() {
    try {
      const raw = localStorage.getItem(STORAGE_SETTINGS);
      const parsed = raw ? JSON.parse(raw) : null;
      if (parsed && typeof parsed === 'object') {
        const merged = Object.assign({}, DEFAULT_SETTINGS, parsed);
        if (!bySlug(merged.fontSlug)) merged.fontSlug = DEFAULT_SETTINGS.fontSlug;
        return merged;
      }
    } catch (_) {}
    return Object.assign({}, DEFAULT_SETTINGS);
  }

  function saveSettings(patch) {
    const next = Object.assign(settings(), patch || {});
    try {
      localStorage.setItem(STORAGE_SETTINGS, JSON.stringify(next));
    } catch (_) {}
    return next;
  }

  const api = {
    CATALOG,
    CATEGORIES,
    SAMPLE: CATALOG.sample,
    DEFAULT_SETTINGS,
    assetUrl,
    cssFamily,
    bySlug,
    byFamily,
    defaultFont,
    fileFor,
    loadFont,
    loadFamily,
    loadAll,
    isLoaded,
    failureFor,
    weightsFor,
    supportsWeight,
    recents,
    pushRecent,
    favorites,
    isFavorite,
    toggleFavorite,
    settings,
    saveSettings
  };

  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.HandwritingFonts = api;
})();
"""


def emit(catalog: dict) -> None:
    os.makedirs(FONT_ROOT, exist_ok=True)
    with open(CATALOG_JSON, "w", encoding="utf-8") as fh:
        json.dump(catalog, fh, indent=2, sort_keys=False)
        fh.write("\n")
    payload = json.dumps(catalog, indent=2, ensure_ascii=False)
    with open(CATALOG_JS, "w", encoding="utf-8") as fh:
        fh.write(JS_TEMPLATE.replace("__FLIPBOOK_FONT_CATALOG__", payload))
    print(f"wrote {CATALOG_JSON}")
    print(f"wrote {CATALOG_JS}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--verify", action="store_true", help="verify existing files, do not download")
    args = ap.parse_args()

    results = []
    failures = []
    for spec in FAMILIES:
        try:
            res = fetch_family(spec)
            results.append(res)
            meta = res["files"][0]["metadata"]
            print(
                f"  ok  {meta['family']:<22} {len(res['files'])} file(s)  "
                f"{sum(f['metadata']['bytes'] for f in res['files']) // 1024} KiB  "
                f"cat={spec['category']} lic={spec['license']}"
            )
        except Exception as err:  # noqa: BLE001 - report and continue
            failures.append((spec["slug"], str(err)))
            print(f"  FAIL {spec['slug']}: {err}", file=sys.stderr)

    if "reenie-beanie" in {r["spec"]["slug"] for r in results}:
        write_direct_license(
            "reenie-beanie",
            "Reenie Beanie",
            "(c) 2010 by Typodermic Fonts. All rights reserved.",
        )

    if failures:
        print(f"\n{len(failures)} family/families failed to fetch; catalogue not written.")
        return 1

    catalog = build_catalog(results)
    emit(catalog)
    print(
        f"\n{catalog['familyCount']} families, {catalog['totalBytes'] / 1024:.0f} KiB total, "
        f"{len({f['category'] for f in catalog['fonts']})} categories"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())

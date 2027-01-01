#!/usr/bin/env python3
"""Index Kinh Bản Duyên Word files, including VNI-font Vietnamese."""
import argparse
import gzip
import json
import re
import struct
import unicodedata
from bisect import bisect_right
from collections import Counter, defaultdict
from pathlib import Path
from tempfile import NamedTemporaryFile
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from build_aqds_search import sentences, words
from build_kdbt_search import read_book

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "daitangkinh.org/KBD/KhaiThi"
WORD_TAG = re.compile(r"^(?:BD\d+)$", re.I)
SECTION_HEADING = re.compile(r"^(?:số\s+\d+|quyển\s+\w+|phẩm\s+\d+|\d{1,3}\s*[-.]\s*(?:truyện|chuyện)\b)", re.I)
ODD_HEADER = re.compile(r"SỐ\s+\d+\s*[-–—]\s*.+\s+(\d+)")
EVEN_HEADER = re.compile(r"(\d+|[IVXL]+)\s+BỘ BẢN DUYÊN\s+[123]")
UNICODE_VIETNAMESE = re.compile(r"[ĂăĐđĨĩŨũƠơƯưẠ-ỹ]")
VNI = {"ñ": "đ", "ô": "ơ", "ö": "ư"}
TONES = "\u0301\u0300\u0309\u0303\u0323"
for base, tone_keys in {
    "a": "ùøûõï", "e": "ùøûõï", "i": "ùøûõï", "o": "ùøûõï", "u": "ùøûõï", "y": "ùøûõï",
    "ô": "ùøûõï", "ö": "ùøûõï", "aâ": "áàåãä", "aê": "éèúüë", "eâ": "áàåãä", "oâ": "áàåãä"
}.items():
    vowel = {"ô": "ơ", "ö": "ư", "aâ": "â", "aê": "ă", "eâ": "ê", "oâ": "ô"}.get(base, base)
    if len(base) > 1:
        VNI[base] = vowel
    for key, tone in zip(tone_keys, TONES):
        encoded = base + key if len(base) == 1 else base[0] + key
        VNI[encoded] = vowel + tone

# VNI maps several accented i and y characters directly.
VNI.update({"ì": "ì", "í": "í", "æ": "ỉ", "ó": "ĩ", "ò": "ị", "î": "ỵ"})
VNI_FORMS = {}
for encoded, decoded in VNI.items():
    VNI_FORMS[encoded] = decoded
    VNI_FORMS[encoded.upper()] = decoded.upper()
    if len(encoded) > 1:
        VNI_FORMS[encoded[0].upper() + encoded[1:]] = decoded.upper()
        VNI_FORMS[encoded[0] + encoded[1:].upper()] = decoded
VNI_FORM = re.compile("|".join(re.escape(key) for key in sorted(VNI_FORMS, key=len, reverse=True)))
VNI_EVIDENCE = re.compile("|".join(re.escape(key) for key in VNI_FORMS if len(key) > 1) + "|[ñÑöÖÆæ]")


def decode_vni(text, document_vni):
    # Unicode sequences such as oá in thoát also match legacy VNI codes.
    if not document_vni:
        return unicodedata.normalize("NFC", text)
    if UNICODE_VIETNAMESE.search(text):
        # Keep Unicode words intact even in paragraphs containing a VNI run.
        text = re.sub(r"[^\W\d_]+", lambda m: VNI_FORM.sub(lambda t: VNI_FORMS[t[0]], m[0])
                      if VNI_EVIDENCE.search(m[0]) and not UNICODE_VIETNAMESE.search(m[0]) else m[0], text)
    else:
        text = VNI_FORM.sub(lambda m: VNI_FORMS[m[0]], text)
    return unicodedata.normalize("NFC", text)


def read_legacy_doc(path):
    try:
        import olefile
    except ImportError as error:
        raise SystemExit("Install python3-olefile or olefile to index legacy .doc files.") from error

    def u16(data, offset):
        return struct.unpack_from("<H", data, offset)[0]

    def u32(data, offset):
        return struct.unpack_from("<I", data, offset)[0]

    with olefile.OleFileIO(str(path)) as doc:
        main = doc.openstream("WordDocument").read()
        if u16(main, 0) != 0xA5EC or u16(main, 10) & 0x0100:
            raise ValueError(f"Unsupported or encrypted Word file: {path}")
        table = doc.openstream("1Table" if u16(main, 10) & 0x0200 else "0Table").read()
    long_fields = 34 + 2 * u16(main, 32)
    body_length = u32(main, long_fields + 14)
    field_pairs = long_fields + 2 + 4 * u16(main, long_fields)
    clx_offset, clx_size = struct.unpack_from("<II", main, field_pairs + 2 + 8 * 33)
    clx = table[clx_offset:clx_offset + clx_size]
    offset = 0
    while clx[offset] == 1:
        offset += 3 + u16(clx, offset + 1)
    if clx[offset] != 2:
        raise ValueError(f"Missing Word text table: {path}")
    pieces = clx[offset + 5:offset + 5 + u32(clx, offset + 1)]
    count = (len(pieces) - 4) // 12
    chunks = []
    for i in range(count):
        start, end = struct.unpack_from("<II", pieces, 4 * i)
        size = min(body_length, end) - start
        if size <= 0:
            break
        location = u32(pieces, 4 * (count + 1) + 8 * i + 2)
        if location & 0x40000000:
            location = (location & 0x3fffffff) // 2
            chunks.append(main[location:location + size].decode("cp1252", errors="replace"))
        else:
            chunks.append(main[location:location + 2 * size].decode("utf-16le", errors="replace"))

    # Hide field instructions and the generated table of contents.
    fields = []
    visible = []
    instruction = ""
    for chunk in re.split(r"([\x13\x14\x15])", "".join(chunks)):
        if chunk == "\x13":
            fields.append(False)
            instruction = ""
        elif chunk == "\x14" and fields:
            if not instruction.lstrip().upper().startswith("TOC "):
                fields[-1] = True
        elif chunk == "\x15" and fields:
            fields.pop()
        elif fields and not fields[-1]:
            instruction = chunk
        elif all(fields):
            visible.append(chunk)
    text = re.sub(r"[\x00-\x06\x08\x0e-\x1f]", "", "".join(visible))
    return [(p, 0, [], False, None) for p in re.split(r"[\r\x07\x0c]", text) if p.strip()]


def load_word(path):
    if path.suffix.lower() == ".doc":
        return read_legacy_doc(path), False
    _, paragraphs = read_book(path)
    with ZipFile(path) as archive:
        app = ET.fromstring(archive.read("docProps/app.xml")) if "docProps/app.xml" in archive.namelist() else None
    pages = app.findtext("{*}Pages") if app is not None else None
    last_group = max((start + len(breaks) for _, start, breaks, _, _ in paragraphs), default=-1)
    chars = sum(len(text) for text, *_ in paragraphs)
    saved_pages = bool(pages and pages.isdigit() and int(pages) == last_group + 1
                       and (last_group > 0 or chars <= 3200))
    return paragraphs, saved_pages


def build(source):
    files, sections, rows = [], [], []
    postings = defaultdict(list)
    formats = Counter()
    page_links = []
    for path in sorted(source.rglob("*")):
        if not path.is_file() or path.name.startswith("~$") or path.suffix.lower() not in {".doc", ".docx"}:
            continue
        relative = path.relative_to(source)
        if len(relative.parts) < 2 or not WORD_TAG.fullmatch(relative.parts[0]):
            continue
        paragraphs, saved_pages = load_word(path)
        sample = " ".join(p[0] for p in paragraphs)[:80000]
        legacy = bool(VNI_EVIDENCE.search(sample)) and len(VNI_EVIDENCE.findall(sample)) > len(UNICODE_VIETNAMESE.findall(sample))
        formats["VNI" if legacy else "Unicode"] += 1
        formats["saved pages"] += saved_pages
        files.append(relative.as_posix())
        printed_volume = path.name in {"T010-uni-banduyen1.docx", "T011-uni-banduyen2.docx", "T012-uni-banduyen3.docx"}
        printed_page = None
        old_page = None
        headings = {}
        section = None
        for raw, group, breaks, is_toc, heading in paragraphs:
            if is_toc:
                continue
            boundaries = [0, *breaks, len(raw)]
            decoded = [decode_vni(raw[a:b], legacy) for a, b in zip(boundaries, boundaries[1:])]
            offsets = []
            length = 0
            for chunk in decoded[:-1]:
                length += len(chunk)
                offsets.append(length)
            paragraph = "".join(decoded)
            lead = len(paragraph) - len(paragraph.lstrip())
            paragraph = paragraph.strip()
            if not words(paragraph):
                continue

            label = " ".join(paragraph.split())
            if printed_volume:
                odd = ODD_HEADER.fullmatch(label)
                even = EVEN_HEADER.fullmatch(label)
                if odd or even:
                    number = (odd or even).group(1)
                    printed_page = int(number) if number.isdecimal() else None
                    # Old links count the odd header as row zero and the even header as a body row.
                    if odd:
                        old_page = [len(files) - 1, label, len(rows), []]
                        page_links.append(old_page)
                    elif old_page is not None:
                        old_page[3].append(len(rows) - old_page[2] + 1 + len(old_page[3]))
                    continue

            def page_at(position):
                if printed_page is not None:
                    return printed_page
                return 1 + group + bisect_right(offsets, lead + position) if saved_pages else None

            if heading is None and len(label) <= 180:
                match = SECTION_HEADING.match(label)
                if match:
                    heading = 2 if re.match(r"phẩm|\d", label, re.I) else 1
            if heading is not None:
                old_page = None
                headings = {level: value for level, value in headings.items() if level < heading}
                headings[heading] = label
                section = None
            if section is None:
                section = [len(files) - 1, headings[max(headings)] if headings else path.stem, page_at(0), [],
                           [*relative.parts[:-1], path.stem, *headings.values()]]
                sections.append(section)
            paragraph_id = len(section[3])
            section[3].append([paragraph, page_at(0), page_at(len(paragraph) - 1)])
            for offset, sentence in ([(0, paragraph)] if heading is not None else sentences(paragraph)):
                clean = " ".join(sentence.split())
                keys = set(words(clean))
                if not keys:
                    continue
                start = paragraph.index(sentence, offset)
                end = start + len(sentence)
                for word in keys:
                    postings[word].append(len(rows))
                utf16_start = len(paragraph[:start].encode("utf-16-le")) // 2
                utf16_end = utf16_start + len(sentence.encode("utf-16-le")) // 2
                rows.append([len(sections) - 1, clean, page_at(start),
                             [paragraph_id, utf16_start, utf16_end, page_at(end - 1)]])
    if not rows:
        raise SystemExit(f"No searchable Word text found in {source}")
    print(f"{len(files):,} files, {len(rows):,} entries, {dict(formats)}")
    return {"pageLinks": page_links, "files": files, "sections": sections, "rows": rows, "postings": dict(sorted(postings.items()))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=SOURCE)
    parser.add_argument("--output", type=Path, default=SOURCE / "kbd-search.json.gz")
    args = parser.parse_args()
    with NamedTemporaryFile(dir=args.output.parent, delete=False) as handle:
        output = Path(handle.name)
    try:
        data = json.dumps(build(args.source), ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        output.write_bytes(gzip.compress(data, compresslevel=6, mtime=0))
        output.chmod(0o644)
        output.replace(args.output)
    finally:
        output.unlink(missing_ok=True)


if __name__ == "__main__":
    main()

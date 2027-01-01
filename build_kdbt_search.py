#!/usr/bin/env python3
"""Build the Kinh Đại Bảo Tích excerpt index from DOCX and matching Word PDFs."""
import argparse
import gzip
import json
import re
import tempfile
import unicodedata
from bisect import bisect_right
from collections import Counter, defaultdict
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from build_aqds_search import RenderedPages, sentences, words

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "daitangkinh.org/KDBT/KhaiThiChoPT"
OUTPUT = SOURCE / "kdbt-search.json.gz"


def accepted_elements(element, w):
    if element.tag in {w + name for name in ("del", "moveFrom", "delText", "pPrChange", "rPrChange", "sectPrChange")}:
        return
    yield element
    for child in element:
        yield from accepted_elements(child, w)


def read_book(path):
    with ZipFile(path) as archive:
        document = ET.fromstring(archive.read("word/document.xml"))
        core = ET.fromstring(archive.read("docProps/core.xml")) if "docProps/core.xml" in archive.namelist() else None
        style_xml = ET.fromstring(archive.read("word/styles.xml")) if "word/styles.xml" in archive.namelist() else ()
    w = document.tag.split("}")[0] + "}"
    styles = {style.get(w + "styleId"): style for style in style_xml}
    title = core.findtext("{http://purl.org/dc/elements/1.1/}title") if core is not None else None
    book_title = unicodedata.normalize("NFC", title.strip() if title and title.strip() else path.stem.replace("_", " "))
    group = 0
    paragraphs = []
    join_next = False

    def val(element, prop):
        node = element.find("/".join(w + name for name in prop.split("/")))
        return node.get(w + "val") if node is not None else None

    for p in document.find(w + "body").iter(w + "p"):
        parts = []
        breaks = []
        length = 0
        start_group = group
        if p.find(f"{w}pPr/{w}pageBreakBefore") is not None and val(p, "pPr/pageBreakBefore") not in {"0", "false", "off"}:
            group += 1
            start_group = group
        for node in accepted_elements(p, w):
            if node.tag == w + "lastRenderedPageBreak" or (
                node.tag == w + "br" and node.get(w + "type") == "page"
            ):
                group += 1
                breaks.append(length)
            elif node.tag == w + "t" and node.text:
                parts.append(node.text)
                length += len(node.text)
            elif node.tag in {w + "br", w + "cr", w + "tab"}:
                parts.append("\n" if node.tag != w + "tab" else "\t")
                length += 1
        raw = "".join(parts)
        if p.find(f"{w}pPr/{w}sectPr") is not None:
            group += 1
        deleted_mark = p.find(f"{w}pPr/{w}rPr/{w}del") is not None
        if not raw.strip() and not join_next:
            continue
        style = val(p, "pPr/pStyle") or ""
        level = val(p, "pPr/outlineLvl")
        style_id = style
        seen = set()
        while level is None and style_id and style_id not in seen:
            seen.add(style_id)
            heading = re.fullmatch(r"Heading([1-9])", style_id)
            if heading:
                level = str(int(heading[1]) - 1)
                break
            definition = styles.get(style_id)
            if definition is None:
                break
            level = val(definition, "pPr/outlineLvl")
            style_id = val(definition, "basedOn")
        heading_level = int(level) + 1 if level in {str(i) for i in range(9)} else None
        if join_next:
            previous, first_group, prior_breaks, _, _ = paragraphs.pop()
            undisplayed = start_group - first_group - len(prior_breaks)
            breaks = prior_breaks + [len(previous)] * undisplayed + [len(previous) + offset for offset in breaks]
            raw = previous + raw
            start_group = first_group
        if raw.strip():
            paragraphs.append((raw, start_group, breaks, style.startswith("TOC"), heading_level))
        join_next = deleted_mark and bool(raw.strip())
    return book_title, paragraphs


def page_groups(paragraphs, pdf):
    probes = []
    groups = []
    current_group = None
    short_fragments = []

    def flush_short():
        if short_fragments:
            fragment = " ".join(short_fragments)
            if len(words(fragment)) >= 5:
                probes.append(fragment)
                groups.append(current_group)
            short_fragments.clear()

    for raw, start_group, breaks, _, _ in paragraphs:
        boundaries = [0, *breaks, len(raw)]
        for i, (start, end) in enumerate(zip(boundaries, boundaries[1:])):
            group = start_group + i
            if group != current_group:
                flush_short()
                current_group = group
            for _, fragment in sentences(raw[start:end]):
                if len(words(fragment)) >= 5:
                    flush_short()
                    probes.append(fragment)
                    groups.append(group)
                else:
                    short_fragments.append(fragment)
                    if len(words(" ".join(short_fragments))) >= 10:
                        flush_short()
    flush_short()
    pages = RenderedPages(pdf).locate_all(probes)
    evidence = defaultdict(Counter)
    for group, page in zip(groups, pages):
        if isinstance(page, int):
            evidence[group][page] += 1
    mapped = {group: counts.most_common(1)[0][0] for group, counts in evidence.items()
              if len(counts) == 1 or counts.most_common(2)[0][1] > counts.most_common(2)[1][1]}
    return mapped


def build(source, pdf_dir):
    index = {"files": [], "sections": [], "rows": [], "postings": defaultdict(list)}
    files, sections, rows, postings = (index[key] for key in index)
    paths = sorted(p for p in source.rglob("*") if p.is_file() and p.suffix.lower() == ".docx"
                   and not p.name.startswith("~$"))
    if not paths:
        raise SystemExit(f"No DOCX files found in {source}")
    for path in paths:
        relative = path.relative_to(source)
        sibling_pdf = path.with_suffix(".pdf")
        exported_pdf = (pdf_dir / relative).with_suffix(".pdf") if pdf_dir else sibling_pdf
        pdf = exported_pdf if exported_pdf.is_file() else sibling_pdf
        if not pdf.is_file():
            raise SystemExit(f"Missing Word PDF export for {relative}. Pass its folder with --pdf-dir.")
        title, paragraphs = read_book(path)
        mapped = page_groups(paragraphs, pdf)
        known_groups = sorted(mapped)
        files.append(relative.as_posix())
        headings = {}
        section = None
        file_first_row = len(rows)
        for raw, start_group, breaks, is_toc, level in paragraphs:
            if is_toc:
                continue
            lead = len(raw) - len(raw.lstrip())
            paragraph = raw.strip()

            def page_at(position):
                group = start_group + bisect_right(breaks, position)
                if group in mapped:
                    return mapped[group]
                after = bisect_right(known_groups, group)
                if 0 < after < len(known_groups):
                    left, right = mapped[known_groups[after - 1]], mapped[known_groups[after]]
                    if left == right:
                        return left
                return None

            if level is not None:
                heading = " ".join(paragraph.split())
                headings = {depth: value for depth, value in headings.items() if depth < level}
                headings[level] = heading
                section = None
            if section is None:
                label = headings[max(headings)] if headings else "Đầu tài liệu"
                section = [len(files) - 1, label, page_at(lead), [],
                           [title, headings.get(1), headings.get(2)]]
                sections.append(section)

            paragraph_id = len(section[3])
            section[3].append([paragraph, page_at(lead), page_at(lead + len(paragraph) - 1)])
            segments = [(0, paragraph)] if level is not None else sentences(paragraph)
            for offset, sentence in segments:
                start = paragraph.index(sentence, offset)
                end = start + len(sentence)
                clean = " ".join(sentence.split())
                normalized = set(words(clean))
                if not normalized:
                    continue
                for word in normalized:
                    postings[word].append(len(rows))
                # JavaScript slices use UTF-16 code units.
                utf16_start = len(paragraph[:start].encode("utf-16-le")) // 2
                utf16_end = utf16_start + len(sentence.encode("utf-16-le")) // 2
                rows.append([len(sections) - 1, clean, page_at(lead + start),
                             [paragraph_id, utf16_start, utf16_end, page_at(lead + end - 1)]])
        book_rows = rows[file_first_row:]
        missing = sum(row[2] is None or row[3][3] is None for row in book_rows)
        print(f"{relative}: {len(book_rows):,} entries, {missing:,} with an unconfirmed page boundary")
    index["postings"] = dict(sorted(postings.items()))
    return index


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=SOURCE)
    parser.add_argument("--pdf-dir", type=Path, default=ROOT / "doc/DBT_DT")
    parser.add_argument("--output", type=Path, default=OUTPUT)
    args = parser.parse_args()
    index = build(args.source, args.pdf_dir)
    encoded = json.dumps(index, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    with tempfile.NamedTemporaryFile(dir=args.output.parent, delete=False) as output:
        temporary = Path(output.name)
    try:
        temporary.write_bytes(gzip.compress(encoded, compresslevel=6, mtime=0))
        temporary.chmod(0o644)
        temporary.replace(args.output)
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    main()

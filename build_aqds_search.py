#!/usr/bin/env python3
"""Build the static sentence index used by AQDSpostershow.html."""
import argparse
import gzip
import json
import re
import subprocess
import tempfile
import unicodedata
from bisect import bisect_left, bisect_right
from collections import defaultdict
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent
SENTENCE_END = re.compile(r"""[.!?…]+['"”’»)\]]*(?:\s+|$)""")
CONTENTS_ENTRY = re.compile(r"(?:[.…]{2,}|…|\t)\s*\d+\s*$")
HEADING_LEVELS = frozenset("012345678")
NUMBERED_HEADING = re.compile(r"^(?:\d+|[IVXLCDM]+)\.\s+\D")
CHAPTER_HEADING = re.compile(r"^(?:[IVXLCDM]+\.\s|quyển\s)", re.IGNORECASE)


def words(text):
    folded = unicodedata.normalize("NFD", text.lower()).replace("đ", "d")
    folded = "".join(char for char in folded if not unicodedata.category(char).startswith("M"))
    return "".join(char if char.isalnum() else " " for char in folded).split()


def sentences(text):
    start = 0
    for end in SENTENCE_END.finditer(text):
        fragment = text[start:end.end()].strip()
        if re.fullmatch(r"(?:\d+|[IVXLCDM]+|[A-Z])\.", fragment):
            continue
        following = text[end.end():].lstrip("(“‘")
        if end.group().strip() in {".", "…", "..."} and following[:1].islower():
            continue
        if fragment:
            yield start, fragment
        start = end.end()
    if text[start:].strip():
        yield start, text[start:].strip()


def read_document(path):
    with ZipFile(path) as archive:
        document = ET.fromstring(archive.read("word/document.xml"))
        styles = ET.fromstring(archive.read("word/styles.xml")) if "word/styles.xml" in archive.namelist() else None
    w = document.tag.split("}")[0] + "}"
    style_data = {style.get(w + "styleId"): style for style in styles or ()}

    def value(element, property_path):
        node = element.find("/".join(w + part for part in property_path.split("/")))
        return node.get(w + "val") if node is not None else None

    def heading_style(style_id):
        seen = set()
        while style_id and style_id not in seen:
            if re.fullmatch(r"Heading[1-9]", style_id):
                return True
            seen.add(style_id)
            style = style_data.get(style_id)
            if style is None:
                break
            outline = value(style, "pPr/outlineLvl")
            if outline is not None:
                return outline in HEADING_LEVELS
            style_id = value(style, "basedOn")
        return False

    body = document.find(w + "body")
    rendered_breaks = sum(1 for _ in body.iter(w + "lastRenderedPageBreak"))
    text_nodes = sum(1 for _ in body.iter(w + "t"))
    # Some volumes retain only a handful of rendered breaks in thousands of runs.
    has_saved_pages = rendered_breaks > 0 and rendered_breaks * 500 >= text_nodes
    page = 1
    break_pending = False
    in_numbered_section = False
    for paragraph in body.iter(w + "p"):
        parts = []
        offsets = []
        length = 0
        starting_page = page
        for node in paragraph.iter():
            if node.tag == w + "lastRenderedPageBreak" or (
                node.tag == w + "br" and node.get(w + "type") == "page"
            ):
                # Word may store both an explicit break and its rendered marker.
                if not break_pending:
                    page += 1
                    offsets.append(length)
                break_pending = True
            elif node.tag == w + "t" and node.text:
                parts.append(node.text)
                length += len(node.text)
                if node.text.strip():
                    break_pending = False
            elif node.tag in {w + "br", w + "cr", w + "tab"}:
                parts.append("\t" if node.tag == w + "tab" else "\n")
                length += 1
        raw = "".join(parts)
        text = " ".join(raw.split())
        style = value(paragraph, "pPr/pStyle") or ""
        if not text or style.startswith("TOC") or CONTENTS_ENTRY.search(raw):
            continue

        def page_at(offset):
            if not has_saved_pages:
                return None
            while offset < len(raw) and raw[offset].isspace():
                offset += 1
            return starting_page + bisect_right(offsets, offset)

        outline = value(paragraph, "pPr/outlineLvl")
        heading = heading_style(style) if outline is None else outline in HEADING_LEVELS
        numbered = bool(NUMBERED_HEADING.match(text))
        # Several volumes use bold numbered titles without a Word heading style.
        if numbered:
            runs = (run for run in paragraph.iter(w + "r")
                    if any((node.text or "").strip() for node in run.iter(w + "t")))
            first_run = next(runs, None)
            if first_run is not None:
                bold = first_run.find(f"{w}rPr/{w}b")
                heading |= bold is not None and bold.get(w + "val") not in {"0", "false", "off"}
        heading |= path.stem == "tuc_bien_quyen_1" and style == "Style2"
        if len(text) > 300:
            heading = False
        if heading and in_numbered_section and not numbered and not CHAPTER_HEADING.match(text):
            # Internal headings and signatures belong to the enclosing numbered letter.
            heading = False
        if heading:
            in_numbered_section = numbered and not CHAPTER_HEADING.match(text)
        matches = [(page_at(0), text)] if heading else [
            (page_at(offset), " ".join(sentence.split())) for offset, sentence in sentences(raw)
        ]
        yield text if heading else None, page_at(0), raw.strip(), matches


class RenderedPages:
    """Locate consecutive DOCX text in a PDF rendered with the Word page layout."""

    def __init__(self, pdf):
        output = subprocess.check_output(["pdftotext", "-enc", "UTF-8", str(pdf), "-"], text=True, encoding="utf-8")
        self.tokens = []
        self.page_starts = []
        self.positions = defaultdict(list)
        for page in output.split("\f"):
            self.page_starts.append(len(self.tokens))
            page_tokens = words(page)
            for index, token in enumerate(page_tokens, len(self.tokens)):
                self.positions[token].append(index)
            self.tokens.extend(page_tokens)

    def candidates(self, tokens, start, end):
        if not tokens:
            return
        size = min(7, len(tokens))
        positions = self.positions[tokens[0]]
        for i in range(bisect_left(positions, start), bisect_left(positions, end)):
            position = positions[i]
            if self.tokens[position:position + size] == tokens[:size]:
                yield position

    def locate_all(self, texts):
        token_rows = [words(text) for text in texts]
        # Find unambiguous text anchors, then retain the longest run in document order.
        signatures = {tuple(tokens[:9]): None for tokens in token_rows if len(tokens) >= 9}
        for position in range(len(self.tokens) - 8):
            signature = tuple(self.tokens[position:position + 9])
            if signature in signatures:
                signatures[signature] = position if signatures[signature] is None else -1
        tails = []
        tail_rows = []
        predecessors = {}
        for row, tokens in enumerate(token_rows):
            position = signatures.get(tuple(tokens[:9]))
            if position is None or position < 0:
                continue
            rank = bisect_left(tails, position)
            predecessors[row] = (position, tail_rows[rank - 1] if rank else None)
            if rank == len(tails):
                tails.append(position)
                tail_rows.append(row)
            else:
                tails[rank] = position
                tail_rows[rank] = row
        anchors = {}
        row = tail_rows[-1] if tail_rows else None
        while row is not None:
            position, previous = predecessors[row]
            anchors[row] = position
            row = previous

        pages = [None] * len(texts)
        if not anchors:
            return pages
        last_row, cursor = -1, 0
        for next_row in sorted(anchors) + [len(texts)]:
            stop = anchors.get(next_row, len(self.tokens))
            for row in range(last_row + 1, next_row):
                tokens = token_rows[row]
                remaining_words = sum(map(len, token_rows[row:next_row])) if next_row - row < 12 else None
                limit = stop if remaining_words is None else min(stop, cursor + max(180, remaining_words * 2))
                position = next(self.candidates(tokens, cursor, limit), None)
                if position is not None:
                    pages[row] = bisect_right(self.page_starts, position)
                    cursor = position + min(7, len(tokens))
            if next_row < len(texts):
                pages[next_row] = bisect_right(self.page_starts, stop)
            last_row, cursor = next_row, stop + 9

        # A gap can be narrowed to the rendered pages on either side.
        previous_page = None
        pending = []
        for row, page in enumerate(pages):
            if page is None:
                pending.append(row)
            else:
                if previous_page is not None:
                    for missing in pending:
                        pages[missing] = page if previous_page == page else [previous_page, page]
                previous_page = page
                pending.clear()
        return pages


def build(source, word_pdfs):
    files = []
    sections = []
    rows = []
    postings = defaultdict(list)
    documents = sorted(path for path in source.rglob("*")
                       if path.is_file() and path.suffix.lower() == ".docx"
                       and not path.name.startswith("~$"))
    if not documents:
        raise SystemExit(f"No DOCX files found in {source}")
    for path in documents:
        files.append(path.relative_to(source).as_posix())
        pdf = word_pdfs.get(files[-1])
        rendered = RenderedPages(pdf) if pdf else None
        first_file_row = len(rows)
        section_start_rows = []
        section = None
        for heading, page, paragraph, matches in read_document(path):
            if heading is not None or section is None:
                section = [len(files) - 1, heading or "Đầu tài liệu", page, []]
                sections.append(section)
                section_start_rows.append((section, len(rows)))
            section[3].append(paragraph)
            for sentence_page, sentence in matches:
                for word in set(words(sentence)):
                    postings[word].append(len(rows))
                rows.append([len(sections) - 1, sentence, sentence_page])

        if rendered:
            pages = rendered.locate_all([row[1] for row in rows[first_file_row:]])
            for row, page in zip(rows[first_file_row:], pages):
                row[2] = page
            for section, start in section_start_rows:
                section[2] = rows[start][2]
    return {"files": files, "sections": sections, "rows": rows, "postings": dict(sorted(postings.items()))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, default=ROOT / "doc/AQDS/KhaiThi")
    parser.add_argument("--output", type=Path, default=ROOT / "doc/AQDS/khai-thi-search.json.gz")
    parser.add_argument("--word-pdf", action="append", nargs=2, default=[], metavar=("DOCX", "PDF"),
                        help="Map a source-relative DOCX filename to a PDF exported with the same page layout.")
    args = parser.parse_args()
    word_pdfs = {}
    if args.source.resolve() == (ROOT / "doc/AQDS/KhaiThi").resolve():
        for volume in range(1, 5):
            pdf = ROOT / f"doc/AQDS/aqvs_{volume} - cong_tu.pdf"
            if pdf.is_file():
                word_pdfs[f"chanh_bien_quyen_{volume}.docx"] = pdf
    word_pdfs.update({docx: Path(pdf) for docx, pdf in args.word_pdf})
    index = build(args.source, word_pdfs)
    with tempfile.NamedTemporaryFile(dir=args.output.parent, delete=False) as output:
        temporary = Path(output.name)
    try:
        payload = json.dumps(index, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        temporary.write_bytes(gzip.compress(payload, compresslevel=6, mtime=0) if args.output.suffix == ".gz" else payload)
        temporary.chmod(0o644)
        temporary.replace(args.output)
    finally:
        temporary.unlink(missing_ok=True)
    print(f"{len(index['files'])} DOCX, {len(index['rows']):,} sentences -> {args.output}")


if __name__ == "__main__":
    main()

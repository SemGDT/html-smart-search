"""Build a static reader from a directory of trusted DOCX, DOC and Markdown files."""
import argparse
from collections import defaultdict
import gzip
import hashlib
import html
import json
from pathlib import Path
import re
import shutil
import tempfile
import unicodedata

from build_aqds_search import sentences, words
from build_kbd_search import read_legacy_doc
from build_kdbt_search import read_book

ROOT = Path(__file__).resolve().parent


def markdown(path):
    """Plain prose, blank-line paragraphs and ATX headings. No HTML execution."""
    pending = []
    for line in path.read_text(encoding='utf-8-sig').splitlines() + ['']:
        heading = re.fullmatch(r'(#{1,6})\s+(.+)', line.strip())
        if heading or not line.strip():
            if pending:
                yield ' '.join(pending), None
                pending.clear()
            if heading:
                yield heading[2], len(heading[1])
        else:
            pending.append(line.strip())


def blocks(path):
    ext = path.suffix.lower()
    if ext == '.md':
        yield from markdown(path)
        return
    parts = read_book(path)[1] if ext == '.docx' else read_legacy_doc(path)
    for text, _, _, toc, level in parts:
        if not toc:
            yield text, level


def utf16(text):
    return len(text.encode('utf-16-le')) // 2


def index_documents(source):
    files, sections, rows = [], [], []
    postings = defaultdict(list)
    for path in sorted(source.rglob('*')):
        rel = path.relative_to(source)
        if (not path.is_file() or path.is_symlink() or path.name.startswith('~$')
                or any(p.startswith('.') for p in rel.parts)
                or path.suffix.lower() not in {'.md', '.docx', '.doc'}):
            continue
        print('Indexing', rel)
        files.append(rel.as_posix())
        headings = {}
        current = None
        first = len(rows)
        for raw, level in blocks(path):
            text = unicodedata.normalize('NFC', raw.strip())
            if not words(text):
                continue
            if level is not None:
                headings = {k:v for k,v in headings.items() if k < level}
                headings[level] = ' '.join(text.split())
                current = None
            if current is None:
                label = headings[max(headings)] if headings else path.stem
                current = []
                sections.append([len(files)-1, label, None, current, [rel.as_posix(), *headings.values()]])
            pid = len(current)
            current.append([text, None, None])
            for offset, fragment in ([(0, text)] if level is not None else sentences(text)):
                clean = ' '.join(fragment.split())
                keys = set(words(clean))
                if not keys:
                    continue
                start = utf16(text[:text.index(fragment, offset)])
                for key in keys:
                    postings[key].append(len(rows))
                rows.append([len(sections)-1, clean, None, [pid, start, start+utf16(fragment), None]])
        if first == len(rows):
            raise SystemExit(f'No searchable text in {rel}. Export a text-based DOCX or Markdown file.')
    if not rows:
        raise SystemExit(f'No searchable documents found under {source}')
    return dict(files=files, sections=sections, rows=rows, postings=dict(sorted(postings.items())))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('--title', default='Thư viện')
    parser.add_argument('--keywords-only', action='store_true')
    args = parser.parse_args()
    dest = ROOT / 'dist'
    if dest.is_symlink() or dest.resolve().is_relative_to(args.source.resolve()) or args.source.resolve().is_relative_to(dest.resolve()):
        raise SystemExit('Keep inputs and dist/ separate. Use a dedicated input directory.')
    index = index_documents(args.source)
    print(len(index['files']), 'files,', len(index['rows']), 'rows')
    with tempfile.TemporaryDirectory(dir=ROOT) as temp:
        stage = Path(temp)
        gz = stage / 'books-search.json.gz'
        gz.write_bytes(gzip.compress(json.dumps(index, ensure_ascii=False, separators=(',',':')).encode(),
                                     compresslevel=6, mtime=0))
        del index
        vector = stage / 'books-vectors.bin'
        if not args.keywords_only:
            from build_search_vectors import build
            build('books', gz, vector)
        if not vector.exists():
            print('Keyword-only build. No vector file will be requested.')
        scripts = ['search-common.js','search-common-worker.js']
        version = hashlib.sha256()
        for name in scripts:
            shutil.copyfile(ROOT / name, stage / name)
            version.update((stage / name).read_bytes())
        version.update(gz.read_bytes())
        if vector.exists():
            version.update(vector.read_bytes())
        page = (ROOT/'show.html').read_text(encoding='utf-8')
        page = page.replace('Thư viện', html.escape(args.title))
        tag = version.hexdigest()[:12] + ('' if vector.exists() else '&amp;vectors=off')
        page = re.sub(r'search-common.js\?v=[\w-]+', 'search-common.js?v=' + tag, page)
        (stage/'show.html').write_text(page, encoding='utf-8')
        dest.mkdir(exist_ok=True)
        for name in [gz.name, vector.name, *scripts, 'show.html']:
            if (stage/name).exists():
                (stage/name).replace(dest/name)
            else:
                (dest/name).unlink(missing_ok=True)
    print('Ready: dist/show.html')


if __name__ == '__main__':
    main()

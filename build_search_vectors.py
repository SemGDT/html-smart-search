"""Run with Python 3, numpy and scikit-learn after rebuilding a search index.
Usage: python3 build_search_vectors.py [kbd|kdbt|aqds ...]
Each self-contained binary stores a TF-IDF/LSA projection and passage vectors.
"""
import os
for key in ('OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS', 'OMP_NUM_THREADS'):
    os.environ[key] = '1'
import gc
import gzip
import json
import re
import struct
import sys
import unicodedata
from pathlib import Path
from tempfile import NamedTemporaryFile

import numpy as np
from sklearn.decomposition import TruncatedSVD
from sklearn.feature_extraction.text import TfidfVectorizer

ROOT = Path(__file__).resolve().parent
FILES = {
    'kbd': 'daitangkinh.org/KBD/KhaiThi/kbd-search.json.gz',
    'kdbt': 'daitangkinh.org/KDBT/KhaiThiChoPT/kdbt-search.json.gz',
    'aqds': 'doc/AQDS/khai-thi-search.json.gz',
}
# Identical normalization in semanticTerms in search-common-worker.js.
def normalize(text):
    return ' '.join(re.findall('[a-z0-9]+', ''.join(
        c for c in unicodedata.normalize('NFD', text.lower().replace('đ','d'))
        if not unicodedata.combining(c))))

def build(book, source=None, output=None):
    with gzip.open(source or ROOT / FILES[book]) as src:
        rows = json.load(src)['rows']
    # Group consecutive rows from the same section. Keep source offsets stable.
    docs, starts = [], []
    i = 0
    signature = 2166136261
    while i < len(rows):
        starts.append(i)
        part = []
        section = rows[i][0]
        size = 0
        while i < len(rows) and rows[i][0] == section and len(part) < 7 and size < 400:
            text = rows[i][1]
            part.append(text)
            size += len(text)
            signature = ((signature ^ (section + len(text.encode('utf-16-le')) // 2)) * 16777619) & 0xffffffff
            i += 1
        docs.append(normalize(' '.join(part)))
    del rows
    print(book, i, 'rows,', len(docs), 'passages', flush=True)
    output = output or ROOT / (book + '-vectors.bin')
    if len(docs) < 2 or not any(docs):
        print("No vector model for a single passage or empty vocabulary.")
        return False
    small = len(docs) < 200
    tf = TfidfVectorizer(token_pattern=r'(?u)\b\w+\b', lowercase=False, ngram_range=(1,2),
                         min_df=1 if small else 2, max_df=1.0 if small else .65, max_features=18000, sublinear_tf=True, dtype=np.float32)
    try:
        matrix = tf.fit_transform(docs)
    except ValueError as exc:
        print(f"No vector vocabulary: {exc}")
        return False
    if matrix.shape[1] < 2:
        return False
    del docs
    svd = TruncatedSVD(n_components=min(96, *matrix.shape), n_iter=4, random_state=42)
    vectors = svd.fit_transform(matrix)
    # Downweight the dominant directions (common vocabulary).
    weights = 1 / np.sqrt(np.maximum(svd.singular_values_, 1e-6))
    vectors *= weights
    projection = svd.components_.T * weights * tf.idf_[:,None]
    scales = np.maximum(abs(projection).max(axis=1), 1e-12) / 127
    terms = np.rint(projection / scales[:,None]).astype('i1')
    vectors /= np.maximum(np.linalg.norm(vectors, axis=1, keepdims=True), 1e-12)
    passages = np.rint(vectors * 127).astype('i1')
    header = json.dumps(dict(book=book, rows=i, signature=signature, dim=96,
                             count=len(starts), terms=tf.get_feature_names_out().tolist()),
                        separators=(',',':')).encode()
    header += b' ' * (-len(header) % 4)
    # The browser uses a fixed 96-byte stride, including for the tiny demo.
    pad = 96 - passages.shape[1]
    if pad:
        terms = np.pad(terms, ((0,0),(0,pad)))
        passages = np.pad(passages, ((0,0),(0,pad)))
    with NamedTemporaryFile(dir=output.parent, delete=False) as f:
        f.write(b'LSA1' + struct.pack('<I',len(header)) + header)
        f.write(scales.astype('<f4').tobytes())
        f.write(terms.tobytes())
        f.write(np.array(starts,dtype='<u4').tobytes())
        f.write(passages.tobytes())
    tmp = Path(f.name)
    tmp.chmod(0o644)
    tmp.replace(output)
    print(output.name, output.stat().st_size, 'bytes', flush=True)
    return True

if __name__ == '__main__':
    for book in sys.argv[1:] or FILES:
        build(book)
        gc.collect()

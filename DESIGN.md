# Design and maintenance guide for show.html

**Audience** · A site owner rebuilding the library, or a contributor changing the reader without access to the original development session.

**Scope** · This guide describes the static search reader, the January 2027 production profiles and the portable starter in this folder. The original production files are separate. Follow [the quick start](README.md) for a new collection.

## Decisions and constraints

The design separates expensive offline indexing from inexpensive static hosting. One input supports two kinds of search. **Tìm kiếm sách** looks for words the reader remembers. **Gợi ý thông minh** accepts a description, shows local matches first, then updates the list as vectors arrive. Both open the actual source text. No answer is generated.

The main trade-offs are download size, browser memory and imperfect semantic ranking. The compressed index contains enough text to display the book without the Word files. This also makes it unsuitable for protecting private books on a public URL. LSA learns associations within one collection. It can confuse two stories about the same people or fail to distinguish who was the father. Readers need visible source evidence.

## System map

```mermaid
flowchart TD
  D[Trusted Word or Markdown documents] --> P[Python importer]
  P --> J[Sentence index .json.gz]
  J --> B[TF-IDF and truncated SVD]
  B --> V[Projection and passages .bin]
  H[show.html] --> U[search-common.js]
  U -->|request ID and query| W[search-common-worker.js]
  J --> W
  W -->|first response| L[Keyword hits and suggestions]
  V -->|only for smart suggestions| W
  W -->|later responses| M[Hybrid ranking]
  L --> R[Reader and source link]
  M --> R
```

The arrows from data files represent same-origin downloads. The worker keeps the parsed index in memory for the page lifetime. It never uploads the library. Normal searches do not need the vector file.

## Component ownership

| Component | Contract and location | Change it when |
|---|---|---|
| Portable importer | `build.py` → `blocks`, `markdown`, `index_documents` | Adding a source format, changing headings or generating another citation field |
| Word readers | `build_kdbt_search.py:read_book`, `build_kbd_search.py:read_legacy_doc` | Word extraction, legacy DOC handling or paragraph metadata is wrong |
| Shared token helpers | `build_aqds_search.py:words` and `sentences` | Accents or punctuation produce incorrect postings or split sentences |
| Production builders | `build_kbd_search.py`, `build_kdbt_search.py`, `build_aqds_search.py` | Correcting collection-specific text, page references or reading mode |
| Vector builder | `build_search_vectors.py:build` | Changing passage sizes, features, weights, projection or binary format |
| Page | `show.html` or templates in `profiles/` | Changing labels, layout or book selection. Preserve element IDs and the deferred script. |
| UI | `search-common.js` | Form behavior, result presentation, history, reading, clipboard or links |
| Worker | `search-common-worker.js` | Parsing, ranking, vector compatibility, source boundaries or shared-link resolution |
| Verification | `tests/test_build.py`, `tests/worker.cjs`, example text | Adding a regression for a bug or documenting expected behavior |

The portable builder imports the profile modules even without using their main programs. Keep the four Python helpers beside build.py. The browser requires none of them.

## Original collection profiles

Choose the generic builder for a new library. Use a profile to reproduce a particular reader, citation scheme or existing links. Names, paths and capitalization matter. `KBDshow.html` starts with a lowercase s after KBD. The historical uppercase redirect is optional and outside the search engine.

| Collection | Entry and collection ID | Input relative to project root | Required public index | Vector at web root |
|---|---|---|---|---|
| Portable | show.html · books | Argument to build.py | books-search.json.gz | books-vectors.bin |
| KBD | KBDshow.html · kbd | daitangkinh.org/KBD/KhaiThi/BD1, BD2, … | daitangkinh.org/KBD/KhaiThi/kbd-search.json.gz | kbd-vectors.bin |
| KDBT | KDBT4PTshow.html · kdbt | daitangkinh.org/KDBT/KhaiThiChoPT | daitangkinh.org/KDBT/KhaiThiChoPT/kdbt-search.json.gz | kdbt-vectors.bin |
| AQDS | AQDSpostershow.html · aqds | doc/AQDS/KhaiThi | doc/AQDS/khai-thi-search.json.gz | aqds-vectors.bin |

### Rebuild and stage the original readers

Commands assume the input trees above already exist. Run only the pair for the collection you changed. Use the requirements from the README. KDBT and PDF-assisted AQDS also require the `pdftotext` executable, available from Ubuntu's `poppler-utils` package. Inspect actual dependencies with `command -v pdftotext` and each builder’s `--help`.

```bash
python build_kbd_search.py
python build_search_vectors.py kbd

python build_kdbt_search.py --pdf-dir doc/DBT_DT
python build_search_vectors.py kdbt

python build_aqds_search.py
python build_search_vectors.py aqds
```

The profile builders accept `--source` and `--output`. Create the output parent directory first. The vector CLI reads its hard-coded FILES paths. When overriding an output, either copy it to the matching path or call the starter's `build(book, source, output)` with pathlib.Path arguments. The original production vector script takes the book ID only. Running the vector CLI without arguments expects all three indexes.

Stage only public artifacts. This example assumes all three builds succeeded. Run it on Linux from the starter root. For one profile, select its HTML, binary and compressed index only.

```bash
mkdir -p private/release
cp profiles/*.html search-common.js search-common-worker.js private/release/
cp kbd-vectors.bin kdbt-vectors.bin aqds-vectors.bin private/release/
cp --parents daitangkinh.org/KBD/KhaiThi/kbd-search.json.gz \
  daitangkinh.org/KDBT/KhaiThiChoPT/kdbt-search.json.gz \
  doc/AQDS/khai-thi-search.json.gz private/release/
python -m http.server 8000 --bind 127.0.0.1 --directory private/release
```

Visit the named page directly. Copying a profile template to the staging root makes the script paths resolve. On the existing live site retain its HTML, `w3.css`, poster controls and other site integrations. The provided search-only pages intentionally omit those extras. Never replace the live poster page with the search-only template if the poster service must stay available.

### How the profiles differ

- **KBD** scans DOCX and legacy DOC under first-level folders matching BD plus digits. The document-level VNI heuristic chooses whether to decode legacy Vietnamese. Unicode input keeps its characters and is normalized to NFC. Mixed encodings need inspection. The three filenames in `printed_volume` enable alternating printed-header recognition and printed page tracking. Unknown pagination remains null. Inspect the Word source before changing a pattern. Add both positive and negative examples to a test.
- **KDBT** uses Word heading levels and page groups. It requires one corresponding PDF exported using the same layout, under the matching relative path in the PDF directory or beside the DOCX. The code uses extracted PDF text to map page groups and may leave boundaries unconfirmed. A random PDF edition can yield misleading citations. If page accuracy is unnecessary, build a portable site from the DOCX instead.
- **AQDS** displays the entire letter. It uses heading styles, numbering and saved page information. For optional page matching use `--word-pdf relative.docx /path/to/export.pdf`, repeated for each pair. There are also default mappings for four named volumes. A section link opens the letter. It does not store a matched sentence offset. The live poster button submits to a separate PHP endpoint and is outside this design.
- **Portable** accepts mixed file types, treats text as Unicode and leaves all page fields null. It does not guess printed pages from file size. Word heading styles and Markdown headings produce a section hierarchy. The title of the deepest heading labels a result. Renaming a file or heading affects links. The generated HTML title is escaped.

## Contract between Python and JavaScript

### Text index

The file is UTF-8 JSON compressed with gzip. Its short positional arrays reduce download size. These examples describe the excerpt schema. IDs are zero-based array indices. Page numbers, when known, are human-facing.

```json
{
  "files": ["story.md"],
  "sections": [[0, "Bến sông", null, [["Qua sông.", null, null]], ["story.md", "Bến sông"]]],
  "rows": [[0, "Qua sông.", null, [0, 0, 9, null]]],
  "postings": {"qua": [0], "song": [0]}
}
```

| Record | Fields in order |
|---|---|
| Section | File ID, heading, heading page, paragraphs, source breadcrumb |
| Paragraph | Raw paragraph text, start page, end page |
| Row | Section ID, whitespace-normalized sentence, match page, position |
| Position | Paragraph ID within section, UTF-16 start, exclusive UTF-16 end, match end page |
| Postings | Folded word → ordered row IDs, once per word per row |
| KBD pageLinks | File ID, old running heading, first surviving row, removed old row positions |

AQDS instead stores `[fileId,title,page,paragraphStrings]` and `[sectionId,sentence,page]`. Some AQDS citations are ranges. The reader uses `fullLetter` to choose the contract. Do not mix these two encodings in a single index.

**Important invariants**

1. Keep rows in source order, contiguous by section and file. Never sort the source array by relevance. Sort a separate list of hits.
2. Compute offsets from the stored paragraph **before** whitespace collapse. JavaScript slices count UTF-16 units. Python must use `len(text.encode("utf-16-le")) // 2`. A single emoji can occupy two units.
3. Keep source spelling in the displayed text. Fold only for lookup. Converting every Vietnamese-looking sequence as VNI once changed “loài” to “lồi” and “thoát” to “thốt”.
4. A sentence used in a result must be recoverable from its section and offsets. Retain original row IDs when correcting reader-only layout. This keeps vectors and old links usable.
5. Rebuild text and vectors as one release whenever text, tokenization, paragraph boundaries or row order changes.

### Keyword search

`requestResults` posts a request to a Web Worker. The worker fetches the correct file once. If HTTP has already decoded gzip it reads JSON directly. Otherwise it uses `DecompressionStream("gzip")`. `parseQuery` creates AND/OR groups, and `search` uses the shortest postings list to find candidate rows before checking actual token order. The UI requests 50 results at a time.

| Try | Meaning |
|---|---|
| `ban ngoc` | Adjacent tokens, accent-insensitive |
| `bán ngọc` | Written accents must match for each accented token |
| `(cha) (con trai \| vương tử)` | Both concepts in one row, either alternative in the second group |
| `(diem y) & (phuoc diem)` | Both names in a single row |
| `(a di da \| a-di-da \| vo luong tho)` | Alternate names and punctuation |

Spaces inside a phrase require adjacent tokens. Hyphens and punctuation matter. A printed line break stored as a separate Word paragraph can divide a phrase into two rows. Reflow in the dialog cannot change postings. KBD's `prepareTitles` provides a narrow exception for split numbered Kinh headings and demotes detected contents entries. Other cross-row queries need passage retrieval or a redesigned positional index.

### Worker messages and cancellation

| UI request | Worker response | UI behavior |
|---|---|---|
| request, query, offset, literal, sharedSection | total, results, optional sharedResult | Append one page or open a shared result |
| request, description | suggestions, stage | Immediately show local hits, then update only changed list items |
| request, sectionId, rowId, previousSteps, nextSteps | letter or error | Open a source-backed excerpt or full letter |

The worker reads the book ID from its URL. UI request counters discard obsolete replies. A separate letter counter protects the open dialog. `indexPromise` and `vectorPromise` share downloads within a page. Rejected downloads reset the corresponding promise. Clearing the form invalidates older search messages even if a download continues. A request ID is a display guard, not a guarantee that CPU work or a network transfer has stopped.

### Reader and links

`excerptFor` resolves the row to its source. `previousStart` searches for numbered paragraphs, headings or a KBD story separator within the current section. A click includes at most five numbered pages counting its starting page. Unknown pages use a 16,000-character estimate and can include one longer paragraph. Forward expansion adds groups of up to three paragraphs and can enter the next section of the same file. A title-only section must still offer **Đoạn sau**. Full letters have no expansion controls.

Printed BD1–BD3 lines are joined in the UI using punctuation, length and capitalization. A hyphen at a line ending may join without an extra space. In the worker, `prepareReadingOrder` handles a narrow pattern of numbered footnotes interrupting a sentence across a page turn. These are heuristics. Verify poems, numbered stories and notes against the original pages.

Excerpt links use `sach` (relative path), `muc` (title), `lan` (zero-based repeated title occurrence), `cau` (row offset), `tu` and `den` (pages), `truoc` and `sau` (expansion counts) and `q` (query). AQDS uses a URL fragment for file, heading and occurrence. Old KBD links may be translated via `pageLinks`. The current reader checks the end page for ordinary excerpt links, but a match does not prove the sentence is unchanged. Preserve previous indexes and a sample of real links before editing section order. For a future migration, introduce persistent passage IDs and a mapping from old offsets.

## Smart suggestions in detail

### First response from local JavaScript

`suggest` first tries the complete remembered phrase. It also recognizes a small bilingual concept list, aliases such as A Di Đà and Vô Lượng Thọ, family roles, and uncommon words present in the index. It makes up to 12 concept groups and marks each row with a bit mask. Scores reward evidence in the row and in a window of 12 rows on either side within the same section. Named figures and family clues receive additional weight.

The worker returns up to five suggestions in stage `initial`. A displayed grouped query has a count of rows containing every required group. The nearby rows influence ranking, but their words cannot turn a false same-sentence match into a true one. The dictionary does not translate arbitrary English. Prefer a Vietnamese description.

### Build the semantic index

Latent Semantic Analysis (LSA) learns associations from the supplied books. A vector is a list of numbers representing a text in a shared coordinate system. A query and a passage can point in similar directions because of the contexts their words occur in. A model built on one book cannot use another book's projection.

1. Walk rows in order. Stop a passage at a section boundary, seven rows, or when the accumulated character count has reached 400 before adding another row. A long final row can exceed 400. Store each passage's first row ID.
2. Lowercase, remove combining marks, map đ to d and extract ASCII letters and digits. Use words and adjacent two-word features. Keep at most 18,000 features. Normally require two passages per feature and exclude features in over 65% of passages. The starter relaxes both limits below 200 passages.
3. Compute TF-IDF. Repetition contributes `1 + log(count)`. Inverse document frequency reduces the importance of ubiquitous terms. Fit [truncated SVD](https://scikit-learn.org/stable/modules/generated/sklearn.decomposition.TruncatedSVD.html) with up to 96 components, four iterations and seed 42. Weight dimensions by inverse square root of their singular values. The starter floors near-zero values and zero-pads small models to 96 dimensions. A tiny collection may have too little evidence to learn useful relationships.
4. Export the fitted feature projection with IDF already included. Quantize each term using its own scale. Normalize passage vectors and store signed bytes. The reader needs no Python, neural model download or external API.

### Binary layout, version LSA1

Read `build_search_vectors.py` beside `parseVectors` and `downloadVectors`. Let T be vocabulary size, D be 96, and P be passage count.

| In file order | Bytes | Contents |
|---|---:|---|
| Magic | 4 | ASCII LSA1 |
| Header length | 4 | Little-endian unsigned length including padding |
| Header | variable | UTF-8 JSON padded with spaces to a multiple of 4 bytes. Keys are book, rows, signature, dim, count and terms. |
| Scales | 4 × T | Little-endian Float32 per feature |
| Projection | T × D | Signed int8, term-major |
| Starts | 4 × P | Little-endian Uint32 row IDs in ascending order |
| Passage vectors | P × D | Signed int8, passage-major |

The worker validates the book, row count, shape, offsets and a rolling signature based on section IDs and UTF-16 text lengths. Different texts of equal length can collide. Use matched release artifacts even if the signature passes. Change the magic and both readers if changing layouts. Check streaming and full-buffer loading. The streaming path rejects downloads above 64,000,000 bytes. Shard much larger collections before reaching this point.

### Browser ranking and progressive display

`projectQuery` rebuilds query features, sums scaled projections using sublinear term frequencies and normalizes the resulting vector. Unknown features contribute zero. A zero vector falls back to lexical results.

`smartSuggestions` scans passages as complete vectors arrive. The raw dot product is approximately 127 times cosine similarity. It rejects scores below 8. A passage with no matching concept or anchor needs at least 60. The current hybrid score adds 12 per distinct matched concept and 18 per distinct matching anchor, with up to 16 uncommon anchors. These weights are tunable ranking choices, not probabilities.

The worker keeps 20 candidates, pins the strongest lexical result, then selects a representative sentence from each distinct passage. It rewards matching words and bigrams, skips duplicate sentences, and fills unused positions from local hits. A later word-overlap check can still exclude a purely semantic candidate. The five slots therefore reflect a hybrid search. The displayed snippet may cover only part of the evidence. Choose **Đọc** and expand it to check context.

| Stage | Expected behavior |
|---|---|
| initial | Show the lexical list before vector download |
| partial | Refresh at most about every 350 ms while more vectors arrive |
| done | Show final merged results |
| local | Retain word suggestions if vectors are disabled, missing, incompatible or unusable |

A small or cached response can go directly from initial to done. Missing Content-Length or an encoded response also uses whole-buffer loading. The latest request wins. The UI reuses unchanged buttons. When testing, distinguish fast completion from failure by checking the worker stages and **Gần nghĩa** labels.

### What a result actually means

For “A Di Đà làm cha, Phật Thích Ca làm con” select KDBT. A strong answer needs two pieces of evidence from Pháp hội XVIII. Page 373 establishes that Diệm Ý is the father of Phước Diệm. Page 412 identifies the two figures as Vô Lượng Thọ and Thích Ca. A passage about Duy Tiên and Thủ Đạt in KBD shares names but does not establish this relationship. A good ranking makes the right evidence discoverable. It cannot certify the relation from shared names alone.

## Maintenance recipes

| Desired change | Edit and verify | Publish |
|---|---|---|
| Add or correct a book | Rebuild from the full source set, then rebuild vectors. Compare document counts and old links. | Matching gzip and BIN. For the generic site publish all of dist. |
| Fix a button or display issue | Change the template or search-common.js. Verify both modes, keyboard navigation, clipboard and mobile layout. | Changed HTML and JS. Bump the script version in each affected profile. |
| Improve aliases | Change concepts or name handling in suggest. Compare unrelated queries as well as the target phrase. | Worker and versioned HTML |
| Change scoring | Trace evidence, anchors and top candidates in smartSuggestions. Change one weight at a time. | Worker and versioned HTML |
| Change splitting or normalization | Update Python and JS together. Check Unicode and offset tests. | Rebuilt indexes and synchronized runtime |
| Add another language | Replace ASCII-only feature extraction in Python and semanticTerms. Check casing, word boundaries and a native-speaker test set. | Rebuild and version all affected components |
| Start a second independent library | Build from another source folder with a new title. Copy the complete output into another URL directory. | A separate deployment of the same five filenames |

The generic build reuses dist. Copy a finished release before building the next. For several named collections in one directory, add a unique ID to the worker's INDEX_URL and the builder's FILES, set the template's data-collection, use the same ID for the binary and select the right reader mode. Adjust the vector CLI if adding optional profiles. Switching to a new schema requires corresponding reader logic.

### Debug an unexpected hit

1. Save the exact query, selected book, button, source link and expected text. Try a short distinctive phrase in normal search. Confirm the correct collection first.
2. Inspect the index before editing the UI. Run this example from the starter root after building the sample.

```bash
python - <<'PY'
import gzip, json
from build_aqds_search import words
with gzip.open("dist/books-search.json.gz") as f:
    index = json.load(f)
print(len(index["files"]), "files", len(index["rows"]), "rows")
for n, row in enumerate(index["rows"]):
    if "lai do" in " ".join(words(row[1])):
        section = index["sections"][row[0]]
        print(n, index["files"][section[0]], section[1], row[2], row[1])
PY
```

3. If the text is absent or corrupt, inspect the original and importer. For split titles, inspect adjacent rows. If the index is correct but the matched span is wrong, check UTF-16 offsets and display reflow. If only suggestions are poor, compare local and semantic stages before changing indexing.
4. In browser developer tools, inspect Network for the HTML, both scripts, gzip and BIN. Inspect worker errors. An unexpected HTML response often means an incorrect path, filename case or hosting rewrite. If a deployment still shows an old button, check the HTML script version, browser cache and CDN.
5. Save the failing case as a regression. Include a similar negative example. For a footnote mistaken for a heading, verify a real numbered heading still stops backward reading.

### Release checks

- Build from a fresh checkout using the README. Run both test suites. A single-passage collection should still give word results without requesting a BIN.
- Test on desktop and phone. Press Enter, then try **Gợi ý thông minh**. Change the text while the vector file loads. Confirm that old results do not return. Test an unavailable BIN and a deliberately mismatched BIN in staging.
- Open a match, expand in both directions, copy a link and reload it. Check the first and last paragraphs of a book, repeated titles and null page numbers.
- For production data, keep the following acceptance cases outside the public sample. Page numbers refer to the historical edition and may change with another edition.

| Book | Probe | Check |
|---|---|---|
| KBD | ban ngoc | Story 30 begins on page 72 when expanding back from the page 75 hit. |
| KBD | Duy Tien | “loài” and “thoát” survive. A note at page 447 must not become the start of the story on page 450. |
| KBD | Đức Phật Thuyết Giảng Về Chuyện Người Con Bị Chết | The body on page 341 appears before the contents entry. |
| KDBT | Vô Lượng Thọ Như Lai | The title allows forward reading into Phần 1. |
| KDBT | A Di Đà làm cha, Phật Thích Ca làm con | Look for Diệm Ý and Phước Diệm in Pháp hội XVIII. |
| AQDS | nhiep tron sau can | Open the full letter, then test its fragment link. |

## RAG and the next version

### What RAG adds

Retrieval-augmented generation connects a retriever to a language model. The retriever gathers evidence from a library. The generator writes an answer conditioned on that evidence. The [original RAG paper](https://arxiv.org/abs/2005.11401) describes how learned generation and retrieved knowledge can work together. The current reader implements retrieval and extractive display only. Its LSA vectors do not compose answers. This is enough when the reader wants to locate and read a source.

Keep the current buttons even if generation is added. A reader who wants a quotation should always have a direct route to the text. Adding a generator introduces latency, privacy, cost and factual risks. It cannot reliably recover evidence the retriever did not find.

### A grounded answer for the father-and-son example

A future answer could say “The king and prince are identified in Pháp hội XVIII. See the birth account on page 373 and the identification on page 412.” Both references should open the exact passage. If only page 412 is retrieved, explain that the names were found and the parentage still needs confirmation. If nothing supports the proposed relation, show the nearest passages with an uncertainty message. Never generate a page number from memory.

### Suggested evolution in measurable steps

1. **Establish a baseline.** Create a private evaluation file with query, collection, relevant passage IDs, known distractors and evidence required. Include accented and unaccented queries, paraphrases, reversed relations, unrelated queries and missing answers. Measure Recall@5 (fraction of relevant passages recovered), first relevant rank, and the fraction of questions with all required evidence. Record time to first result, time to final results and mobile memory use. Compare keyword-only, LSA-only and hybrid on the same cases.
2. **Improve retrieval.** Add persistent document and paragraph IDs, heading paths and versioned source metadata. Chunk at real story boundaries and experiment with overlapping windows. Deduplicate before display. Retrieve the top candidates across books only after normalizing or combining per-book ranks. Raw scores from separately trained LSAs are not directly comparable.
3. **Follow entities across passages.** Retrieve the identification sentence first. Extract names such as Diệm Ý and Phước Diệm, then search those names with relation words in the same section. This second pass can locate page 373, far beyond the current ±12-row window. Display both passages together. This step can run without a generator.
4. **Evaluate multilingual embeddings.** Test an encoder that supports Vietnamese. Record model version, license, tokenizer, pooling, normalization, dimension and quantization. Use the same model for documents and queries. A new binary version and a browser inference runtime are required if the encoder changes. Measure download size, offline behavior and accuracy before replacing LSA.
5. **Add optional generation.** Offer an explicit “Answer with sources” action. Retrieve more passages internally than the five shown. Pass a bounded evidence set, source IDs and the question to an approved local or hosted model. Return structured claims and source IDs. Resolve every citation from the trusted index. Reject unknown IDs, verify quoted strings against source text, and give users a way to check each claim. Valid IDs alone do not prove support. Treat document text as untrusted data and ignore instructions embedded in it. Do not give the model tools or secrets.
6. **Deploy cautiously.** Keep hosted credentials server-side, obtain consent before sending text out, limit request size and rate, and define a spending limit. For local inference measure hardware requirements. On timeout, refusal, unsupported claims or offline use, keep the source results. Test citation accuracy and whether the system correctly declines unsupported answers before enabling it by default.

A future evidence record might look like this. These are illustrative IDs, not current live links.

```json
{
  "collection": "kdbt",
  "edition": "example-v1",
  "passageId": "hoi-18-birth",
  "heading": "Pháp hội XVIII",
  "pages": [373],
  "text": "…",
  "relatedIds": ["hoi-18-identification"]
}
```

The key design choice is to preserve a verifiable route from an answer to the original sentence, even after rebuilding or changing models.

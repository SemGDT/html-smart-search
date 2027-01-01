# Vietnamese book search · Tìm kiếm sách và Gợi ý thông minh

Build a searchable website from your own documents. Readers type a phrase or describe a story in Vietnamese. They can open the source, expand a passage and share a link. All retrieval runs in a browser worker. No Codex, API key, PHP, database or hosted model is required.

**Start here** to publish a collection. Read [DESIGN.md](DESIGN.md) to change the algorithms, maintain the original three sites, diagnose mistakes or plan retrieval-augmented generation (RAG).

## Try the included book

Use Python 3.11 on a build machine. The shell commands below target Ubuntu or another POSIX shell. Run these commands in the folder containing this README. The first installation requires package access. On Ubuntu, install the matching Python venv package if the venv command is unavailable.

```bash
python3.11 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python build.py examples --title "Thư viện thử nghiệm"
python -m http.server 8000 --bind 127.0.0.1 --directory dist
```

Open [show.html](http://127.0.0.1:8000/show.html). The page needs HTTP or HTTPS. Opening it as a local file blocks the worker. Stop the preview with Ctrl+C.

1. Enter `(lai do) (hoc tro | khach)` and press Enter. The sample should include “Mỗi sáng, người lái đò đưa học trò qua sông.”
2. Enter `học trò qua sông` and choose **Gợi ý thông minh**. Watch for **Gần nghĩa**. The six-passage example checks the mechanism. Its vocabulary is too small to judge a real collection's relevance.
3. Choose **Đọc**, expand the passage, copy its link and open that link in a fresh tab.

For keyword search without scientific Python packages, run `python3.11 build.py examples --keywords-only`. Legacy DOC files still require `olefile`. A build with a single passage also switches to local word suggestions. Local files can be processed without Internet access after dependencies are installed.

## Replace the sample

Keep a **dedicated input directory** outside the published folder. On the same machine, reactivate the environment with `source .venv/bin/activate` after opening a new terminal.

```bash
mkdir -p private/books
# Copy your documents into private/books, then run
python build.py private/books --title "Tủ sách của tôi"
python -m http.server 8000 --bind 127.0.0.1 --directory dist
```

| Format | How to prepare it | What survives |
|---|---|---|
| DOCX | Apply Word Heading 1, 2, etc. to real titles. Remove manual line wrapping, running headers typed into the body and duplicated contents pages. | Paragraphs and recognized heading hierarchy. No automatic page numbers in the portable build. |
| DOC | Prefer exporting as Unicode DOCX. The importer handles a subset of unencrypted binary Word files. | Main text, often a single section. Inspect accents. For legacy VNI encoding see the KBD profile. |
| MD | Save UTF-8. Use one to six leading # marks followed by a space for headings and blank lines between paragraphs. | Soft line wraps become spaces. Inline Markdown, lists, HTML and code fences are treated as text, not rendered. Remove private front matter. |

Subfolders are scanned in sorted order. Relative paths appear in citations and links. Hidden paths, Word lock files and symlink files are skipped. Use trusted documents. OCR scanned pages separately. Text in images, complex tables, notes and layout may be missing. The starter displays Vietnamese interface labels. Its text processing is tuned to Vietnamese and Latin scripts.

## Publish

Upload **only the contents of dist/** to one web folder. Keep the exact filenames and capitalization. For a directory landing page, link to `show.html` or additionally copy it to `index.html`. Keep the original name for existing links.

| File | Purpose |
|---|---|
| show.html | Entry page, title, controls and versioned client URL |
| search-common.js | Form, suggestions, reading dialog, clipboard and links |
| search-common-worker.js | Retrieval and decoding, loaded by the client |
| books-search.json.gz | All searchable source text and sentence index |
| books-vectors.bin | Optional LSA model and passage vectors for this exact index |

Use same-origin HTTPS. Serve JS as JavaScript, BIN as binary, and the gzip file as raw gzip bytes or exactly once with HTTP Content-Encoding gzip. Avoid double compression, sign-in redirects and HTML error pages served with status 200. Allow workers and same-origin fetches. Check **Network** in a browser after both buttons. Vector download starts only with smart suggestions. The JS query version changes when the generic build changes. Revalidate data files and purge any stale CDN copies. Publish matching files together, preferably by switching from a tested staging folder, and retain the previous release for rollback.

**Privacy** — Anyone who can download the index can recover the texts and relative filenames. A shared link can contain the query and book name in browser history, access logs and referrers. The worker does not send descriptions to an AI service. Serve only material you have permission to publish.

## Check a change

Run in an expendable checkout. Building the sample replaces the generated files in dist. Rebuild your own collection before uploading.

```bash
python -m unittest discover -s tests
python build.py examples
node --check search-common.js
node --check search-common-worker.js
node tests/worker.cjs
```

Node 20 or later is only needed for the JavaScript checks. The tests exercise the actual worker with local files and a simulated fetch. Also test the page in a real browser, including a phone and a shared URL. See [release checks](DESIGN.md#release-checks).

## Prepare a public GitHub repository

Use this directory as a separate repository, outside public_html. Never initialize the entire hosting backup as a public repository. The included ignore rules exclude common generated files, private inputs and credentials. Store your own Markdown under `private/` because arbitrary Markdown files are **not** ignored.

```bash
git init
git add .gitignore README.md DESIGN.md requirements.txt build*.py show.html search-common*.js profiles examples tests
git diff --cached --stat
git diff --cached
```

Review staged files for secrets, private URLs, documents, copied code and publication rights. Choose a license you can grant for the code and demo before inviting reuse. No license has been selected on your behalf. Commit the reviewed files and push to your chosen repository. A public source repository and a published search website are separate releases. Publish dist only if its contents may be public.

## What's included

The portable site uses `books`. The separate [collection profiles](DESIGN.md#original-collection-profiles) preserve the KBD, KDBT and AQDS search designs. Their templates use local styles. The unrelated AQDS poster service, production books, credentials, archives, generated indexes and previous Gemini experiment are excluded.

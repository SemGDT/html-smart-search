(() => {
  "use strict";

  const script = document.currentScript;
  const collection = script.dataset.collection;
  const fullLetter = collection === "aqds";
  const workerUrl = new URL("search-common-worker.js", script.src);
  workerUrl.search = new URL(script.src).search;
  workerUrl.searchParams.set("collection", collection);
  let selectedSentence = "";

  const searchForm = document.getElementById("khai-thi-search");
  const keyword = document.getElementById("khai-thi-keyword");
  const statusText = document.getElementById("khai-thi-status");
  const resultsList = document.getElementById("khai-thi-results");
  const moreButton = document.getElementById("khai-thi-more");
  const letterDialog = document.getElementById("khai-thi-letter");
  const letterTitle = document.getElementById("khai-thi-letter-title");
  const letterSource = document.getElementById("khai-thi-letter-source");
  const letterBody = document.getElementById("khai-thi-letter-body");
  const previousButton = document.getElementById("khai-thi-previous");
  const nextButton = document.getElementById("khai-thi-next");
  let expandPrevious;
  let expandNext;
  const letterStatus = document.getElementById("khai-thi-letter-status");
  const copyButton = document.getElementById("khai-thi-copy");
  const shareButton = document.getElementById("khai-thi-share");
  let sharedTitle;
  let pendingLetter;
  let shareUrl;
  let openedQuery = "";
  let worker;
  let latestLetterRequest = 0;
  let latestRequest = 0;
  let timer;
  let offset = 0;

  function readSharedLink(params) {
    sharedTitle = params.get("muc");
    const file = params.get("sach");
    if (!file || !sharedTitle) return false;
    pendingLetter = {
      file, title: sharedTitle, occurrence: Number(params.get("lan") || 0),
      previousSteps: Number(params.get("truoc") || 0), nextSteps: Number(params.get("sau") || 0),
      rowOffset: Number(params.get("cau") ?? NaN),
      startPage: params.has("tu") ? Number(params.get("tu")) : null,
      endPage: params.has("den") ? Number(params.get("den")) : null
    };
    keyword.value = params.get("q") || sharedTitle;
    return true;
  }

  const suggestButton = document.getElementById("suggest-run");
  const panel = document.getElementById("suggest-panel");
  const suggestionStatus = document.getElementById("suggest-status");
  const suggestionList = document.getElementById("suggest-list");

  function clearSuggestions() {
    if (!panel) return;
    panel.hidden = true;
    suggestionList.replaceChildren();
    suggestionStatus.textContent = "";
  }

  suggestButton?.addEventListener("click", () => {
    const request = ++latestRequest;
    pendingLetter = null;
    resultsList.replaceChildren();
    moreButton.hidden = true;
    statusText.textContent = "";
    panel.hidden = false;
    suggestionList.replaceChildren();
    const description = keyword.value.trim();
    if (!description) {
      suggestionStatus.textContent = "Xin nhập vài chi tiết về câu chuyện.";
      keyword.focus();
      return;
    }
    if (description.length > 500) {
      suggestionStatus.textContent = "Xin mô tả trong 500 ký tự.";
      return;
    }
    suggestionStatus.textContent = "Đang tìm gợi ý và đối chiếu với nội dung trong sách…";
    try {
      getWorker().postMessage({request, description});
    } catch {
      suggestionStatus.textContent = "Không thể khởi động tìm kiếm.";
    }
  });

  function showSuggestions({request, suggestions, error, stage}) {
    if (request !== latestRequest) return;
    if (error) {
      suggestionStatus.textContent = error;
      return;
    }
    const loading = stage === "initial" || stage === "partial";
    suggestionStatus.textContent = loading ? "Đang tìm thêm các đoạn gần nghĩa…"
      : !suggestions.length ? "Chưa tìm thấy. Thử thêm tên riêng hoặc từ khóa tiếng Việt."
      : suggestions.some(x => x.semantic) ? "Kết quả theo từ khóa và ngữ nghĩa. Chọn Đọc để xem đoạn kinh."
      : "Kết quả theo từ khóa. Chọn Đọc để xem nội dung.";
    // Leave stable buttons in place when a later batch arrives.
    for (const [position, {query, total, result, semantic}] of suggestions.entries()) {
      const current = suggestionList.children[position];
      const key = result.rowId + ":" + (semantic ? "vector" : query);
      if (current && current.suggestionKey === key) continue;
      const item = document.createElement("li");
      const code = document.createElement("code");
      code.textContent = semantic ? "Gần nghĩa" : query;
      const read = document.createElement("button");
      const apply = document.createElement("button");
      read.type = apply.type = "button";
      read.textContent = "Đọc";
      apply.textContent = "Tìm (" + total + ")";
      read.addEventListener("click", () => openLetter(result, query));
      apply.addEventListener("click", () => {
        pendingLetter = null;
        keyword.value = query;
        requestResults(true);
        statusText.scrollIntoView({block: "start"});
      });
      const sentence = result.sentence;
      const boundary = sentence.length > 300 ? sentence.indexOf(" ", 300) : -1;
      const preview = boundary < 0 ? sentence : sentence.slice(0, boundary) + "…";
      const heading = result.section + (result.page ? " · Trang " + result.page : "");
      item.append(heading, document.createElement("br"), preview, code, read);
      if (!semantic) item.append(apply);
      item.suggestionKey = key;
      if (current) current.replaceWith(item);
      else suggestionList.append(item);
    }
    while (suggestionList.children.length > suggestions.length) suggestionList.lastElementChild.remove();
  }

  function getWorker() {
    if (!worker) {
      worker = new Worker(workerUrl);
      worker.onmessage = event => {
        if (event.data.suggestions || event.data.suggestionError) showSuggestions(event.data);
        else if (event.data.sectionId !== undefined) showLetter(event.data);
        else showResults(event);
      };
      worker.onerror = () => {
        if (suggestionStatus) suggestionStatus.textContent = "Hãy thử lại.";
        worker.terminate();
        worker = undefined;
        statusText.textContent = "Không khởi động được tìm kiếm sách. Vui lòng tải lại trang.";
        if (letterDialog.open) letterStatus.textContent = statusText.textContent;
      };
    }
    return worker;
  }

  function requestResults(reset, submitted = false) {
    clearTimeout(timer);
    if (reset) {
      clearSuggestions();
      offset = 0;
      resultsList.replaceChildren();
    }
    moreButton.hidden = true;
    const query = keyword.value.trim();
    const request = ++latestRequest;
    if (!query) {
      statusText.textContent = submitted ? "Hãy nhập từ khóa để tìm sách." : "";
      if (submitted) keyword.focus();
      return;
    }
    if (location.protocol === "file:") {
      statusText.textContent = "Hãy mở trang qua địa chỉ HTTP hoặc HTTPS để tìm sách.";
      return;
    }
    try {
      getWorker();
      statusText.textContent = "Đang tìm trong sách…";
      worker.postMessage({request, query, offset, literal: query === sharedTitle, sharedSection: pendingLetter});
    } catch {
      statusText.textContent = "Không khởi động được tìm kiếm sách trong trình duyệt này.";
    }
  }

  function showResults({data: {request, total, results, error, sharedResult}}) {
    if (request !== latestRequest) return;
    if (error) {
      statusText.textContent = error;
      return;
    }
    if (!keyword.value.trim()) return;

    const fragment = document.createDocumentFragment();
    for (const result of results) {
      const item = document.createElement("li");
      const sectionButton = document.createElement("button");
      sectionButton.type = "button";
      sectionButton.textContent = result.section;
      sectionButton.addEventListener("click", () => openLetter(result));
      item.append(result.sentence, document.createElement("br"), sectionButton,
        document.createElement("br"), citation(result.file, result.page, result.sectionPage));
      fragment.append(item);
    }
    resultsList.append(fragment);
    offset += results.length;
    statusText.textContent = total ? "Hiển thị " + offset.toLocaleString("vi") + " / " +
      total.toLocaleString("vi") + " câu phù hợp." : "Không tìm thấy câu phù hợp.";
    moreButton.hidden = offset >= total;
    if (pendingLetter) {
      pendingLetter = null;
      if (sharedResult) openLetter(sharedResult);
      else statusText.textContent = "Không tìm thấy mục được chia sẻ. " + statusText.textContent;
    }
  }

  function citation(file, page, sectionPage) {
    const filename = collection === "kbd" ? file.split("/").join(" · ") : file.split("/").pop();
    if (Array.isArray(page)) return filename + " · Trong khoảng trang " + page.join("–");
    if (page) return filename + " · Trang " + page;
    if (sectionPage) return filename + " · Đầu mục ở trang " +
      (Array.isArray(sectionPage) ? sectionPage.join("–") : sectionPage);
    return filename + " · Chưa xác định trang trong tệp";
  }

  function openLetter({sentence, section, sectionId, file, page, sectionPage, rowId, previousSteps = 0, nextSteps = 0}, searchQuery = keyword.value.trim()) {
    selectedSentence = sentence || section;
    openedQuery = searchQuery;
    letterTitle.textContent = section;
    letterSource.textContent = "Nguồn: " + citation(file, page, sectionPage);
    letterBody.textContent = "";
    if (previousButton) previousButton.hidden = true;
    if (nextButton) nextButton.hidden = true;
    letterStatus.textContent = fullLetter ? "Đang tải toàn văn…" : "Đang tải đoạn trích…";
    copyButton.disabled = true;
    shareButton.disabled = true;
    letterDialog.showModal();
    letterDialog.scrollTop = 0;
    if (!worker || sectionId === undefined) {
      letterStatus.textContent = "Vui lòng tải lại trang để đọc toàn văn.";
      return;
    }
    worker.postMessage({request: ++latestLetterRequest, sectionId, rowId, previousSteps, nextSteps});
  }

  function showLetter({request, letter, error}) {
    if (!letterDialog.open || request !== latestLetterRequest) return;
    letterStatus.textContent = error || "";
    if (error) return;
    letterTitle.textContent = letter.title;
    const view = fullLetter ? showFullLetter(letter) : showExcerpt(letter);
    copyButton.disabled = false;
    shareUrl = () => {
      const link = new URL(location.href);
      const target = new URLSearchParams({sach: letter.file, muc: letter.title});
      if (letter.occurrence) target.set("lan", letter.occurrence);
      if (fullLetter) {
        link.search = "";
        link.hash = target.toString();
        return link;
      }
      target.set("cau", letter.rowOffset);
      if (view.startPage !== null) target.set("tu", view.startPage);
      if (view.endPage !== null) target.set("den", view.endPage);
      if (view.previousSteps) target.set("truoc", view.previousSteps);
      if (view.nextSteps) target.set("sau", view.nextSteps);
      target.set("q", openedQuery);
      link.search = target.toString();
      link.hash = "";
      return link;
    };
    shareButton.disabled = false;
  }

  function showFullLetter(letter) {
    const paragraphs = letter.paragraphs[0]?.replace(/\s+/g, " ") === letter.title
      ? letter.paragraphs.slice(1) : letter.paragraphs;
    const text = paragraphs.join("\n\n");
    letterBody.textContent = text;
    if (selectedSentence === letter.title) {
      highlightSentence(letterTitle, letter.title, {index: 0, text: letter.title});
    } else {
      // The result collapses whitespace, while the full letter keeps the Word line breaks.
      const pattern = selectedSentence.split(/\s+/).map(word =>
        word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+");
      const match = new RegExp(pattern, "u").exec(text);
      if (match) highlightSentence(letterBody, text, {index: match.index, text: match[0]});
    }
  }

  function highlightSentence(container, text, match) {
    const mark = document.createElement("mark");
    mark.textContent = match.text;
    container.replaceChildren(text.slice(0, match.index), mark,
      text.slice(match.index + match.text.length));
    mark.scrollIntoView({block: "center"});
  }

  function showExcerpt({excerpt, previousSteps, nextSteps}) {
    let {suffix} = excerpt;
    const {source, startPage, endPage, page, matchEndPage, paragraphEndPage, before,
      prefix, sentence, earlier, later} = excerpt;
    const view = {startPage, endPage, previousSteps, nextSteps};
    const matchPages = page && matchEndPage && page !== matchEndPage
      ? page + "–" + matchEndPage : page ?? matchEndPage;
    function showSource() {
      letterSource.textContent = "Nguồn: " + source.filter(Boolean).join(" · ") +
        " · Bắt đầu trang " + (view.startPage ?? "chưa xác định") +
        " · Kết thúc trang " + (view.endPage ?? "chưa xác định") +
        " · Câu tìm được: trang " + (matchPages ?? "chưa xác định");
    }

    // BD1–BD3 store individual printed lines as Word paragraphs. Reflow
    // prose only in the reader so sentence offsets and shared links stay stable.
    const printedLines = collection === "kbd" && /^BD[123]$/.test(source[0]);
    function separator(left, right) {
      const paragraph = "\n\n";
      if (!printedLines) return paragraph;
      // A hyphen at the print margin can split a transliterated name.
      if (/\p{L}-$/u.test(left) && /^\p{Ll}/u.test(right)) return "";
      if (left.length < 45 || /[.!?…]([”»"])?$/u.test(left)) return paragraph;
      // Roman numerals must be complete tokens, not the first letter of “cõi”.
      if (/^(?:Chương|Phẩm|Quyển|Phần|Mục|Thiên)\s+(?:\d|[IVXLCDM]+(?=[\s.:–-]|$)|[Tt]hứ\s)/u.test(right)) return paragraph;
      if (/^\p{Ll}/u.test(right)) return " ";
      if (/[:;”»]$/u.test(left)) return paragraph;
      // Include names such as A-la-hán and parenthetical explanations.
      return /^(?:\p{Lu}(?:\p{Ll}|-\p{Ll})|\(\p{L})/u.test(right) ? " " : paragraph;
    }
    function joinLines(lines) {
      return lines.map((line, i) => i ? separator(lines[i - 1], line) + line : line).join("");
    }
    const matchedLine = prefix + sentence;
    function precedingText() {
      return before.length ? joinLines(before) + separator(before.at(-1), matchedLine) : "";
    }
    const prior = document.createTextNode(precedingText());
    const after = (matchedLine + excerpt.following).split("\n\n");
    const following = document.createTextNode(joinLines(after).slice(matchedLine.length));
    const mark = document.createElement("mark");
    mark.textContent = sentence;
    letterBody.replaceChildren(prior, prefix, mark, following);
    showSource();
    previousButton.hidden = !earlier.length;
    nextButton.hidden = !suffix.trim() && !later.length;

    expandPrevious = () => {
      const added = earlier.splice(Math.max(0, earlier.length - excerpt.previousSizes.shift()));
      if (!added.length) return;
      before.unshift(...added.map(([text]) => text));
      prior.data = precedingText();
      view.startPage = added[0][1];
      view.previousSteps++;
      showSource();
      previousButton.hidden = !earlier.length;
      letterDialog.scrollTop = 0;
    };

    expandNext = () => {
      const added = later.shift() ?? [];
      if (!suffix.trim() && !added.length) return;
      after[after.length - 1] += suffix;
      after.push(...added.map(([text]) => text));
      following.data = joinLines(after).slice(matchedLine.length);
      view.endPage = added.length ? added.at(-1)[2] : paragraphEndPage;
      view.nextSteps++;
      suffix = "";
      showSource();
      nextButton.hidden = !later.length;
    };

    if (previousSteps > 0) letterDialog.scrollTop = 0;
    else mark.scrollIntoView({block: "end"});
    return view;
  }

  previousButton?.addEventListener("click", () => expandPrevious?.());
  nextButton?.addEventListener("click", () => expandNext?.());

  shareButton.addEventListener("click", async () => {
    const request = latestLetterRequest;
    const link = shareUrl();
    const start = link.searchParams.get("tu");
    const end = link.searchParams.get("den");
    try {
      await navigator.clipboard.writeText(link.href);
      if (letterDialog.open && request === latestLetterRequest) {
        letterStatus.textContent = start && end
          ? "Đã sao chép liên kết (trang " + (start === end ? start : start + "–" + end) + ")."
          : "Đã sao chép liên kết.";
      }
    } catch {
      if (letterDialog.open && request === latestLetterRequest) {
        window.prompt("Sao chép liên kết này để chia sẻ:", link.href);
      }
    }
  });

  copyButton.addEventListener("click", async () => {
    const request = latestLetterRequest;
    const text = [letterSource.textContent, letterTitle.textContent, letterBody.textContent].filter(Boolean).join("\n\n");
    try {
      await navigator.clipboard.writeText(text);
      if (letterDialog.open && request === latestLetterRequest) letterStatus.textContent = "Đã sao chép.";
    } catch {
      if (!letterDialog.open || request !== latestLetterRequest) return;
      const range = document.createRange();
      range.setStartBefore(letterSource);
      range.setEndAfter(letterBody);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      letterStatus.textContent = "Đã chọn nội dung. Nhấn Ctrl+C hoặc ⌘+C để sao chép.";
    }
  });

  keyword.addEventListener("input", event => {
    pendingLetter = null;
    ++latestRequest;
    moreButton.hidden = true;
    resultsList.replaceChildren();
    clearTimeout(timer);
    if (suggestButton) {
      clearSuggestions();
      statusText.textContent = "";
      return;
    }
    if (!event.isComposing) timer = setTimeout(() => requestResults(true), 100);
  });
  if (!suggestButton) keyword.addEventListener("compositionend", () => requestResults(true));
  searchForm.addEventListener("submit", event => {
    if (event.submitter?.id === "khai-thi-poster-submit") return;
    event.preventDefault();
    requestResults(true, true);
  });
  moreButton.addEventListener("click", () => requestResults(false));
  window.addEventListener("hashchange", () => {
    if (!readSharedLink(new URLSearchParams(location.hash.slice(1)))) return;
    if (letterDialog.open) letterDialog.close();
    requestResults(true);
  });
  if (!readSharedLink(new URLSearchParams(location.search))) {
    readSharedLink(new URLSearchParams(location.hash.slice(1)));
  }
  requestResults(true);
})();

"use strict";

const PAGE_SIZE = 50;
const collection = new URL(self.location.href).searchParams.get("collection");
const INDEX_URL = {
  books: "books-search.json.gz",
  kbd: "daitangkinh.org/KBD/KhaiThi/kbd-search.json.gz",
  kdbt: "daitangkinh.org/KDBT/KhaiThiChoPT/kdbt-search.json.gz",
  aqds: "doc/AQDS/khai-thi-search.json.gz"
}[collection];
const fullLetter = collection === "aqds";

function tokenize(text) {
  return text.toLowerCase().normalize("NFC").match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*|[^\s]/gu) || [];
}

function isWord(token) {
  return /^[\p{L}\p{N}]/u.test(token);
}

function fold(word) {
  return word.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d");
}

function parseQuery(query) {
  const tokens = query.match(/[^()|&]+|[()|&]/g)?.map(token => token.trim())
    .filter(Boolean) || [];
  let position = 0;

  function group(depth) {
    if (depth > 20) throw new Error("Nhóm từ khóa lồng nhau quá sâu.");
    const alternatives = [];
    let required = [];
    while (position < tokens.length && tokens[position] !== ")") {
      const token = tokens[position++];
      if (token === "|" || token === "&") {
        if (!required.length || position === tokens.length ||
            [")", "|", "&"].includes(tokens[position])) {
          throw new Error("Hãy nhập từ khóa ở hai bên dấu “" + token + "”.");
        }
        if (token === "|") {
          alternatives.push(required);
          required = [];
        }
      } else if (token === "(") {
        required.push(group(depth + 1));
      } else {
        const phrase = tokenize(token);
        if (!phrase.some(isWord)) throw new Error("Hãy nhập từ khóa trong mỗi nhóm.");
        required.push(phrase);
      }
    }
    if (!required.length) throw new Error("Hãy nhập từ khóa trong mỗi nhóm.");
    alternatives.push(required);
    if (depth && tokens[position++] !== ")") throw new Error("Thiếu dấu ngoặc đóng.");
    return alternatives;
  }

  const expression = group(0);
  if (position !== tokens.length) throw new Error("Thừa dấu ngoặc đóng.");
  return expression;
}

// In printed volumes a numbered footnote can interrupt a sentence at the
// page turn. Move the note after the sentence only in the reading view.
function prepareReadingOrder(index) {
  const changes = new Map();
  index.sections.forEach(([file, , , paragraphs], section) => {
    if (!/^BD[123]\//.test(index.files[file])) return;
    for (let i = 1; i + 1 < paragraphs.length; i++) {
      const [note, page] = paragraphs[i];
      if (!page || !/^\d+\.\s/.test(note)) continue;
      const [left, , endPage] = paragraphs[i - 1];
      const [right, nextPage] = paragraphs[i + 1];
      if (endPage !== page || nextPage !== page + 1 || /[.!?…:;]$/.test(left)
          || !/^\p{Ll}[^.!?]*[.!?]$/u.test(right)) continue;
      if (!changes.has(section)) changes.set(section, new Map());
      const moved = changes.get(section);
      const label = "Chú thích trang " + page + " – ";
      paragraphs[i] = paragraphs[i + 1];
      paragraphs[i + 1] = [label + note, nextPage, nextPage];
      moved.set(i, [i + 1, label.length]);
      moved.set(i + 1, [i, 0]);
      i++;
    }
  });
  // Keep the sentence IDs, original page citations and vector offsets intact.
  for (const [section, , , pos] of index.rows) {
    const change = changes.get(section)?.get(pos[0]);
    if (!change) continue;
    pos[0] = change[0];
    pos[1] += change[1];
    pos[2] += change[1];
  }
}

// Printed Kinh titles can occupy two Word paragraphs. Keep both original
// row IDs for shared URLs and use the full heading for phrase searches.
function prepareTitles(index) {
  if (collection !== "kbd") return index;
  prepareReadingOrder(index);
  index.wrappedTitles = new Map();
  index.contentsRows = new Set();
  index.rows.forEach(([section, text, page, position], id) => {
    if (!/^Kinh \d+:/iu.test(text)) return;
    if (page == null && /\.{3,}\s*\d+$/.test(index.sections[section][3][position[0]][0])) {
      index.contentsRows.add(id);
    }
    const next = index.rows[id + 1];
    if (!page || /[.!?]$/.test(text) || !next || next[0] !== section ||
        next[3][0] !== position[0] + 1 || !/^[^:]{1,100}\.$/.test(next[1])) return;
    const title = text + (text.endsWith("-") ? "" : " ") + next[1];
    index.wrappedTitles.set(id, title);
  });
  return index;
}

function search(index, expression) {
  const cache = new Map();

  function phraseMatches(words) {
    const phrase = words.join(" ");
    if (cache.has(phrase)) return cache.get(phrase);
    const folded = words.map(fold);
    const exact = words.map((word, index) => word !== folded[index]);
    const lists = folded.filter(isWord).map(word => Object.hasOwn(index.postings, word) ? index.postings[word] : []);
    lists.sort((left, right) => left.length - right.length);
    const candidates = lists[0];
    const required = lists.slice(1).map(list => new Set(list));
    const hits = new Set(words.length === 1 && !exact[0] ? candidates : candidates.filter(id => {
      if (!required.every(ids => ids.has(id))) return false;
      return containsPhrase(index.rows[id][1]);
    }));
    function containsPhrase(text) {
      const sentence = tokenize(text);
      const foldedSentence = sentence.map(fold);
      for (let i = 0; i <= sentence.length - words.length; i++) {
        if (words.every((word, j) => exact[j]
          ? sentence[i + j] === word : foldedSentence[i + j] === folded[j])) return true;
      }
      return false;
    }
    if (index.wrappedTitles && words.length > 1) {
      for (const [id, title] of index.wrappedTitles) {
        if (!hits.has(id + 1) && containsPhrase(title)) hits.add(id);
      }
    }
    cache.set(phrase, hits);
    return hits;
  }

  function evaluate(alternatives) {
    const matches = new Set();
    for (const required of alternatives) {
      const sets = required.map(term => typeof term[0] === "string"
        ? phraseMatches(term) : evaluate(term));
      sets.sort((left, right) => left.size - right.size);
      for (const id of sets[0]) {
        if (sets.every(set => set.has(id))) matches.add(id);
      }
    }
    return matches;
  }

  const ids = Array.from(evaluate(expression));
  return ids.sort((a, b) => (index.contentsRows?.has(a) - index.contentsRows?.has(b)) || a - b);
}

// Each expansion includes at most five printed pages, counting the current page.
function previousStart(paragraphs, from, page) {
  // Estimate five pages only when the document has no page markers.
  let remaining = 5 * 3200;
  let i = from;
  while (i > 0) {
    const [text, candidate] = paragraphs[i - 1];
    if (page == null) {
      remaining -= text.length + 2;
      if (remaining < 0 && i < from) break;
    } else if (candidate == null || candidate < page - 4 || candidate > page) break;
    // A printed ornament separates individual stories within a Kinh.
    // On a second click cross the separator immediately above the current story.
    if (collection === "kbd" && i < from && /^[-–—]\s*o\s*o\s*o\s*[-–—]$/i.test(text)) break;
    i--;
    if (collection === "kbd" && /^Kinh\s+\d+\s*:/iu.test(text)) break;
    if (/^(?:\(\d+\)|\d+\s*[-–—.):]|\d+$|[IVXLCDM]+[.)]\s|(?:chương|phẩm|quyển|phần|mục|thiên)\s+(?:\d+|[IVXLCDM]+(?=\s|[.:–-]|$)|thứ\s+\S+))/iu.test(text)) break;
  }
  return i;
}

function excerptFor(index, sectionId, rowId, previousSteps, nextSteps) {
  const row = index.rows[rowId];
  if (!row || row[0] !== sectionId || !row[3]) return null;
  const [, , page, [paragraphId, start, end, matchEndPage]] = row;
  const [, , , paragraphs, source] = index.sections[sectionId];
  const [paragraph, , paragraphEndPage] = paragraphs[paragraphId];
  let first = paragraphId;
  if (collection === "kbd" && paragraphId > 0 && /^Chú thích trang \d+ – /.test(paragraphs[paragraphId + 1]?.[0])) {
    first--; // A direct hit on the continuation also needs the start of the sentence.
  }
  // Use the same boundaries for shared links and live clicks.
  const previousSizes = [];
  let cursor = first;
  while (cursor > 0) {
    const prior = previousStart(paragraphs, cursor, cursor === paragraphId ? page : paragraphs[cursor][1]);
    if (prior === cursor) break;
    if (previousSteps > 0) {
      first = prior;
      previousSteps--;
    } else {
      previousSizes.push(cursor - prior);
    }
    cursor = prior;
  }
  // Keep existing three-paragraph steps intact at section boundaries.
  const later = [];
  const file = index.sections[sectionId][0];
  for (let i = sectionId; i < index.sections.length && index.sections[i][0] === file; i++) {
    const body = index.sections[i][3];
    for (let j = i === sectionId ? paragraphId + 1 : 0; j < body.length; j += 3) {
      later.push(body.slice(j, j + 3));
    }
  }
  const suffix = paragraph.slice(end);
  if (suffix.trim() && paragraphId === paragraphs.length - 1) later.unshift([]);
  const expanded = later.splice(0, nextSteps).flat();
  return {
    source,
    startPage: paragraphs[first][1],
    endPage: nextSteps ? (expanded.at(-1)?.[2] ?? paragraphEndPage) : matchEndPage,
    page,
    matchEndPage,
    paragraphEndPage,
    before: paragraphs.slice(first, paragraphId).map(([text]) => text),
    prefix: paragraph.slice(0, start),
    sentence: paragraph.slice(start, end),
    following: nextSteps ? suffix + expanded
      .map(([text]) => "\n\n" + text).join("") : "",
    earlier: paragraphs.slice(cursor, first),
    previousSizes,
    suffix: nextSteps ? "" : suffix,
    later
  };
}

function validSteps(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= 100000;
}

// English hints and Vietnamese alternatives. Each line is one concept.
const concepts = [
  ["father|dad|daddy", "cha|nguoi cha|thân phụ"],
  ["mother|mom", "mẹ|từ mẫu"],
  ["child|children|son|boy|kid", "đứa con|con trai|đứa bé|chú bé|con của|con ta"],
  ["daughter|girl", "con gái|bé gái|thiếu nữ"],
  ["passed away|died|death|dead|deceased|dies", "chết|qua đời|mạng chung|lâm chung|từ trần"],
  ["rebirth|reborn|reincarnation|new life|new environment|heaven|afterlife", "sinh lên|cõi trời|sinh thiên|tái sinh|đời sau|kiếp sau"],
  ["grief|grieving|pain|sorrow|crying|sad|mourns", "đau khổ|buồn thương|khóc|sầu khổ|áo não|thương nhớ"],
  ["looking for|searching|seeking|looks for", "tìm con|tìm kiếm|đi tìm|tìm cho"],
  ["happy|enjoying|joy", "vui sướng|vui vẻ|an vui|sung sướng|vui mừng"],
  ["former life|past life", "đời trước|kiếp trước|tiền thân"],
  ["king|ruler", "vua|quốc vương|đại vương"],
  ["prince", "thái tử|vương tử"], ["monk", "tỳ-kheo|sa-môn|vị tăng"],
  ["buddha", "đức phật|thế tôn|như lai"], ["merchant", "thương nhân|người buôn|thương chủ"],
  ["jewel|jade|pearl", "ngọc|châu báu"], ["sell|selling|sold", "bán|buôn"],
  ["blind", "mù|đui"], ["tiger", "hổ|cọp"], ["elephant", "voi|tượng vương"],
  ["deer", "nai|hươu"], ["cow|ox", "bò|trâu"], ["snake", "rắn|độc xà"],
  ["charity|giving|donate", "bố thí|cúng dường"], ["karma", "nghiệp báo|quả báo|nhân quả"],
  ["hell", "địa ngục|diêm vương"], ["rescue|save", "cứu|cứu mạng"],
  ["wife", "vợ|phu nhân"], ["husband", "chồng|phu quân"]
];

// The binary is built by build_search_vectors.py. A shared download lets a
// newer request take over without fetching the same book twice.
let vectorPromise;
let latestSuggestion;
let onVectorChunk;

function parseVectors(buffer, index) {
  const view = new DataView(buffer);
  const end = 8 + view.getUint32(4, true);
  if (view.getUint32(0) !== 0x4c534131 || end > buffer.byteLength) throw Error("LSA header");
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8, end - 8)));
  const {dim, count, terms} = meta;
  let signature = 2166136261;
  for (const row of index.rows) signature = Math.imul(signature ^ (row[0] + row[1].length), 16777619);
  const start = end + terms.length * (4 + dim);
  if (meta.book !== collection || meta.rows !== index.rows.length || meta.signature !== (signature >>> 0)
      || dim !== 96 || start + count * (dim + 4) !== buffer.byteLength) throw Error("Stale LSA index");
  const starts = new Uint32Array(buffer, start, count);
  if (starts[0] !== 0 || starts.some((n,i) => n >= meta.rows || (i && n <= starts[i-1]))) throw Error("LSA offsets");
  return {dim, starts, terms:new Map(terms.map((term,i) => [term,i])),
    scales:new Float32Array(buffer, end, terms.length),
    projection:new Int8Array(buffer, end + 4 * terms.length, terms.length * dim),
    vectors:new Int8Array(buffer, start + 4 * count)};
}

async function downloadVectors(index) {
  const url = new URL(collection + "-vectors.bin", self.location.href);
  url.search = new URL(self.location.href).search;
  const response = await fetch(url.href, {cache:"no-cache", signal: self.AbortSignal?.timeout?.(60000)});
  if (!response.ok) throw Error("LSA download");
  const size = Number(response.headers.get("Content-Length"));
  if (!response.body?.getReader || !size || response.headers.get("Content-Encoding")) {
    return parseVectors(await response.arrayBuffer(), index);
  }
  if (size < 8 || size > 64000000) throw Error("LSA size");
  const buffer = new ArrayBuffer(size);
  const bytes = new Uint8Array(buffer);
  const reader = response.body.getReader();
  let n = 0, model, passageOffset;
  for (;;) {
    const {value, done} = await reader.read();
    if (done) break;
    bytes.set(value, n);
    n += value.length;
    // Wait for the vocabulary, projection and all passage offsets.
    if (passageOffset === undefined && n >= 8) {
      const end = 8 + new DataView(buffer).getUint32(4, true);
      if (n >= end) {
        const meta = JSON.parse(new TextDecoder().decode(bytes.subarray(8, end)));
        passageOffset = end + meta.terms.length * (4 + meta.dim) + 4 * meta.count;
      }
    }
    if (!model && n >= passageOffset) model = parseVectors(buffer, index);
    if (model && n < size) onVectorChunk?.(model, Math.floor((n - model.vectors.byteOffset) / model.dim));
  }
  if (n !== size || !model) throw Error("Incomplete LSA index");
  return model;
}

function semanticTerms(text) {
  const words = fold(text.toLowerCase()).match(/[a-z0-9]+/g) || [];
  return words.concat(words.slice(1).map((w,i) => words[i] + " " + w));
}

function projectQuery(model, description) {
  const frequencies = new Map();
  for (const term of semanticTerms(description)) {
    const i = model.terms.get(term);
    if (i !== undefined) frequencies.set(i, (frequencies.get(i) || 0) + 1);
  }
  const vector = new Float32Array(model.dim);
  for (const [i, count] of frequencies) {
    const scale = (1 + Math.log(count)) * model.scales[i];
    for (let j = 0; j < model.dim; j++) vector[j] += model.projection[i * model.dim + j] * scale;
  }
  const norm = Math.hypot(...vector);
  return norm ? vector.map(v => v / norm) : null;
}

function sendSuggestions(index, request, items, stage) {
  const suggestions = items.map(item => {
    const [sectionId, sentence, page] = index.rows[item.id];
    const [fileId, section, sectionPage] = index.sections[sectionId];
    const result = {sectionId, sentence: index.wrappedTitles?.get(item.id) || sentence,
      page, section, sectionPage, file:index.files[fileId], rowId:item.id,
      nextSteps: index.wrappedTitles?.has(item.id) ? 1 : 0};
    return {...item, result};
  });
  self.postMessage({request, suggestions, stage});
}

function count(n) {
  let total = 0;
  while (n) { n &= n - 1; total++; }
  return total;
}

async function smartSuggestions(index, description, request) {
  const evidence = new Uint16Array(index.rows.length);
  const local = suggest(index, description, evidence);
  if (new URL(self.location.href).searchParams.get("vectors") === "off") {
    sendSuggestions(index, request, local, "local");
    return;
  }
  sendSuggestions(index, request, local, "initial");
  let vector, cursor = 0, top = [], previousUpdate = 0;
  const terms = new Set(semanticTerms(description));
  // One compact mask per row gives credit for distinctive terms occurring
  // together, even when the passage spans multiple printed lines.
  const anchors = new Uint16Array(index.rows.length);
  const distinctive = [...terms].filter(t => !t.includes(" ") && Object.hasOwn(index.postings, t)
    && !/^(lam|sao|khi|de|da|bi|cua|o|la|va|mot|nao|cho|duoc|nguoi|nhung)$/.test(t));
  distinctive.sort((a,b) => index.postings[a].length - index.postings[b].length);
  distinctive.slice(0, 16).forEach((t,i) => {
    for (const id of index.postings[t]) anchors[id] |= 1 << i;
  });
  function scan(model, end, final = false) {
    if (latestSuggestion !== request) return;
    if (vector === undefined) vector = projectQuery(model, description);
    if (!vector) {
      if (final) sendSuggestions(index, request, local, "local");
      return;
    }
    for (; cursor < end; cursor++) {
      let score = 0;
      const base = cursor * model.dim;
      for (let j = 0; j < model.dim; j++) score += model.vectors[base+j] * vector[j];
      // Rank by cosine similarity plus coverage of distinct query concepts.
      const last = model.starts[cursor+1] ?? index.rows.length;
      let coverage = 0, overlap = 0;
      for (let i = model.starts[cursor]; i < last; i++) {
        coverage |= evidence[i];
        overlap |= anchors[i];
      }
      if (score < 8 || (!coverage && !overlap && score < 60)) continue;
      score += 12 * count(coverage) + 18 * count(overlap);
      if (top.length === 20 && score <= top[19].score) continue;
      top.push({score, passage:cursor});
      top.sort((a,b) => b.score - a.score);
      if (top.length > 20) top.pop();
    }
    if (!final && (!top.length || Date.now() - previousUpdate < 350)) return;
    previousUpdate = Date.now();
    // Keep the strongest lexical results, then add distinct related passages.
    const items = local.slice(0, 1);
    for (const {passage} of top) {
      const first = model.starts[passage];
      const last = model.starts[passage+1] ?? index.rows.length;
      if (items.some(x => x.id >= first && x.id < last)) continue;
      let id = first, best = -1;
      for (let i = first; i < last; i++) {
        const words = new Set(semanticTerms(index.rows[i][1]));
        let score = 2 * count(evidence[i]) + count(anchors[i]);
        for (const w of words) if (terms.has(w)) score += w.includes(" ") ? 3 : 1;
        if (score > best) { best = score; id = i; }
      }
      if ((best === 0 && distinctive.length) || index.contentsRows?.has(id) || items.some(x => index.rows[x.id][1] === index.rows[id][1])) continue;
      // Use a valid literal fragment for shared links, even if the description
      // contains parentheses or other search operators.
      const query = index.rows[id][1].match(/[\p{L}\p{N}]+(?: +[\p{L}\p{N}]+){0,6}/u)?.[0];
      if (!query) continue;
      items.push({id, semantic:true, query});
      if (items.length === 5) break;
    }
    for (const hit of local.slice(1)) {
      if (items.length >= 5) break;
      if (!items.some(x => x.id === hit.id)) items.push(hit);
    }
    sendSuggestions(index, request, items, final ? "done" : "partial");
  }
  onVectorChunk = scan;
  try {
    vectorPromise ??= downloadVectors(index).catch(error => { vectorPromise = null; throw error; });
    const model = await vectorPromise;
    scan(model, model.starts.length, true);
  } catch {
    if (request === latestSuggestion) sendSuggestions(index, request, local, "local");
  } finally {
    if (onVectorChunk === scan) onVectorChunk = null;
  }
}

function suggest(index, description, masks = new Uint16Array(index.rows.length)) {
  const clean = text => fold(tokenize(text).filter(isWord).join(" "));
  const input = " " + clean(description).replace(/\bnew like\b/g, "new life") + " ";
  const groups = [];
  const covered = new Set();
  // Give explicit names more weight than common words in a description.
  for (const aliases of [
    ["a di da", "a-di-da", "vo luong tho", "vo-luong-tho"],
    ["thich ca", "thich-ca", "thich ca mau ni", "thich-ca-mau-ni"]
  ]) {
    const name = aliases.map(clean).find(t => input.includes(" " + t + " "));
    if (!name) continue;
    name.split(" ").forEach(w => covered.add(w));
    groups.push(aliases.map(fold));
  }
  const nameMask = (1 << groups.length) - 1;
  const family = / (cha|me|phu vuong) /.test(input) && input.includes(" con ");
  const familyMask = family ? 1 << groups.length : 0;
  if (family) {
    groups.push(["con trai", "con gai", "vuong tu", "thai tu", "phu vuong", "than phu", "cha con", "me con"]);
  }
  if (nameMask) covered.add("phat");
  for (const [english, vietnamese] of concepts) {
    const terms = vietnamese.split("|").map(clean);
    const hits = [...english.split("|"), ...terms].filter(t => input.includes(" " + t + " "));
    if (!hits.length) continue;
    for (const hit of hits) hit.split(" ").forEach(w => covered.add(w));
    groups.push(terms);
  }
  // Keep uncommon names and other words actually present in this book.
  const tokens = [...new Set(input.trim().split(" "))].filter(w =>
    !covered.has(w) && Object.hasOwn(index.postings, w) && !/^(a|an|to|in|the|is|now|his|her|and|of|for|co|mot|la|lam|de|sao|khi|va|da|bi|ve|nguoi|cau|chuyen|truyen|tim|khi|duoc|cho|voi|rat|o|cua)$/.test(w));
  tokens.sort((a,b) => index.postings[a].length - index.postings[b].length);
  for (const word of tokens.slice(0, 5)) groups.push([word]);
  const phrases = groups.slice(0, 12).map(g => "(" + g.join(" | ") + ")");

  phrases.forEach((q, i) => {
    for (const id of search(index, parseQuery(q))) masks[id] |= 1 << i;
  });
  const ranked = [];
  for (let id = 0; id < masks.length; id++) {
    if (!masks[id]) continue;
    let nearby = masks[id];
    for (let j = Math.max(0,id-12); j <= Math.min(id+12,masks.length-1); j++) {
      if (index.rows[j][0] === index.rows[id][0]) nearby |= masks[j];
    }
    const score = 3 * count(nearby) + 3 * count(masks[id])
      + 12 * count(masks[id] & nameMask) + (masks[id] & familyMask ? 8 : 0);
    ranked.push({id, score});
  }
  ranked.sort((a,b) => b.score - a.score);
  const suggestions = [], used = new Set();
  // Try the complete title before broadening to related terms.
  if (input.trim()) {
    const query = "(" + input.trim() + ")";
    const ids = search(index, parseQuery(query));
    if (ids.length) {
      // Prefer the named section over a passing reference in an introduction.
      const heading = collection === "kdbt" ? ids.find(id => {
        const [section, , , position] = index.rows[id];
        return position[0] === 0 && index.sections[section][1] === index.sections[section][3][0][0].replace(/\s+/g, " ");
      }) : undefined;
      suggestions.push({query, total: ids.length, id: heading ?? ids[0]});
      used.add(query);
    }
  }
  for (const {id} of ranked.slice(0, 150)) {
    const groupsHere = phrases.filter((q,i) => masks[id] & (1 << i));
    const query = groupsHere.join(" ");
    if (used.has(query)) continue;
    used.add(query);
    // The same sentence must match every selected group.
    const required = masks[id];
    let total = 0;
    for (const mask of masks) if ((mask & required) === required) total++;
    suggestions.push({query, total, id});
    if (suggestions.length === 5) break;
  }
  return suggestions;
}

let indexPromise;
let previousQuery;
let previousLiteral;
let matches;

self.onmessage = async ({data: {request, description, query, offset, sectionId, rowId, previousSteps = 0, nextSteps = 0, literal, sharedSection}}) => {
  try {
    if (!indexPromise) {
      indexPromise = fetch(INDEX_URL, {cache: "no-cache"}).then(response => {
        if (!response.ok) throw new Error("Index unavailable");
        if (response.headers.get("Content-Encoding") === "gzip") return response.json();
        return new Response(response.body.pipeThrough(new DecompressionStream("gzip"))).json();
      }).then(prepareTitles).catch(() => {
        indexPromise = undefined;
        throw new Error("Không tải được dữ liệu Khai Thị. Vui lòng thử lại.");
      });
    }
    const index = await indexPromise;
    if (description !== undefined) {
      latestSuggestion = request;
      await smartSuggestions(index, description, request);
      return;
    }
    if (sectionId !== undefined) {
      const [fileId, title, page, paragraphs] = index.sections[sectionId] || [];
      if (!paragraphs) throw new Error("Cần cập nhật chỉ mục Khai Thị để đọc toàn văn.");
      let occurrence = 0;
      for (let i = 0; i < sectionId; i++) {
        const [otherFile, otherTitle] = index.sections[i];
        if (otherFile === fileId && otherTitle === title) occurrence++;
      }
      if (fullLetter) {
        self.postMessage({request, sectionId, letter: {file: index.files[fileId], title, page, paragraphs, occurrence}});
        return;
      }
      if (paragraphs[0][2] === undefined) throw new Error("Cần cập nhật chỉ mục tìm kiếm.");
      if (!validSteps(previousSteps) || !validSteps(nextSteps)) throw new Error("Liên kết có phạm vi không hợp lệ.");
      const excerpt = excerptFor(index, sectionId, rowId, previousSteps, nextSteps);
      if (!excerpt) throw new Error("Không tìm thấy đoạn được chọn.");
      const rowOffset = rowId - index.rows.findIndex(row => row[0] === sectionId);
      const letter = {file: index.files[fileId], title, occurrence, excerpt, rowOffset, previousSteps, nextSteps};
      self.postMessage({request, sectionId, letter});
      return;
    }
    if (!query) {
      self.postMessage({request, total: 0, results: []});
      return;
    }
    if (query !== previousQuery || literal !== previousLiteral) {
      const tokens = literal ? tokenize(query) : [];
      matches = literal ? (tokens.some(isWord) ? search(index, [[tokens]]) : [])
        : search(index, parseQuery(query));
      previousQuery = query;
      previousLiteral = literal;
    }
    const results = matches.slice(offset, offset + PAGE_SIZE).map(id => {
      const [sectionId, sentence, page] = index.rows[id];
      const [fileId, section, sectionPage] = index.sections[sectionId];
      return {file: index.files[fileId], section, sentence: index.wrappedTitles?.get(id) || sentence, page, sectionPage, sectionId, rowId: id, nextSteps: index.wrappedTitles?.has(id) ? 1 : 0};
    });
    let sharedResult;
    if (sharedSection) {
      const fileId = index.files.indexOf(sharedSection.file);
      let occurrence = 0;
      let id = index.sections.findIndex(([file, title]) =>
        file === fileId && title === sharedSection.title && occurrence++ === sharedSection.occurrence);
      // Older shared URLs identify a printed page by its former running header.
      let legacyRow;
      if (id < 0 && sharedSection.occurrence === 0 && Number.isSafeInteger(sharedSection.rowOffset)
          && sharedSection.rowOffset > 0) {
        const link = index.pageLinks?.find(([file, title]) => file === fileId && title === sharedSection.title);
        if (link) {
          const [, , firstRow, removed] = link;
          const offset = sharedSection.rowOffset;
          legacyRow = firstRow + offset - 1 - removed.filter(position => position < offset).length;
          const row = index.rows[legacyRow];
          if (row && index.sections[row[0]][0] === fileId) id = row[0];
        }
      }
      if (id >= 0 && fullLetter) {
        sharedResult = {sectionId: id, section: sharedSection.title,
          file: sharedSection.file, sectionPage: index.sections[id][2]};
      } else if (id >= 0) {
        const section = index.sections[id];
        sharedResult = {sectionId: id, section: section[1],
          file: sharedSection.file, sectionPage: section[2]};
        const rowId = legacyRow ?? (index.rows.findIndex(row => row[0] === id) + sharedSection.rowOffset);
        const {previousSteps = 0, nextSteps = 0} = sharedSection;
        const excerpt = validSteps(previousSteps) && validSteps(nextSteps)
          ? excerptFor(index, id, rowId, previousSteps, nextSteps) : null;
        if (excerpt && (legacyRow !== undefined ||
            excerpt.endPage === sharedSection.endPage)) {
          sharedResult.rowId = rowId;
          sharedResult.previousSteps = previousSteps;
          sharedResult.nextSteps = nextSteps;
          sharedResult.page = excerpt.page;
        } else {
          sharedResult = undefined;
        }
      }
    }
    self.postMessage({request, total: matches.length, results, sharedResult});
  } catch (error) {
    self.postMessage({request, sectionId, suggestionError: description !== undefined, error: error.message});
  }
};

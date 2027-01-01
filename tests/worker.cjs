// Run after "python build.py examples". Exercise the actual worker without a server.
const fs = require('node:fs');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const path = require('node:path');
const root = path.join(__dirname, '..', 'dist');
const read = name => fs.readFileSync(path.join(root, name));
const href = 'https://example.invalid/library/search-common-worker.js?collection=books';

function reader(fault) {
  const messages = [];
  const ctx = {console, URL, Response, DecompressionStream, TextDecoder,
    self: {location: {href}, postMessage: m => messages.push(m)},
    fetch: async url => {
      const parsed = new URL(url,href);
      assert.equal(parsed.origin, 'https://example.invalid');
      const file = path.basename(parsed.pathname);
      assert(['books-search.json.gz','books-vectors.bin'].includes(file));
      const bytes = read(file);
      if (file.endsWith('.bin')) {
        if (fault === 'offline') return new Response('', {status:404});
        if (fault === 'stale') bytes[0] = 0;
      }
      return new Response(bytes, {headers:{'Content-Length':String(bytes.length)}});
    }
  };
  vm.runInNewContext(read('search-common-worker.js').toString(),ctx);
  return async data => {
    messages.length = 0;
    await ctx.self.onmessage({data:{request:1, offset:0, ...data}});
    assert(messages.length);
    return messages.slice();
  };
}

(async () => {
  const send = reader();
  const [search] = await send({query:'(lai do) (hoc tro | khach)'});
  assert(search.total > 0);
  assert.equal((await send({query:'lại đò'}))[0].total, 0);
  assert((await send({query:'(hoc tro'}))[0].error);
  const {sectionId,rowId} = search.results[0];
  const {letter} = (await send({sectionId,rowId,nextSteps:1}))[0];
  assert.match(letter.excerpt.sentence,/lái đò/);
  const [reopened] = await send({query:'lai do',sharedSection:{
    file:letter.file,title:letter.title,occurrence:letter.occurrence,rowOffset:letter.rowOffset,
    startPage:null,endPage:null,nextSteps:1}});
  assert.equal(reopened.sharedResult.rowId,rowId);
  const description = 'học trò qua sông';
  const stages = await send({description});
  assert.equal(stages[0].stage,'initial');
  assert.equal(stages.at(-1).stage,'done');
  assert(stages.at(-1).suggestions.some(s=>s.semantic));
  for (const fault of ['offline','stale']) {
    const result = (await reader(fault)({description})).at(-1);
    assert.equal(result.stage,'local');
    assert(result.suggestions.length);
  }
  console.log('PASS: keywords, accents, invalid syntax, excerpt, shared link, LSA and fallback');
})().catch(e=>{console.error(e);process.exitCode=1});

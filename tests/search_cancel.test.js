const test = require('node:test');
const assert = require('node:assert');
const { Searcher } = require('../plugin/core/search');
const { tempSettings } = require('./helpers');

test('aborting a search cancels its site requests and caches nothing', async () => {
    let seen = null;
    const fetchFn = (url, opts = {}) => new Promise((_, reject) => {
        seen = opts.signal;
        opts.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    });
    const s = new Searcher(tempSettings({ pixabayKey: 'k' }), fetchFn);
    const ctl = new AbortController();
    const p = s.search({ site: 'pixabay', kind: 'video', query: 'sea', signal: ctl.signal });
    await new Promise(r => setTimeout(r, 20));
    ctl.abort();
    const r = await p;
    assert.equal(r.cancelled, true);
    assert.deepEqual(r.errors, []);
    assert.equal(seen.aborted, true);
    assert.equal(s.cache.size, 0);
});

test('a site answer the parser trips on shows a plain error, not a code message', async () => {
    const fetchFn = async () => ({ ok: true, status: 200, headers: { get: () => 'application/json' },
        json: async () => ({ videos: [{ id: 1, video_files: [null] }] }), text: async () => '{}' });
    const s = new Searcher(tempSettings({ pexelsKey: 'k' }), fetchFn);
    const r = await s.search({ site: 'pexels', kind: 'video', query: 'sea' });
    assert.equal(r.errors.length, 1);
    assert.equal(r.errors[0].message, 'Pexels sent results that could not be read.');
});

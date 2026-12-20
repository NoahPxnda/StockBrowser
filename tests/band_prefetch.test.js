'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const app = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8').replace(/\r\n/g, '\n');
const from = app.indexOf('    const bandAnswers = new Map();');
const source = app.slice(from, app.indexOf('    function startBandLoad(f)', from));
const load = openPlaylist => new Function('api', 'LV', 'warmPics', 'capSize', `${source}\nreturn { fetchBands, bandAnswers };`)(
    { openPlaylist }, { isFranchise: i => i.franchise }, async () => {}, () => {});
const fr = (key, source = 'folders') => ({ key, source, franchise: true });

test('Library franchises are read before drawing, once, and nothing else is', async () => {
    const asked = [];
    const b = load(async key => { asked.push(key); return { items: [] }; });
    const items = [fr('a'), fr('online', 'youtube'), { key: 'album', source: 'folders' }, fr('b')];
    await b.fetchBands(items);
    await b.fetchBands(items);
    assert.deepStrictEqual(asked, ['a', 'b']);
    assert.deepStrictEqual([...b.bandAnswers.keys()], ['a', 'b']);
});

test('a failed or never-ending franchise does not hold up the page', async () => {
    const b = load(key => key === 'bad' ? Promise.reject(new Error('gone')) : new Promise(() => {}));
    await b.fetchBands([fr('bad'), fr('slow')], 20);
    assert.strictEqual(b.bandAnswers.size, 0);
});

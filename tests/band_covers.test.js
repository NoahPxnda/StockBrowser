const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
const slice = (from, to) => source.slice(source.indexOf(from), source.indexOf(to));

test('a shut franchise band fetches its header covers itself', async () => {
    const asked = [];
    const h = () => ({ style: {}, classList: { remove() {} } }), LV = { coverTint: () => 1 };
    const api = { localThumb: async key => { asked.push(key); return key === 'none' ? null : `${key}.jpg`; } };
    const ctx = vm.createContext({ h, LV, api, fileUrl: p => `file:${p}` });
    vm.runInContext(slice('    // A card\'s picture', '    function coverEl') + '\nthis.thumbs = bandThumbs;', ctx);
    const albums = [{ key: 'a', source: 'folders' }, { key: 'b', source: 'folders', localThumb: 'known.jpg' }, { key: 'none', source: 'folders' }];
    const first = ctx.thumbs(albums), again = ctx.thumbs(albums); // a repaint while the first answer is pending
    await new Promise(setImmediate);
    for (const nodes of [first, again]) assert.deepEqual([...nodes].map(n => n.style.backgroundImage), ['url("file:a.jpg")', 'url("file:known.jpg")', undefined]);
    assert.deepEqual(asked, ['a', 'none'], 'each missing cover is asked for once');
    assert.equal(albums[0].localThumb, 'a.jpg');
});

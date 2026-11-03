const test = require('node:test');
const assert = require('node:assert');
const { Library } = require('../plugin/core/library');
const { format, STYLES } = require('../plugin/core/credits');
const { tempSettings } = require('./helpers');

const CLIPS = [
    { title: 'Thunder 01', author: 'Jo', site: 'Wikimedia Commons', license: 'CC BY-SA 4.0', link: 'https://commons.example/t', credit: true },
    { title: 'Sky', author: 'Ana', site: 'Pexels', license: 'Pexels License', link: 'https://pexels.example/1', credit: false },
    { title: 'Sea', author: 'Ana', site: 'Pexels', license: 'Pexels License', link: 'https://pexels.example/2', credit: false },
    { title: 'Piano', author: 'Marta', site: 'Pixabay', license: 'Pixabay Content License', link: 'https://pixabay.example/p', credit: true, usage: 'Music by Marta from Pixabay' },
];

test('credits: YouTube block has a heading and one line per clip, grouped by site', () => {
    assert.deepStrictEqual(Object.keys(STYLES), ['youtube', 'endcard', 'lines']);
    assert.strictEqual(format(CLIPS, 'youtube'), [
        'Credits', '',
        'Pexels',
        '- "Sky" by Ana – Pexels License – https://pexels.example/1',
        '- "Sea" by Ana – Pexels License – https://pexels.example/2',
        '',
        'Pixabay',
        '- Music by Marta from Pixabay',
        '',
        'Wikimedia Commons',
        '- "Thunder 01" by Jo – CC BY-SA 4.0 – https://commons.example/t',
    ].join('\n'));
});

test('credits: end card lists each name once per site, no links; plain lines keep the old format', () => {
    assert.strictEqual(format(CLIPS, 'endcard'), 'Pexels: Ana\nPixabay: Marta\nWikimedia Commons: Jo');
    assert.strictEqual(format([{ site: 'NASA', title: 'x' }], 'endcard'), 'NASA');
    const lines = format(CLIPS, 'lines').split('\n');
    assert.strictEqual(lines[0], '"Thunder 01" by Jo (Wikimedia Commons), CC BY-SA 4.0 – https://commons.example/t');
    assert.strictEqual(lines[3], 'Music by Marta from Pixabay'); // the site's own text replaces the line
    assert.strictEqual(format([], 'youtube'), '');
});

function asset(id, extra = {}) {
    return { key: `pexels:video:${id}`, source: 'pexels', id, kind: 'video', title: `clip ${id}`, tags: 'sky', author: 'Ana', license: 'Pexels License', variants: [{ quality: '720p', url: `https://x/${id}.mp4` }], ...extra };
}

test('collections: create, star, rename, remove and delete, kept in the library index', () => {
    const lib = new Library(tempSettings());
    const a = lib.createCollection('  Project X   b-roll ');
    assert.strictEqual(lib.createCollection('project x b-roll'), a, 'same name (any case) gives the same collection');
    const b = lib.createCollection('whooshes');
    lib.addToCollection(a, asset('1', { downloaded: '720p', localFile: 'C:/x.mp4' }));
    lib.addToCollection(a, asset('2'));
    lib.addToCollection(a, asset('1', { title: 'clip 1 renamed' })); // already there: refreshed, keeps its place
    lib.addToCollection(b, asset('2'));

    assert.deepStrictEqual(lib.collections(), [
        { id: a, name: 'Project X b-roll', keys: ['pexels:video:1', 'pexels:video:2'] },
        { id: b, name: 'whooshes', keys: ['pexels:video:2'] },
    ]);
    const items = lib.collectionItems(a);
    assert.deepStrictEqual(items.map(i => i.title), ['clip 1 renamed', 'clip 2']);
    assert.strictEqual(items[0].variants[0].url, 'https://x/1.mp4', 'the whole asset is kept, to show and add without searching');
    assert.strictEqual(items[0].downloaded, undefined, 'panel-only flags are not stored');
    assert.deepStrictEqual(lib.collectionItems(a, { query: 'renamed' }).map(i => i.key), ['pexels:video:1']);

    assert.throws(() => lib.renameCollection(b, 'PROJECT X B-ROLL'), /already/);
    assert.throws(() => lib.createCollection('   '), /name/);
    lib.renameCollection(b, 'Whooshes & hits');
    lib.removeFromCollection(a, 'pexels:video:1');
    lib.deleteCollection(a);
    assert.deepStrictEqual(lib.collections(), [{ id: b, name: 'Whooshes & hits', keys: ['pexels:video:2'] }]);
    assert.throws(() => lib.addToCollection(a, asset('3')), /no longer exists/);

    // A second copy of the panel (same library folder) sees the same collections.
    assert.deepStrictEqual(new Library(lib.settings).collections(), lib.collections());
});

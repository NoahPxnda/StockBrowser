const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const app = fs.readFileSync(require.resolve('../plugin/js/app.js'), 'utf8');
const start = app.indexOf('    const CRUMB_WORDS');
const src = app.slice(start, app.indexOf('    function paintCrumb()'));

function crumb(kind, n, groups, more = false) {
    const context = { plural: (n, word) => `${n} ${word}${n === 1 ? '' : 's'}` };
    vm.createContext(context);
    vm.runInContext(`${src}\nglobalThis.out = crumbCounts(${JSON.stringify(kind)}, ${n}, ${groups}, ${more});`, context);
    return context.out;
}

test('the crumb uses each media type\'s own words and never prints null', () => {
    assert.equal(crumb('music', 12, 2), '12 tracks · 2 albums');
    assert.equal(crumb('audio', 5, 1), '5 sounds · 1 pack');
    assert.equal(crumb('video', 3, 0), '3 videos');
    assert.equal(crumb('image', 1, 0), '1 image');
    assert.equal(crumb('image', 39, 4), '39 images · 4 galleries');
    assert.equal(crumb('image', 2, 1), '2 images · 1 gallery');
    assert.equal(crumb('gif', 2, 0), '2 GIFs');
    assert.equal(crumb('illustration', 0, 0), '');
});

test('a count with more pages still to load says so', () => {
    assert.equal(crumb('music', 88, 2, true), '88+ tracks · 2 albums');
    assert.equal(crumb('video', 1, 0, true), '1+ videos');
    assert.equal(crumb('music', 88, 2, false), '88 tracks · 2 albums');
});

test('the status line joins only present parts and pluralizes the file count', () => {
    const src2 = app.slice(app.indexOf('    function paintLibraryLine()'), app.indexOf('    // Franchise tag and colour, shown as the tree heading'));
    const libraryLine = {};
    const context = { $: id => libraryLine[id] ??= {}, state: { site: 'folders' }, libraryOverview: null, o: null };
    context.libraryOverview = { organized: 1, ungrouped: 0 };
    vm.createContext(context);
    const run = () => vm.runInContext(`${src2}\npaintLibraryLine();`, context);
    run();
    assert.equal(libraryLine['#libraryLine'].textContent, '1 file organized');
    context.libraryOverview = { organized: 62, ungrouped: 4 };
    run();
    assert.equal(libraryLine['#libraryLine'].textContent, '62 files organized · 4 ungrouped');
});

test('the status line no longer carries a hard-coded leading separator', () => {
    assert.doesNotMatch(app, /textContent = ` · \$\{o\.organized/);
});

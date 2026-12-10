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

test('video, texture and GIF groups have their own word', () => {
    assert.equal(crumb('video', 40, 3), '40 videos · 3 series');
    assert.equal(crumb('video', 4, 1), '4 videos · 1 series');
    assert.equal(crumb('gif', 8, 2), '8 GIFs · 2 galleries');
});

function footer(...args) {
    const context = { plural: (n, word) => `${n} ${word}${n === 1 ? '' : 's'}` };
    vm.createContext(context);
    return vm.runInContext(`${src}\nfooterCounts(...${JSON.stringify(args)});`, context);
}

test('the Library footer adds the ungrouped files to the breadcrumb counts, hiding zero parts', () => {
    assert.equal(footer('image', 39, 4, 20), '39 images · 4 galleries · 20 ungrouped');
    assert.equal(footer('music', 212, 18, 7), '212 tracks · 18 albums · 7 ungrouped');
    assert.equal(footer('audio', 5, 1, 0), '5 sounds · 1 pack');
    assert.equal(footer('image', 0, 0, 0), '0 images');
    assert.equal(footer('image', 0, 1, 0), '0 images · 1 gallery');
    assert.equal(footer('video', 88, 0, 88, true), '88+ videos · 88+ ungrouped');
});

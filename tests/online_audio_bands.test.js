// Chunk 240: online Music / Sound results paint on the Library's cards (albums above, tracks below).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class El {
    constructor(tag, attrs = {}, children = []) {
        this.tag = tag; this.children = []; this.dataset = {}; this.style = {}; this.scrollTop = 0; this.hidden = false;
        const cls = new Set(String(attrs.class || '').split(/\s+/).filter(Boolean));
        this.classList = { add: (...c) => c.forEach(x => cls.add(x)), remove: (...c) => c.forEach(x => cls.delete(x)), contains: c => cls.has(c), toggle: (c, on) => { if (on === undefined ? !cls.has(c) : on) cls.add(c); else cls.delete(c); }, get all() { return [...cls]; } };
        this.attrs = attrs; this.append(...children);
    }
    append(...c) { this.children.push(...c.flat().filter(x => x != null)); }
    replaceChildren(...c) { this.children = []; this.append(...c); }
    all() { return [this, ...this.children.filter(c => c instanceof El).flatMap(c => c.all())]; }
    find(cls) { return this.all().filter(e => e.classList.contains(cls)); }
    get text() { return this.attrs.text ?? this.children.map(c => (typeof c === 'string' ? c : c.attrs?.text ?? c.text ?? '')).join(''); }
    querySelector() { return null; }
    querySelectorAll() { return []; }
}

function fixture(site, kind, extra = {}) {
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const from = source.indexOf('    // ---------- Library bands and the album side panel');
    const mid = source.indexOf('    const fmtTrackTime');
    const paint = source.indexOf('    function anchorView'), paintEnd = source.indexOf('    function leaveBands');
    assert.ok(from > 0 && mid > from && paint > mid && paintEnd > paint, 'markers found');
    const grid = new El('div'), scroller = new El('main'), els = { '#grid': grid, '#scroller': scroller };
    const context = {
        state: { site, kind, settings: { showUngroupedBelow: false }, items: [] }, listView: null, inlineActive: () => false, editMode: false, editOpen: null, albumPanel: { key: null },
        window: { StockDuration: require('../plugin/core/duration'), StockEditActions: require('../plugin/core/editactions') }, LV: require('../plugin/core/libraryview'), h: (tag, attrs, ...c) => new El(tag, attrs, c), $: s => els[s], fileUrl: p => p, plural: (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`,
        countText: i => `${i.playlist.count || 0} tracks`,
        cardTitle: i => i.title, itemByKey: () => null, api: {}, bandNode: () => new El('section'), observeAhead() {}, prepareBands() {}, hover: {}, stopHover() {}, editBands: fs => fs.map(() => new El('section')), counted: label => label, fetchAllAhead() {}, paintCrumb() {}, refocus() {}, replaceEditPanel() {}, document: { activeElement: null },
        cardFor: item => { const c = new El('div', { class: 'card' + (item.playlist ? ' is-playlist' : ' vcard') }); c.dataset.key = item.key; return c; },
        ...extra,
    };
    vm.runInNewContext(`${source.slice(from, mid)}\n${source.slice(paint, paintEnd)}\nthis.out = { bandsOn, paintBands };`, context);
    return { grid, context, ...context.out };
}
const album = { key: 'a1', title: 'Ambient Pack', kind: 'audio', source: 'jamendo', playlist: { count: 12 } };
const track = { key: 't1', title: 'Rain', kind: 'audio', source: 'jamendo' };

test('online Music and Sound use bands; other sites, kinds and opened lists do not', () => {
    assert.equal(fixture('all', 'music').bandsOn(), true);
    assert.equal(fixture('jamendo', 'audio').bandsOn(), true);
    for (const site of ['collections', 'library', 'disk']) assert.equal(fixture(site, 'music').bandsOn(), false, site);
    assert.equal(fixture('all', 'video').bandsOn(), false);
    assert.equal(fixture('all', 'music', { listView: { item: album } }).bandsOn(), false);
});

test('an online playlist result paints as .card.alb under Albums, tracks under Tracks, even with the Library "ungrouped below" setting off', () => {
    const f = fixture('all', 'music');
    f.context.state.items = [track, album];
    f.paintBands();
    const albums = f.grid.find('loose-albums')[0], tracks = f.grid.find('online-tracks')[0];
    assert.equal(albums.children[0].text, 'Albums');
    assert.deepEqual(albums.find('alb').map(c => c.dataset.key), ['a1']);
    assert.match(albums.find('alb')[0].text, /12 tracks/);
    assert.equal(tracks.children[0].text, 'Tracks');
    assert.deepEqual(tracks.find('card').map(c => c.dataset.key), ['t1']);
    assert.equal(f.grid.find('is-playlist').filter(c => !c.classList.contains('alb')).length, 0);
});

test('Sound calls its groups Packs and its files Sounds', () => {
    const f = fixture('freesound', 'audio');
    f.context.state.items = [album, track];
    f.paintBands();
    assert.equal(f.grid.find('loose-albums')[0].children[0].text, 'Packs');
    assert.equal(f.grid.find('online-tracks')[0].children[0].text, 'Sounds');
});

test('tracks only: no albums section', () => {
    const f = fixture('all', 'music');
    f.context.state.items = [track];
    f.paintBands();
    assert.equal(f.grid.find('loose-albums').length, 0);
    assert.equal(f.grid.find('online-tracks').length, 1);
});

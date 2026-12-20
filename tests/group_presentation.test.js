const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const A = require('../plugin/core/appearance');
const { Settings } = require('../plugin/core/settings');
const { buildSetup, readSetup } = require('../plugin/core/setupfile');
const { tempDir } = require('./helpers');
const album = { key: 'album', title: 'Album', playlist: { folder: 'album', count: 3 }, group: { type: 'album', id: 'a' }, localThumb: '/chosen.jpg' };
const regular = { key: 'regular', playlist: { folder: 'pack' }, group: { type: 'pack' } };

test('independent sparse group choices survive reload and backups without changing layouts or covers', t => {
    const dir = tempDir('group-presentation-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'settings.json');
    fs.writeFileSync(file, JSON.stringify({ musicLayout: 'grid', albumTracks: 'grid', cardSize: { music: 1 }, coverOverrides: { a: '/chosen.jpg' } }));
    const s = new Settings(file);
    assert.deepEqual(s.get('groupAppearance'), {});
    s.update({ groupAppearance: { regular: { artwork: 'folder', size: 'compact', details: false } } });
    s.update({ groupAppearance: { album: { artwork: 'cover', size: 'comfortable', details: true } } });
    s.update({ groupAppearance: { regular: { artwork: 'collage' } } });
    const saved = new Settings(file).all();
    assert.deepEqual(saved.groupAppearance.regular, { artwork: 'collage', size: 'compact', details: false });
    assert.deepEqual(saved.groupAppearance.album, { artwork: 'cover', size: 'comfortable', details: true });
    assert.equal(saved.musicLayout, 'grid'); assert.equal(saved.albumTracks, 'grid');
    assert.deepEqual(saved.cardSize, { music: 1 }); assert.deepEqual(saved.coverOverrides, { a: '/chosen.jpg' });
    assert.deepEqual(readSetup(JSON.stringify(buildSetup(saved))).groupAppearance, saved.groupAppearance);
});

test('group types use metadata and artwork uses deterministic existing child thumbnails', () => {
    assert.equal(A.groupType(album), 'album');
    assert.equal(A.groupType({ playlist: { folder: 'series' }, group: { type: 'series', franchise: 'Show' } }), 'franchise');
    assert.equal(A.groupType({ ...regular, title: 'Franchise album' }), 'regular');
    assert.equal(A.groupPresentation(album, {}).artwork, 'cover');
    const s = { groupAppearance: { album: { artwork: 'collage', details: false } } };
    const children = [ { key: 'b', thumb: '/b.jpg' }, { key: 'a', thumb: '/a.jpg' }, { key: 'c' } ];
    assert.deepEqual(A.groupPresentation(album, s, children).images, ['/a.jpg', '/b.jpg']);
    assert.equal(A.groupPresentation(album, s).artwork, 'folder');
    assert.deepEqual(A.groupPresentation(album, { groupAppearance: { album: { artwork: 'folder' } } }).images, []);
    assert.deepEqual(A.groupPresentation(album, {}).images, ['/chosen.jpg']);
    assert.equal(album.localThumb, '/chosen.jpg');
});

test('invalid group choices fail validation and reset scope excludes user files and result sizes', () => {
    for (const patch of [null, [], { album: { details: 0 } }, { regular: { size: 'tiny' } }, { album: { artwork: 'remote' } }, { unknown: {} }]) {
        assert.throws(() => A.mergeGroupAppearance({}, patch), /group appearance/i);
    }
    assert.equal(A.groupChoices({ groupAppearance: { regular: { details: false } } }, 'regular').details, false);
    assert.ok(A.KEYS.includes('groupAppearance'));
    for (const key of ['cardSize', 'coverOverrides', 'groupOverrides', 'aiKeys']) assert.ok(!A.KEYS.includes(key));
});

// Execute the actual card builder with a minimal DOM; no host, disk media or network.
function cards(settings, items) {
    const vm = require('node:vm');
    class Element {
        constructor(tag, attrs = {}, children = []) {
            this.tagName = tag; this.attrs = attrs; this.children = children.flat().filter(Boolean); this.dataset = {};
            this.style = { setProperty() {} }; this.hidden = !!attrs.hidden;
            this.classList = { add() {}, toggle() {}, remove() {} };
        }
        append(...children) { this.children.push(...children); }
        replaceChildren(...children) { this.children = children; }
        prepend(...children) { this.children.unshift(...children); }
        addEventListener() {}
        setAttribute(key, value) { this.attrs[key] = value; }
        querySelector(selector) {
            const matches = el => selector.startsWith('.') ? String(el.attrs?.class || '').split(' ').includes(selector.slice(1))
                : selector === 'img.thumb' ? el.tagName === 'img' && String(el.attrs.class).includes('thumb')
                : selector === 'img' ? el.tagName === 'img' : false;
            for (const child of this.children) if (child instanceof Element) { if (matches(child)) return child; const nested = child.querySelector(selector); if (nested) return nested; }
            return null;
        }
    }
    const noop = () => {};
    const context = { editMode: false, galleriesOn: () => false, window: { StockAppearance: A }, state: { settings, items, site: 'folders' }, inlineCache: new Map(), groupSel: new Set(), basket: { items: new Map() }, listView: null,
        h: (tag, attrs, ...children) => new Element(tag, attrs, children), aheadImg: attrs => new Element('img', attrs, []), fileUrl: src => 'file://' + src, icon: name => new Element('svg', { name }),
        countText: item => `${item.playlist.count || 0} tracks`, groupName: item => item.group.type, groupWord: item => item.group.type,
        cardTitle: item => item.title, isFolderGroup: () => true, listUnit: () => 'track',
        canMark: () => false, editEligible: () => false, canConvert: () => false, tagRow: noop, paintFlags: noop,
        thumbObserver: { observe: noop }, SITE_LABEL: {}, LV: require('../plugin/core/libraryview.js'), inlineOpen: new Set(), marks: new Map(), fmtDuration: String,
    };
    const source = fs.readFileSync(path.join(__dirname, '../plugin/js/app.js'), 'utf8');
    const between = (from, to) => {
        const a = source.indexOf(from), b = source.indexOf(to, a);
        if (a < 0 || b < 0) throw new Error(`app.js marker not found: ${a < 0 ? from : to}`);
        return source.slice(a, b);
    };
    // The card builder calls isMusicAlbum (defined later in app.js): load the real one.
    const musicAlbum = between('    const isMusicAlbum = ', '    function openRandomAlbumSongs(');
    vm.runInNewContext(between('    function groupPresentationFor(', '    function paintFlags(') + musicAlbum + '\nthis.build = cardFor;', context);
    return (item, options) => context.build(item, options);
}

test('real grid and track-row group cards use independent artwork, density and details without changing identity', () => {
    const franchise = { key: 'franchise', title: 'Show', kind: 'video', source: 'folders', playlist: { folder: 'franchise', count: 2 }, group: { type: 'franchise' }, thumb: '/show.jpg' };
    const pack = { ...regular, title: 'Sounds', kind: 'audio', source: 'folders' };
    const record = { ...album, kind: 'audio', source: 'folders' };
    const settings = { groupAppearance: { regular: { artwork: 'folder', size: 'compact', details: false }, album: { artwork: 'cover', size: 'comfortable', details: true }, franchise: { artwork: 'collage', details: false } } };
    const build = cards(settings, [{ key: 'child', inlineOf: 'franchise', thumb: '/child.jpg' }]);
    for (const options of [{}, { row: 1 }]) {
        const card = build(pack, options);
        assert.equal(card.attrs['data-key'], 'regular'); assert.equal(card.attrs['aria-label'], 'Sounds');
        assert.equal(card.dataset.groupSize, 'compact'); assert.equal(card.querySelector('.sub').hidden, true);
        assert.equal(card.querySelector('.group-artwork').attrs.class, 'group-artwork folder');
    }
    const a = build(record);
    assert.equal(a.dataset.groupSize, 'comfortable'); assert.equal(a.querySelector('.sub').hidden, false);
    assert.equal(a.querySelector('img').attrs.src, 'file:///chosen.jpg');
    const f = build(franchise);
    assert.equal(f.querySelector('.group-artwork').attrs.class, 'group-artwork collage');
    assert.equal(f.querySelector('img').attrs.src, 'file:///child.jpg');
    assert.equal(f.querySelector('.sub').hidden, true);
    assert.equal(settings.musicLayout, undefined); assert.equal(settings.albumTracks, undefined);
});

test('legacy cards retain existing renderer with no explicit presentation override', () => {
    const card = cards({}, [])({ ...album, source: 'folders', kind: 'audio' });
    assert.equal(card.dataset.groupSize, undefined);
    assert.equal(card.querySelector('.group-artwork'), null);
    assert.equal(card.querySelector('img').attrs.src, 'file:///chosen.jpg');
});

test('chunk 210: a franchise collage lists its picked groups first', () => {
    const franchise = { ...album, group: { ...album.group, collage: ['c3', 'c1'] } };
    const s = { groupAppearance: { album: { artwork: 'collage', details: false } } };
    const kids = [1, 2, 3].map(n => ({ key: 'k' + n, thumb: `/c${n}.jpg`, group: { id: 'c' + n } }));
    assert.deepEqual(A.groupPresentation(franchise, s, kids).images, ['/c3.jpg', '/c1.jpg', '/c2.jpg']);
});
